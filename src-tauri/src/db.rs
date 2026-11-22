//! Local SQLite storage. One file in the app data directory.
//!
//! Schema changes are append-only migrations tracked with `PRAGMA user_version`,
//! so an existing database is upgraded in place on startup.

use std::collections::HashMap;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

const MIGRATIONS: &[&str] = &[
    // v1
    r#"
    CREATE TABLE conversations (
        id            INTEGER PRIMARY KEY,
        source        TEXT NOT NULL CHECK (source IN ('claude', 'chatgpt', 'claude-code')),
        external_id   TEXT NOT NULL,
        title         TEXT NOT NULL,
        project       TEXT,
        model         TEXT,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 0,
        imported_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (source, external_id)
    );
    CREATE INDEX conversations_updated ON conversations (updated_at DESC);

    CREATE TABLE messages (
        id              INTEGER PRIMARY KEY,
        conversation_id INTEGER NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
        idx             INTEGER NOT NULL,
        role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content         TEXT NOT NULL,
        created_at      TEXT,
        UNIQUE (conversation_id, idx)
    );

    -- Claude Code session files already imported, to skip unchanged files.
    CREATE TABLE import_files (
        path     TEXT PRIMARY KEY,
        mtime_ms INTEGER NOT NULL
    );

    CREATE TABLE comparisons (
        id         INTEGER PRIMARY KEY,
        prompt     TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE responses (
        id            INTEGER PRIMARY KEY,
        comparison_id INTEGER NOT NULL REFERENCES comparisons (id) ON DELETE CASCADE,
        provider_id   TEXT NOT NULL,
        status        TEXT NOT NULL CHECK (status IN ('done', 'error')),
        content       TEXT NOT NULL DEFAULT '',
        error         TEXT,
        duration_ms   INTEGER
    );

    CREATE TABLE verdicts (
        id                INTEGER PRIMARY KEY,
        comparison_id     INTEGER NOT NULL REFERENCES comparisons (id) ON DELETE CASCADE,
        judge_provider_id TEXT NOT NULL,
        verdict_json      TEXT NOT NULL,
        created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE explanations (
        id          INTEGER PRIMARY KEY,
        response_id INTEGER NOT NULL REFERENCES responses (id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        quote       TEXT NOT NULL,
        answer      TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    "#,
    // v2: Codex sessions as a source (SQLite can't alter a CHECK, so rebuild
    // the table) and a key/value settings table.
    r#"
    CREATE TABLE conversations_new (
        id            INTEGER PRIMARY KEY,
        source        TEXT NOT NULL CHECK (source IN ('claude', 'chatgpt', 'claude-code', 'codex')),
        external_id   TEXT NOT NULL,
        title         TEXT NOT NULL,
        project       TEXT,
        model         TEXT,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 0,
        imported_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (source, external_id)
    );
    INSERT INTO conversations_new SELECT * FROM conversations;
    DROP TABLE conversations;
    ALTER TABLE conversations_new RENAME TO conversations;
    CREATE INDEX conversations_updated ON conversations (updated_at DESC);

    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    "#,
    // v3: drop the CHECK on `source` so new apps don't need a table rebuild;
    // sources are validated against `SOURCES` in `upsert_conversations`.
    r#"
    CREATE TABLE conversations_new (
        id            INTEGER PRIMARY KEY,
        source        TEXT NOT NULL,
        external_id   TEXT NOT NULL,
        title         TEXT NOT NULL,
        project       TEXT,
        model         TEXT,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 0,
        imported_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (source, external_id)
    );
    INSERT INTO conversations_new SELECT * FROM conversations;
    DROP TABLE conversations;
    ALTER TABLE conversations_new RENAME TO conversations;
    CREATE INDEX conversations_updated ON conversations (updated_at DESC);
    "#,
    // v4: saved topic graphs, one row per build so versions can be compared.
    r#"
    CREATE TABLE topic_sets (
        id                 INTEGER PRIMARY KEY,
        provider_id        TEXT NOT NULL,
        provider_label     TEXT NOT NULL,
        conversation_count INTEGER NOT NULL,
        topics_json        TEXT NOT NULL,
        created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    "#,
];

/// Characters of the first user message a topic model may see (see core/topics).
pub const TOPIC_SNIPPET_CHARS: i64 = 200;

pub const SOURCES: [&str; 5] = ["claude", "chatgpt", "claude-code", "codex", "antigravity"];

/// Settings the UI may read and write. Anything else is rejected.
pub const SETTING_KEYS: [&str; 4] = ["consent", "endpoints", "autoSync", "topicConsent"];

// ------------------------------------------------------------------ DTOs
// Field names match core/types.ts via camelCase.

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MessageDto {
    pub role: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationIn {
    pub source: String,
    pub external_id: String,
    pub title: String,
    pub project: Option<String>,
    pub model: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub messages: Vec<MessageDto>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSummary {
    pub id: i64,
    pub source: String,
    pub external_id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub message_count: i64,
}

#[derive(Debug, Default, Serialize, PartialEq)]
pub struct UpsertStats {
    pub inserted: usize,
    pub updated: usize,
    pub unchanged: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopicInput {
    pub conversation_id: i64,
    pub source: String,
    pub title: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopicSetMeta {
    pub id: i64,
    pub provider_id: String,
    pub provider_label: String,
    pub conversation_count: i64,
    pub created_at: String,
    pub topic_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResponseIn {
    pub provider_id: String,
    pub status: String,
    pub content: String,
    pub error: Option<String>,
    pub duration_ms: Option<i64>,
}

pub struct Db {
    conn: Connection,
}

impl Db {
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        Self::init(Connection::open(path)?)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> AppResult<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> AppResult<Self> {
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
        let mut db = Self { conn };
        db.migrate()?;
        Ok(db)
    }

    pub fn schema_version(&self) -> AppResult<usize> {
        Ok(self
            .conn
            .query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? as usize)
    }

    fn migrate(&mut self) -> AppResult<()> {
        let current = self.schema_version()?;
        if current > MIGRATIONS.len() {
            return Err(AppError::Invalid(format!(
                "database schema v{current} is newer than this app (v{}); update Carryover",
                MIGRATIONS.len()
            )));
        }
        if current == MIGRATIONS.len() {
            return Ok(());
        }
        // Table rebuilds must not cascade-delete child rows, and this pragma
        // only takes effect outside a transaction (SQLite's documented recipe).
        self.conn.execute_batch("PRAGMA foreign_keys = OFF;")?;
        let result = (|| -> AppResult<()> {
            for (i, sql) in MIGRATIONS.iter().enumerate().skip(current) {
                let tx = self.conn.transaction()?;
                tx.execute_batch(sql)?;
                let broken: i64 =
                    tx.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                        r.get(0)
                    })?;
                if broken > 0 {
                    return Err(AppError::Invalid(format!(
                        "migration v{} broke {broken} references",
                        i + 1
                    )));
                }
                tx.pragma_update(None, "user_version", (i + 1) as i64)?;
                tx.commit()?;
            }
            Ok(())
        })();
        self.conn.execute_batch("PRAGMA foreign_keys = ON;")?;
        result
    }

    pub fn get_setting(&self, key: &str) -> AppResult<Option<String>> {
        Self::check_setting_key(key)?;
        Ok(self
            .conn
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| {
                r.get(0)
            })
            .optional()?)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> AppResult<()> {
        Self::check_setting_key(key)?;
        if value.len() > 100_000 {
            return Err(AppError::Invalid("setting value too large".into()));
        }
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    fn check_setting_key(key: &str) -> AppResult<()> {
        if SETTING_KEYS.contains(&key) {
            Ok(())
        } else {
            Err(AppError::Invalid(format!("unknown setting '{key}'")))
        }
    }

    /// Insert new conversations and refresh changed ones. Re-importing the same
    /// export is a no-op; a conversation is only rewritten when its
    /// `updated_at` or message count changed.
    pub fn upsert_conversations(&mut self, convs: &[ConversationIn]) -> AppResult<UpsertStats> {
        let mut stats = UpsertStats::default();
        let tx = self.conn.transaction()?;
        for c in convs {
            if !SOURCES.contains(&c.source.as_str()) {
                return Err(AppError::Invalid(format!("unknown source '{}'", c.source)));
            }
            let existing: Option<(i64, String, i64)> = tx
                .query_row(
                    "SELECT id, updated_at, message_count FROM conversations WHERE source = ?1 AND external_id = ?2",
                    params![c.source, c.external_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;

            let id = match existing {
                Some((_, ref updated, count))
                    if *updated == c.updated_at && count == c.messages.len() as i64 =>
                {
                    stats.unchanged += 1;
                    continue;
                }
                Some((id, ..)) => {
                    tx.execute(
                        "UPDATE conversations SET title = ?2, project = ?3, model = ?4, created_at = ?5,
                         updated_at = ?6, message_count = ?7 WHERE id = ?1",
                        params![id, c.title, c.project, c.model, c.created_at, c.updated_at, c.messages.len() as i64],
                    )?;
                    tx.execute("DELETE FROM messages WHERE conversation_id = ?1", [id])?;
                    stats.updated += 1;
                    id
                }
                None => {
                    tx.execute(
                        "INSERT INTO conversations (source, external_id, title, project, model, created_at, updated_at, message_count)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                        params![
                            c.source,
                            c.external_id,
                            c.title,
                            c.project,
                            c.model,
                            c.created_at,
                            c.updated_at,
                            c.messages.len() as i64
                        ],
                    )?;
                    stats.inserted += 1;
                    tx.last_insert_rowid()
                }
            };

            let mut stmt = tx.prepare_cached(
                "INSERT INTO messages (conversation_id, idx, role, content, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            for (idx, m) in c.messages.iter().enumerate() {
                stmt.execute(params![id, idx as i64, m.role, m.content, m.created_at])?;
            }
        }
        tx.commit()?;
        Ok(stats)
    }

    pub fn list_conversations(&self) -> AppResult<Vec<ConversationSummary>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, source, external_id, title, project, model, created_at, updated_at, message_count
             FROM conversations ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ConversationSummary {
                id: r.get(0)?,
                source: r.get(1)?,
                external_id: r.get(2)?,
                title: r.get(3)?,
                project: r.get(4)?,
                model: r.get(5)?,
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
                message_count: r.get(8)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn get_messages(&self, conversation_id: i64) -> AppResult<Vec<MessageDto>> {
        let mut stmt = self
            .conn
            .prepare("SELECT role, content, created_at FROM messages WHERE conversation_id = ?1 ORDER BY idx")?;
        let rows = stmt.query_map([conversation_id], |r| {
            Ok(MessageDto {
                role: r.get(0)?,
                content: r.get(1)?,
                created_at: r.get(2)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn import_file_mtimes(&self) -> AppResult<HashMap<String, i64>> {
        let mut stmt = self
            .conn
            .prepare("SELECT path, mtime_ms FROM import_files")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn mark_files_imported(&mut self, files: &[(String, i64)]) -> AppResult<()> {
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare_cached(
                "INSERT INTO import_files (path, mtime_ms) VALUES (?1, ?2)
                 ON CONFLICT (path) DO UPDATE SET mtime_ms = excluded.mtime_ms",
            )?;
            for (path, mtime) in files {
                stmt.execute(params![path, mtime])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Store a finished comparison and return (comparison id, response ids in order).
    pub fn save_comparison(
        &mut self,
        prompt: &str,
        responses: &[ResponseIn],
    ) -> AppResult<(i64, Vec<i64>)> {
        let tx = self.conn.transaction()?;
        tx.execute("INSERT INTO comparisons (prompt) VALUES (?1)", [prompt])?;
        let cid = tx.last_insert_rowid();
        let mut ids = Vec::with_capacity(responses.len());
        for r in responses {
            if r.status != "done" && r.status != "error" {
                return Err(AppError::Invalid(format!(
                    "bad response status '{}'",
                    r.status
                )));
            }
            tx.execute(
                "INSERT INTO responses (comparison_id, provider_id, status, content, error, duration_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![cid, r.provider_id, r.status, r.content, r.error, r.duration_ms],
            )?;
            ids.push(tx.last_insert_rowid());
        }
        tx.commit()?;
        Ok((cid, ids))
    }

    pub fn save_verdict(
        &self,
        comparison_id: i64,
        judge_provider_id: &str,
        verdict: &serde_json::Value,
    ) -> AppResult<i64> {
        self.conn.execute(
            "INSERT INTO verdicts (comparison_id, judge_provider_id, verdict_json) VALUES (?1, ?2, ?3)",
            params![comparison_id, judge_provider_id, verdict.to_string()],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn save_explanation(
        &self,
        response_id: i64,
        provider_id: &str,
        quote: &str,
        answer: &str,
    ) -> AppResult<i64> {
        self.conn.execute(
            "INSERT INTO explanations (response_id, provider_id, quote, answer) VALUES (?1, ?2, ?3, ?4)",
            params![response_id, provider_id, quote, answer],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Per conversation: title and the first user message cut to
    /// TOPIC_SNIPPET_CHARS characters. The cut happens here so longer text
    /// never leaves the host for topic building.
    pub fn topic_inputs(&self) -> AppResult<Vec<TopicInput>> {
        let mut stmt = self.conn.prepare(
            "SELECT c.id, c.source, c.title,
                    COALESCE((SELECT substr(m.content, 1, ?1) FROM messages m
                              WHERE m.conversation_id = c.id AND m.role = 'user'
                              ORDER BY m.idx LIMIT 1), '')
             FROM conversations c ORDER BY c.updated_at DESC",
        )?;
        let rows = stmt.query_map([TOPIC_SNIPPET_CHARS], |r| {
            Ok(TopicInput {
                conversation_id: r.get(0)?,
                source: r.get(1)?,
                title: r.get(2)?,
                snippet: r.get(3)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn save_topic_set(
        &self,
        provider_id: &str,
        provider_label: &str,
        conversation_count: i64,
        topics: &serde_json::Value,
    ) -> AppResult<i64> {
        if !topics.get("topics").is_some_and(|t| t.is_array()) {
            return Err(AppError::Invalid(
                "topic set must have a topics array".into(),
            ));
        }
        self.conn.execute(
            "INSERT INTO topic_sets (provider_id, provider_label, conversation_count, topics_json) VALUES (?1, ?2, ?3, ?4)",
            params![provider_id, provider_label, conversation_count, topics.to_string()],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Saved builds, newest first, without their (large) topic lists.
    pub fn list_topic_sets(&self) -> AppResult<Vec<TopicSetMeta>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, provider_id, provider_label, conversation_count, created_at,
                    json_array_length(topics_json, '$.topics')
             FROM topic_sets ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(TopicSetMeta {
                id: r.get(0)?,
                provider_id: r.get(1)?,
                provider_label: r.get(2)?,
                conversation_count: r.get(3)?,
                created_at: r.get(4)?,
                topic_count: r.get(5)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn get_topic_set(&self, id: i64) -> AppResult<serde_json::Value> {
        let json: String = self
            .conn
            .query_row(
                "SELECT topics_json FROM topic_sets WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::Invalid("topic graph not found".into()))?;
        Ok(serde_json::from_str(&json)?)
    }

    pub fn delete_topic_set(&self, id: i64) -> AppResult<()> {
        self.conn
            .execute("DELETE FROM topic_sets WHERE id = ?1", [id])?;
        Ok(())
    }

    #[cfg(test)]
    fn count(&self, table: &str) -> i64 {
        self.conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conv(ext: &str, updated: &str, n: usize) -> ConversationIn {
        ConversationIn {
            source: "claude-code".into(),
            external_id: ext.into(),
            title: format!("t-{ext}"),
            project: Some("C:/dev/x".into()),
            model: None,
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: updated.into(),
            messages: (0..n)
                .map(|i| MessageDto {
                    role: if i % 2 == 0 { "user" } else { "assistant" }.into(),
                    content: format!("m{i}"),
                    created_at: None,
                })
                .collect(),
        }
    }

    #[test]
    fn migrates_a_fresh_database_to_the_latest_version() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(db.schema_version().unwrap(), MIGRATIONS.len());
    }

    #[test]
    fn reopening_a_file_database_keeps_data_and_does_not_remigrate() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested/carryover.db");
        {
            let mut db = Db::open(&path).unwrap();
            db.upsert_conversations(&[conv("a", "2026-01-02T00:00:00Z", 2)])
                .unwrap();
        }
        let db = Db::open(&path).unwrap();
        assert_eq!(db.list_conversations().unwrap().len(), 1);
    }

    #[test]
    fn upgrading_v1_to_v2_keeps_conversations_and_messages() {
        // Build a real v1 database with data, as an existing install would have.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        conn.execute_batch(MIGRATIONS[0]).unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
        conn.execute_batch(
            "INSERT INTO conversations (id, source, external_id, title, created_at, updated_at, message_count)
             VALUES (1, 'claude-code', 's1', 't', 'a', 'b', 2);
             INSERT INTO messages (conversation_id, idx, role, content) VALUES (1, 0, 'user', 'hi'), (1, 1, 'assistant', 'yo');",
        )
        .unwrap();

        let mut db = Db::init(conn).unwrap();
        assert_eq!(db.schema_version().unwrap(), MIGRATIONS.len());
        assert_eq!(
            db.count("messages"),
            2,
            "rebuild must not cascade-delete messages"
        );
        assert_eq!(db.get_messages(1).unwrap().len(), 2);

        // the new source is accepted, and foreign keys are enforced again
        let mut cx = conv("cx", "2026-01-01T00:00:00Z", 1);
        cx.source = "codex".into();
        assert_eq!(db.upsert_conversations(&[cx]).unwrap().inserted, 1);
        assert!(db.conn.execute("INSERT INTO messages (conversation_id, idx, role, content) VALUES (999, 0, 'user', 'x')", []).is_err());
    }

    #[test]
    fn settings_accept_only_known_keys() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(db.get_setting("consent").unwrap(), None);
        db.set_setting("consent", r#"{"version":1}"#).unwrap();
        db.set_setting("consent", r#"{"version":2}"#).unwrap();
        assert_eq!(
            db.get_setting("consent").unwrap().as_deref(),
            Some(r#"{"version":2}"#)
        );
        assert!(db.set_setting("api_key", "x").is_err());
        assert!(db.get_setting("anything").is_err());
    }

    #[test]
    fn topic_inputs_cut_the_first_user_message_to_200_chars() {
        let mut db = Db::open_in_memory().unwrap();
        let mut c = conv("a", "2026-01-02T00:00:00Z", 2);
        c.messages[0].content = "é".repeat(500); // multi-byte: cut by characters, not bytes
        c.messages[1].content = "assistant text must not appear".into();
        db.upsert_conversations(&[c]).unwrap();
        let inputs = db.topic_inputs().unwrap();
        assert_eq!(inputs.len(), 1);
        assert_eq!(inputs[0].snippet.chars().count(), 200);
        assert!(!inputs[0].snippet.contains("assistant"));
        assert_eq!(inputs[0].title, "t-a");
    }

    #[test]
    fn saves_lists_and_deletes_topic_set_versions() {
        let db = Db::open_in_memory().unwrap();
        let topics = serde_json::json!({"topics": [{"name": "Rust", "description": "", "conversationIds": [1, 2]}]});
        let first = db
            .save_topic_set("ollama:llama3.2", "llama3.2 (Ollama)", 2, &topics)
            .unwrap();
        let second = db.save_topic_set("codex-cli", "Codex", 2, &topics).unwrap();
        let list = db.list_topic_sets().unwrap();
        assert_eq!(
            list.iter().map(|m| m.id).collect::<Vec<_>>(),
            [second, first]
        ); // newest first
        assert_eq!(list[0].topic_count, 1);
        assert_eq!(db.get_topic_set(first).unwrap(), topics);
        db.delete_topic_set(first).unwrap();
        assert!(db.get_topic_set(first).is_err());
        assert!(
            db.save_topic_set("x", "x", 0, &serde_json::json!({"nope": 1}))
                .is_err()
        );
    }

    #[test]
    fn refuses_a_database_from_a_newer_app() {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "user_version", 999).unwrap();
        let err = Db::init(conn).err().unwrap();
        assert!(err.to_string().contains("newer than this app"));
    }

    #[test]
    fn upsert_is_idempotent_and_refreshes_changed_conversations() {
        let mut db = Db::open_in_memory().unwrap();
        let first = db.upsert_conversations(&[
            conv("a", "2026-01-02T00:00:00Z", 2),
            conv("b", "2026-01-03T00:00:00Z", 2),
        ]);
        assert_eq!(
            first.unwrap(),
            UpsertStats {
                inserted: 2,
                updated: 0,
                unchanged: 0
            }
        );

        let again = db
            .upsert_conversations(&[conv("a", "2026-01-02T00:00:00Z", 2)])
            .unwrap();
        assert_eq!(
            again,
            UpsertStats {
                inserted: 0,
                updated: 0,
                unchanged: 1
            }
        );

        let grown = db
            .upsert_conversations(&[conv("a", "2026-01-05T00:00:00Z", 4)])
            .unwrap();
        assert_eq!(
            grown,
            UpsertStats {
                inserted: 0,
                updated: 1,
                unchanged: 0
            }
        );
        assert_eq!(db.count("conversations"), 2);
        assert_eq!(db.count("messages"), 6);

        let list = db.list_conversations().unwrap();
        assert_eq!(list[0].external_id, "a"); // newest first
        assert_eq!(list[0].message_count, 4);
        let msgs = db.get_messages(list[0].id).unwrap();
        assert_eq!(
            msgs.iter().map(|m| m.content.as_str()).collect::<Vec<_>>(),
            ["m0", "m1", "m2", "m3"]
        );
    }

    #[test]
    fn rejects_unknown_sources_without_partial_writes() {
        let mut db = Db::open_in_memory().unwrap();
        let mut bad = conv("x", "2026-01-01T00:00:00Z", 1);
        bad.source = "gemini".into();
        assert!(
            db.upsert_conversations(&[conv("ok", "2026-01-01T00:00:00Z", 1), bad])
                .is_err()
        );
        assert_eq!(db.count("conversations"), 0);
    }

    #[test]
    fn tracks_imported_file_mtimes() {
        let mut db = Db::open_in_memory().unwrap();
        db.mark_files_imported(&[("a.jsonl".into(), 1), ("b.jsonl".into(), 2)])
            .unwrap();
        db.mark_files_imported(&[("a.jsonl".into(), 5)]).unwrap();
        let m = db.import_file_mtimes().unwrap();
        assert_eq!(m.get("a.jsonl"), Some(&5));
        assert_eq!(m.len(), 2);
    }

    #[test]
    fn stores_comparisons_verdicts_and_explanations_with_cascade() {
        let mut db = Db::open_in_memory().unwrap();
        let resp = |p: &str| ResponseIn {
            provider_id: p.into(),
            status: "done".into(),
            content: "answer".into(),
            error: None,
            duration_ms: Some(1200),
        };
        let (cid, rids) = db
            .save_comparison("Q?", &[resp("claude-cli"), resp("codex-cli")])
            .unwrap();
        assert_eq!(rids.len(), 2);
        db.save_verdict(
            cid,
            "codex-cli",
            &serde_json::json!({"overall": {"winner": null}}),
        )
        .unwrap();
        db.save_explanation(rids[0], "claude-cli", "a line", "it means...")
            .unwrap();

        db.conn
            .execute("DELETE FROM comparisons WHERE id = ?1", [cid])
            .unwrap();
        assert_eq!(
            db.count("responses") + db.count("verdicts") + db.count("explanations"),
            0
        );
    }
}
