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
    // v5: full-text search, forgotten chats, prompt library.
    r#"
    CREATE VIRTUAL TABLE messages_fts USING fts5(
        content, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
    );
    INSERT INTO messages_fts (messages_fts) VALUES ('rebuild');
    CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts (rowid, content) VALUES (new.id, new.content);
    END;
    CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts (messages_fts, rowid, content) VALUES ('delete', old.id, old.content);
    END;
    CREATE TRIGGER messages_fts_au AFTER UPDATE ON messages BEGIN
        INSERT INTO messages_fts (messages_fts, rowid, content) VALUES ('delete', old.id, old.content);
        INSERT INTO messages_fts (rowid, content) VALUES (new.id, new.content);
    END;

    -- One-click forget: tombstones so a forgotten chat is never re-imported.
    CREATE TABLE forgotten (
        source       TEXT NOT NULL,
        external_id  TEXT NOT NULL,
        forgotten_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (source, external_id)
    );

    CREATE TABLE prompts (
        id         INTEGER PRIMARY KEY,
        name       TEXT NOT NULL,
        text       TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    "#,
    // v6: memory layer. Facts extracted from chats, linked to their sources.
    r#"
    CREATE TABLE facts (
        id          INTEGER PRIMARY KEY,
        text        TEXT NOT NULL,
        category    TEXT NOT NULL,
        confidence  REAL NOT NULL,
        status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        sources     TEXT NOT NULL DEFAULT '[]',
        learned_at  TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE fact_sources (
        fact_id         INTEGER NOT NULL REFERENCES facts (id) ON DELETE CASCADE,
        conversation_id INTEGER NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
        PRIMARY KEY (fact_id, conversation_id)
    );
    -- Which chats (at which version) facts have been extracted from.
    CREATE TABLE memory_processed (
        conversation_id INTEGER PRIMARY KEY REFERENCES conversations (id) ON DELETE CASCADE,
        updated_at      TEXT NOT NULL
    );
    "#,
];

/// Characters of a chat's user messages a memory model may see (see core/memory).
pub const MEMORY_CHARS: i64 = 1500;
/// Upper bound per chat for a full read (the UI splits it into parts).
pub const MEMORY_FULL_CHARS: i64 = 400_000;

/// Characters of the first user message a topic model may see (see core/topics).
pub const TOPIC_SNIPPET_CHARS: i64 = 200;

pub const SOURCES: [&str; 5] = ["claude", "chatgpt", "claude-code", "codex", "antigravity"];

/// Settings the UI may read and write. Anything else is rejected.
pub const SETTING_KEYS: [&str; 6] = [
    "consent",
    "endpoints",
    "autoSync",
    "topicConsent",
    "memoryConsent",
    "chatLinks",
];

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

/// Turn user input into a safe FTS5 query: every word quoted (so operators and
/// punctuation can't break the syntax), all required, last word as a prefix.
pub fn fts_query(input: &str) -> Option<String> {
    let words: Vec<String> = input
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .take(12)
        .map(|w| format!("\"{w}\""))
        .collect();
    let (last, rest) = words.split_last()?;
    let mut q = rest.join(" AND ");
    if !q.is_empty() {
        q.push_str(" AND ");
    }
    q.push_str(last);
    q.push('*');
    Some(q)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub conversation_id: i64,
    pub source: String,
    pub title: String,
    pub updated_at: String,
    /// Matching text with hits wrapped in [ ]; empty for title-only matches.
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryInput {
    pub conversation_id: i64,
    pub source: String,
    pub title: String,
    pub updated_at: String,
    pub user_text: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactIn {
    pub text: String,
    pub category: String,
    pub confidence: f64,
    pub sources: Vec<String>,
    pub learned_at: String,
    pub provider_id: String,
    pub conversation_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FactOut {
    pub id: i64,
    pub text: String,
    pub category: String,
    pub confidence: f64,
    pub status: String,
    pub sources: Vec<String>,
    pub learned_at: String,
    pub provider_id: String,
    pub conversation_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VerdictRecord {
    pub comparison_id: i64,
    pub prompt: String,
    pub verdict: serde_json::Value,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedPrompt {
    pub id: i64,
    pub name: String,
    pub text: String,
    pub created_at: String,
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

    /// The underlying connection (for read-only work such as backups).
    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    /// Replace the database file at `live` with `restored`, keeping the old
    /// file as `<name>.before-restore`, then reopen and migrate.
    pub fn swap_in(&mut self, live: &Path, restored: &Path) -> AppResult<()> {
        // Close the live file first: Windows can't rename an open database.
        drop(std::mem::replace(
            &mut self.conn,
            Connection::open_in_memory()?,
        ));
        let keep = live.with_extension("db.before-restore");
        let _ = std::fs::remove_file(&keep);
        if live.exists() {
            std::fs::rename(live, &keep)?;
        }
        for ext in ["db-wal", "db-shm"] {
            let _ = std::fs::remove_file(live.with_extension(ext));
        }
        std::fs::rename(restored, live)?;
        let fresh = Self::open(live)?;
        self.conn = fresh.conn;
        Ok(())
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
            let is_forgotten: bool = tx
                .query_row(
                    "SELECT 1 FROM forgotten WHERE source = ?1 AND external_id = ?2",
                    params![c.source, c.external_id],
                    |_| Ok(true),
                )
                .optional()?
                .unwrap_or(false);
            if is_forgotten {
                stats.unchanged += 1;
                continue;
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

    /// Working folder a chat ran in, if it had one (Claude Code, Codex).
    pub fn conversation_project(&self, id: i64) -> AppResult<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT project FROM conversations WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .flatten())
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

    /// Full-text search over message text and titles, one hit per conversation
    /// (best match first). Every word must match; the last word may be a prefix.
    pub fn search(&self, query: &str, limit: i64) -> AppResult<Vec<SearchHit>> {
        let Some(fts) = fts_query(query) else {
            return Ok(Vec::new());
        };
        let title_like = format!("%{}%", query.trim().replace('%', "\\%").replace('_', "\\_"));
        let mut stmt = self.conn.prepare(
            "WITH hits AS MATERIALIZED (
                 SELECT m.conversation_id AS cid,
                        snippet(messages_fts, 0, '[', ']', '…', 12) AS snip,
                        bm25(messages_fts) AS rank
                 FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
                 WHERE messages_fts MATCH ?1
             ),
             best AS (
                 SELECT cid, snip, MIN(rank) AS rank FROM hits GROUP BY cid
                 UNION ALL
                 SELECT id, '', -1000.0 FROM conversations WHERE title LIKE ?2 ESCAPE '\\'
             )
             SELECT c.id, c.source, c.title, c.updated_at, MAX(b.snip), MIN(b.rank)
             FROM best b JOIN conversations c ON c.id = b.cid
             GROUP BY c.id ORDER BY MIN(b.rank) LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![fts, title_like, limit], |r| {
            Ok(SearchHit {
                conversation_id: r.get(0)?,
                source: r.get(1)?,
                title: r.get(2)?,
                updated_at: r.get(3)?,
                snippet: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Delete a conversation and everything derived from it here, and remember
    /// it so imports and auto-sync never bring it back. Source files are untouched.
    pub fn forget_conversation(&mut self, id: i64) -> AppResult<()> {
        let tx = self.conn.transaction()?;
        let key: Option<(String, String)> = tx
            .query_row(
                "SELECT source, external_id FROM conversations WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (source, external_id) =
            key.ok_or_else(|| AppError::Invalid("conversation not found".into()))?;
        tx.execute(
            "INSERT OR IGNORE INTO forgotten (source, external_id) VALUES (?1, ?2)",
            params![source, external_id],
        )?;
        tx.execute("DELETE FROM conversations WHERE id = ?1", [id])?; // messages cascade, FTS via trigger
        // A memory learned only from this chat is forgotten with it.
        tx.execute(
            "DELETE FROM facts WHERE id NOT IN (SELECT fact_id FROM fact_sources)",
            [],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Every saved verdict with the prompt it judged, newest first.
    pub fn list_verdicts(&self) -> AppResult<Vec<VerdictRecord>> {
        let mut stmt = self.conn.prepare(
            "SELECT v.comparison_id, c.prompt, v.verdict_json, v.created_at
             FROM verdicts v JOIN comparisons c ON c.id = v.comparison_id ORDER BY v.id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (comparison_id, prompt, json, created_at) = row?;
            // skip rows that can't be parsed rather than failing the whole list
            if let Ok(verdict) = serde_json::from_str(&json) {
                out.push(VerdictRecord {
                    comparison_id,
                    prompt,
                    verdict,
                    created_at,
                });
            }
        }
        Ok(out)
    }

    /// Per chat: title and the USER's messages joined and cut to MEMORY_CHARS
    /// characters, or MEMORY_FULL_CHARS with `full` (assistant text never
    /// included). With `only_new`, chats already processed at their current
    /// version are skipped.
    pub fn memory_inputs(&self, only_new: bool, full: bool) -> AppResult<Vec<MemoryInput>> {
        let mut stmt = self.conn.prepare(
            "SELECT c.id, c.source, c.title, c.updated_at,
                    COALESCE((SELECT substr(group_concat(content, ?3), 1, ?1)
                              FROM (SELECT content FROM messages m
                                    WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY m.idx)), '')
             FROM conversations c
             LEFT JOIN memory_processed p ON p.conversation_id = c.id
             WHERE NOT ?2 OR p.updated_at IS NULL OR p.updated_at <> c.updated_at
             ORDER BY c.updated_at DESC",
        )?;
        let limit = if full {
            MEMORY_FULL_CHARS
        } else {
            MEMORY_CHARS
        };
        // A full read keeps message boundaries (ASCII record separator) so the
        // UI can shorten long pasted messages one by one.
        let sep = if full { "\u{1e}" } else { "\n" };
        let rows = stmt.query_map(params![limit, only_new, sep], |r| {
            Ok(MemoryInput {
                conversation_id: r.get(0)?,
                source: r.get(1)?,
                title: r.get(2)?,
                updated_at: r.get(3)?,
                user_text: r.get(4)?,
            })
        })?;
        Ok(rows
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .filter(|i| !i.user_text.trim().is_empty())
            .collect())
    }

    pub fn mark_memory_processed(&mut self, ids: &[i64]) -> AppResult<()> {
        let tx = self.conn.transaction()?;
        for id in ids {
            tx.execute(
                "INSERT INTO memory_processed (conversation_id, updated_at)
                 SELECT id, updated_at FROM conversations WHERE id = ?1
                 ON CONFLICT (conversation_id) DO UPDATE SET updated_at = excluded.updated_at",
                [id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Store newly extracted facts as pending (the user reviews them).
    pub fn save_facts(&mut self, facts: &[FactIn]) -> AppResult<Vec<i64>> {
        let tx = self.conn.transaction()?;
        let mut ids = Vec::new();
        for f in facts {
            if f.text.trim().is_empty() || f.text.chars().count() > 300 {
                return Err(AppError::Invalid(
                    "fact text must be 1-300 characters".into(),
                ));
            }
            if !(0.0..=1.0).contains(&f.confidence) {
                return Err(AppError::Invalid(
                    "confidence must be between 0 and 1".into(),
                ));
            }
            tx.execute(
                "INSERT INTO facts (text, category, confidence, sources, learned_at, provider_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    f.text.trim(),
                    f.category,
                    f.confidence,
                    serde_json::to_string(&f.sources)?,
                    f.learned_at,
                    f.provider_id
                ],
            )?;
            let id = tx.last_insert_rowid();
            for cid in &f.conversation_ids {
                // chats forgotten meanwhile are simply not linked
                tx.execute(
                    "INSERT OR IGNORE INTO fact_sources (fact_id, conversation_id)
                     SELECT ?1, id FROM conversations WHERE id = ?2",
                    params![id, cid],
                )?;
            }
            ids.push(id);
        }
        tx.commit()?;
        Ok(ids)
    }

    pub fn list_facts(&self) -> AppResult<Vec<FactOut>> {
        let mut stmt = self.conn.prepare(
            "SELECT f.id, f.text, f.category, f.confidence, f.status, f.sources, f.learned_at, f.provider_id,
                    COALESCE((SELECT json_group_array(conversation_id) FROM fact_sources s WHERE s.fact_id = f.id), '[]')
             FROM facts f ORDER BY f.learned_at DESC, f.id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                FactOut {
                    id: r.get(0)?,
                    text: r.get(1)?,
                    category: r.get(2)?,
                    confidence: r.get(3)?,
                    status: r.get(4)?,
                    sources: Vec::new(),
                    learned_at: r.get(6)?,
                    provider_id: r.get(7)?,
                    conversation_ids: Vec::new(),
                },
                r.get::<_, String>(5)?,
                r.get::<_, String>(8)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (mut f, sources, convs) = row?;
            f.sources = serde_json::from_str(&sources).unwrap_or_default();
            f.conversation_ids = serde_json::from_str(&convs).unwrap_or_default();
            out.push(f);
        }
        Ok(out)
    }

    pub fn set_fact_status(&self, id: i64, status: &str) -> AppResult<()> {
        if !matches!(status, "pending" | "approved" | "rejected") {
            return Err(AppError::Invalid(format!("bad status '{status}'")));
        }
        let n = self.conn.execute(
            "UPDATE facts SET status = ?2 WHERE id = ?1",
            params![id, status],
        )?;
        if n == 0 {
            return Err(AppError::Invalid("memory not found".into()));
        }
        Ok(())
    }

    pub fn update_fact_text(&self, id: i64, text: &str) -> AppResult<()> {
        let text = text.trim();
        if text.is_empty() || text.chars().count() > 300 {
            return Err(AppError::Invalid(
                "fact text must be 1-300 characters".into(),
            ));
        }
        self.conn.execute(
            "UPDATE facts SET text = ?2 WHERE id = ?1",
            params![id, text],
        )?;
        Ok(())
    }

    pub fn delete_fact(&self, id: i64) -> AppResult<()> {
        self.conn.execute("DELETE FROM facts WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn list_prompts(&self) -> AppResult<Vec<SavedPrompt>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, name, text, created_at FROM prompts ORDER BY id DESC")?;
        let rows = stmt.query_map([], |r| {
            Ok(SavedPrompt {
                id: r.get(0)?,
                name: r.get(1)?,
                text: r.get(2)?,
                created_at: r.get(3)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn save_prompt(&self, name: &str, text: &str) -> AppResult<i64> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 80 {
            return Err(AppError::Invalid(
                "prompt name must be 1-80 characters".into(),
            ));
        }
        if text.trim().is_empty() || text.len() > 100_000 {
            return Err(AppError::Invalid("prompt text is empty or too long".into()));
        }
        self.conn.execute(
            "INSERT INTO prompts (name, text) VALUES (?1, ?2)",
            params![name, text],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn delete_prompt(&self, id: i64) -> AppResult<()> {
        self.conn
            .execute("DELETE FROM prompts WHERE id = ?1", [id])?;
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
        // the v5 search index is built from messages that existed before the upgrade
        assert_eq!(db.search("yo", 5).unwrap().len(), 1);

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
    fn builds_safe_fts_queries() {
        assert_eq!(
            fts_query("rate limit").as_deref(),
            Some("\"rate\" AND \"limit\"*")
        );
        assert_eq!(
            fts_query("  \"; DROP TABLE x; -- ").as_deref(),
            Some("\"DROP\" AND \"TABLE\" AND \"x\"*")
        );
        assert_eq!(
            fts_query("NEAR(a b) OR c").as_deref(),
            Some("\"NEAR\" AND \"a\" AND \"b\" AND \"OR\" AND \"c\"*")
        );
        assert_eq!(fts_query(" ?! "), None);
    }

    #[test]
    fn searches_message_text_and_titles_one_hit_per_chat() {
        let mut db = Db::open_in_memory().unwrap();
        let mut a = conv("a", "2026-01-02T00:00:00Z", 2);
        a.messages[0].content = "How do I add rate limiting to the login route?".into();
        a.messages[1].content = "Use a token bucket; rate limiting per user.".into();
        let mut b = conv("b", "2026-01-03T00:00:00Z", 2);
        b.title = "Rate card for freelancing".into();
        let c = conv("c", "2026-01-04T00:00:00Z", 2);
        db.upsert_conversations(&[a, b, c]).unwrap();

        let hits = db.search("rate", 10).unwrap();
        let titles: Vec<_> = hits.iter().map(|h| h.title.as_str()).collect();
        assert_eq!(hits.len(), 2, "{titles:?}");
        assert!(titles.contains(&"t-a") && titles.contains(&"Rate card for freelancing"));
        let a_hit = hits.iter().find(|h| h.title == "t-a").unwrap();
        assert!(
            a_hit.snippet.contains("[rate]")
                || a_hit.snippet.contains("[Use]")
                || a_hit.snippet.contains('['),
            "{}",
            a_hit.snippet
        );

        assert_eq!(
            db.search("token buck", 10).unwrap().len(),
            1,
            "prefix on the last word"
        );
        assert!(db.search("nothing-matches-this", 10).unwrap().is_empty());
        assert!(db.search("%", 10).unwrap().is_empty());
    }

    #[test]
    fn search_index_follows_updates_and_deletes() {
        let mut db = Db::open_in_memory().unwrap();
        let mut a = conv("a", "2026-01-02T00:00:00Z", 1);
        a.messages[0].content = "kubernetes ingress".into();
        db.upsert_conversations(&[a.clone()]).unwrap();
        assert_eq!(db.search("kubernetes", 5).unwrap().len(), 1);
        // re-import with changed text replaces the indexed text
        a.updated_at = "2026-01-03T00:00:00Z".into();
        a.messages[0].content = "docker compose".into();
        db.upsert_conversations(&[a]).unwrap();
        assert!(db.search("kubernetes", 5).unwrap().is_empty());
        assert_eq!(db.search("docker", 5).unwrap().len(), 1);
    }

    #[test]
    fn forgetting_removes_everything_and_blocks_reimport() {
        let mut db = Db::open_in_memory().unwrap();
        let mut a = conv("a", "2026-01-02T00:00:00Z", 2);
        a.messages[0].content = "secret plans".into();
        db.upsert_conversations(&[a.clone()]).unwrap();
        let id = db.list_conversations().unwrap()[0].id;

        db.forget_conversation(id).unwrap();
        assert_eq!(db.count("conversations") + db.count("messages"), 0);
        assert!(
            db.search("secret", 5).unwrap().is_empty(),
            "gone from the search index"
        );

        let stats = db.upsert_conversations(&[a]).unwrap();
        assert_eq!(
            stats,
            UpsertStats {
                inserted: 0,
                updated: 0,
                unchanged: 1
            }
        );
        assert_eq!(
            db.count("conversations"),
            0,
            "a forgotten chat is not re-imported"
        );
        assert!(db.forget_conversation(id).is_err());
    }

    #[test]
    fn lists_verdicts_with_their_prompt() {
        let mut db = Db::open_in_memory().unwrap();
        let resp = |p: &str| ResponseIn {
            provider_id: p.into(),
            status: "done".into(),
            content: "x".into(),
            error: None,
            duration_ms: None,
        };
        let (cid, _) = db
            .save_comparison("Write a Rust parser", &[resp("a"), resp("b")])
            .unwrap();
        db.save_verdict(cid, "j", &serde_json::json!({"overall": {"winner": "r1"}}))
            .unwrap();
        let list = db.list_verdicts().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].prompt, "Write a Rust parser");
        assert_eq!(list[0].verdict["overall"]["winner"], "r1");
    }

    fn fact_in(text: &str, convs: &[i64]) -> FactIn {
        FactIn {
            text: text.into(),
            category: "preference".into(),
            confidence: 0.8,
            sources: vec!["claude-code".into()],
            learned_at: "2026-01-02T00:00:00Z".into(),
            provider_id: "codex-cli".into(),
            conversation_ids: convs.to_vec(),
        }
    }

    #[test]
    fn memory_inputs_use_only_user_messages_trimmed_and_track_processing() {
        let mut db = Db::open_in_memory().unwrap();
        let mut a = conv("a", "2026-01-02T00:00:00Z", 4);
        a.messages[0].content = "I prefer Rust".into();
        a.messages[1].content = "ASSISTANT SECRET".into();
        a.messages[2].content = "x".repeat(3000);
        db.upsert_conversations(&[a.clone()]).unwrap();
        let id = db.list_conversations().unwrap()[0].id;

        let inputs = db.memory_inputs(true, false).unwrap();
        assert_eq!(inputs.len(), 1);
        assert!(inputs[0].user_text.starts_with("I prefer Rust\n"));
        assert_eq!(inputs[0].user_text.chars().count(), 1500);
        assert!(!inputs[0].user_text.contains("ASSISTANT"));
        let full = db.memory_inputs(true, true).unwrap();
        assert_eq!(
            full[0].user_text.chars().count(),
            "I prefer Rust
"
            .len()
                + 3000,
            "a full read keeps all user text"
        );
        assert!(!full[0].user_text.contains("ASSISTANT"));

        db.mark_memory_processed(&[id]).unwrap();
        assert!(
            db.memory_inputs(true, false).unwrap().is_empty(),
            "processed chats are skipped"
        );
        assert_eq!(
            db.memory_inputs(false, false).unwrap().len(),
            1,
            "unless asked for all"
        );

        a.updated_at = "2026-01-05T00:00:00Z".into();
        a.messages.push(MessageDto {
            role: "user".into(),
            content: "more".into(),
            created_at: None,
        });
        db.upsert_conversations(&[a]).unwrap();
        assert_eq!(
            db.memory_inputs(true, false).unwrap().len(),
            1,
            "a chat that changed is read again"
        );
    }

    #[test]
    fn facts_lifecycle_and_forgetting_their_only_source() {
        let mut db = Db::open_in_memory().unwrap();
        db.upsert_conversations(&[
            conv("a", "2026-01-02T00:00:00Z", 2),
            conv("b", "2026-01-03T00:00:00Z", 2),
        ])
        .unwrap();
        let ids: Vec<i64> = db
            .list_conversations()
            .unwrap()
            .iter()
            .map(|c| c.id)
            .collect();
        let (b, a) = (ids[0], ids[1]);
        let f = db
            .save_facts(&[
                fact_in("Prefers Rust", &[a]),
                fact_in("Builds Carryover", &[a, b, 999]),
            ])
            .unwrap();

        let facts = db.list_facts().unwrap();
        assert_eq!(facts.len(), 2);
        assert!(facts.iter().all(|x| x.status == "pending"));
        let carry = facts.iter().find(|x| x.text == "Builds Carryover").unwrap();
        let mut linked = carry.conversation_ids.clone();
        linked.sort();
        assert_eq!(
            linked,
            {
                let mut v = vec![a, b];
                v.sort();
                v
            },
            "unknown chat 999 is not linked"
        );

        db.set_fact_status(f[0], "approved").unwrap();
        assert!(db.set_fact_status(f[0], "maybe").is_err());
        db.update_fact_text(f[0], "Prefers Rust for CLIs").unwrap();

        // forgetting chat a removes the fact that only it supported, keeps the shared one
        db.forget_conversation(a).unwrap();
        let left: Vec<String> = db
            .list_facts()
            .unwrap()
            .into_iter()
            .map(|x| x.text)
            .collect();
        assert_eq!(left, ["Builds Carryover"]);
        assert!(db.save_facts(&[fact_in("", &[b])]).is_err());
    }

    #[test]
    fn prompt_library_crud_and_validation() {
        let db = Db::open_in_memory().unwrap();
        let id = db
            .save_prompt(" Code review ", "Review this diff for bugs")
            .unwrap();
        db.save_prompt("Explain", "Explain like I'm five").unwrap();
        let list = db.list_prompts().unwrap();
        assert_eq!(
            list.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(),
            ["Explain", "Code review"]
        );
        db.delete_prompt(id).unwrap();
        assert_eq!(db.list_prompts().unwrap().len(), 1);
        assert!(db.save_prompt("", "x").is_err());
        assert!(db.save_prompt("n", "   ").is_err());
    }

    #[test]
    fn restoring_swaps_in_the_backup_and_keeps_the_old_file() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path().join("carryover.db");
        let mut db = Db::open(&live).unwrap();
        db.upsert_conversations(&[conv("current", "2026-01-02T00:00:00Z", 1)])
            .unwrap();

        let other_path = dir.path().join("other.db");
        {
            let mut other = Db::open(&other_path).unwrap();
            other
                .upsert_conversations(&[conv("from-backup", "2026-01-03T00:00:00Z", 1)])
                .unwrap();
        }
        db.swap_in(&live, &other_path).unwrap();

        let ids: Vec<String> = db
            .list_conversations()
            .unwrap()
            .into_iter()
            .map(|c| c.external_id)
            .collect();
        assert_eq!(ids, ["from-backup"]);
        assert!(
            live.with_extension("db.before-restore").exists(),
            "old data is kept"
        );
        assert_eq!(db.schema_version().unwrap(), MIGRATIONS.len());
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
