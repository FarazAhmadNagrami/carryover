//! Read-only access to apps that keep chats in SQLite instead of files.
//!
//! * Codex app / IDE: `~/.codex/state_*.sqlite` (threads) and
//!   `~/.codex/thread_history_*.sqlite` (items). Only the user's own threads are
//!   listed; sub-agent and automatic "guardian" review threads are skipped.
//! * Antigravity: `~/.gemini/antigravity/conversation_summaries.db`. Full
//!   transcripts are stored in an undocumented binary format, so only the title,
//!   preview, workspace and date are read.
//!
//! Each conversation is returned as JSONL in the shape the TypeScript parsers
//! already understand, so parsing rules stay in `core/importers/`.

use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::{Value, json};

use crate::error::{AppError, AppResult};
use crate::sessions::SessionFile;

pub const CODEX_PREFIX: &str = "codex-thread:";
pub const ANTIGRAVITY_PREFIX: &str = "antigravity:";

fn open_ro(path: &Path) -> AppResult<Connection> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(Duration::from_secs(3))?;
    Ok(conn)
}

/// Newest `<prefix><n>.sqlite` in a folder (Codex bumps the number on schema changes).
fn newest_versioned(dir: &Path, prefix: &str) -> Option<PathBuf> {
    std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let n: u32 = name
                .strip_prefix(prefix)?
                .strip_suffix(".sqlite")?
                .parse()
                .ok()?;
            Some((n, e.path()))
        })
        .max_by_key(|(n, _)| *n)
        .map(|(_, p)| p)
}

/// Ids are interpolated into virtual paths, so keep them boring.
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

// ------------------------------------------------------------------ Codex

const USER_THREADS: &str =
    "source NOT LIKE '{%' AND COALESCE(thread_source, '') NOT IN ('subagent', 'guardian_review')";

/// The user's own Codex threads (CLI, IDE extension and desktop app).
pub fn list_codex_threads(codex_home: &Path) -> AppResult<Vec<SessionFile>> {
    let Some(state) = newest_versioned(codex_home, "state_") else {
        return Ok(Vec::new());
    };
    let conn = open_ro(&state)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT id, COALESCE(updated_at_ms, updated_at * 1000, 0) FROM threads WHERE {USER_THREADS} ORDER BY 2 DESC"
    ))?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
    let mut out = Vec::new();
    for row in rows {
        let (id, mtime_ms) = row?;
        if valid_id(&id) {
            out.push(SessionFile {
                path: format!("{CODEX_PREFIX}{id}"),
                mtime_ms,
                size: 0,
            });
        }
    }
    Ok(out)
}

/// One thread as Codex rollout JSONL (session_meta, turn_context, messages).
pub fn read_codex_thread(codex_home: &Path, id: &str) -> AppResult<String> {
    if !valid_id(id) {
        return Err(AppError::Invalid("invalid thread id".into()));
    }
    let state = newest_versioned(codex_home, "state_")
        .ok_or_else(|| AppError::Invalid("Codex data not found".into()))?;
    let conn = open_ro(&state)?;
    let meta = conn
        .query_row(
            &format!(
                "SELECT COALESCE(created_at_ms, created_at * 1000), cwd, model, COALESCE(NULLIF(title, ''), NULL)
                 FROM threads WHERE id = ?1 AND {USER_THREADS}"
            ),
            [id],
            |r| {
                Ok((
                    r.get::<_, Option<i64>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| AppError::Invalid("thread not found".into()))?;
    let (created_ms, cwd, model, title) = meta;

    let iso = |ms: i64| {
        (ms >= 0).then(|| humantime_iso(std::time::UNIX_EPOCH + Duration::from_millis(ms as u64)))
    };

    let mut lines = vec![json!({
        "type": "session_meta",
        "timestamp": created_ms.and_then(iso),
        "payload": { "id": id, "timestamp": created_ms.and_then(iso), "cwd": cwd },
    })];
    if let Some(m) = model {
        lines.push(json!({ "type": "turn_context", "payload": { "model": m } }));
    }
    if let Some(t) = title {
        lines.push(json!({ "type": "thread_title", "payload": { "title": t } }));
    }

    if let Some(history) = newest_versioned(codex_home, "thread_history_") {
        let h = open_ro(&history)?;
        let mut stmt = h.prepare(
            "SELECT item_type, item_json, created_at_ms FROM thread_items
             WHERE thread_id = ?1 AND item_type IN ('userMessage', 'agentMessage')
             ORDER BY rollout_ordinal",
        )?;
        let rows = stmt.query_map([id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<i64>>(2)?,
            ))
        })?;
        for row in rows {
            let (kind, raw, at) = row?;
            let Ok(item) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            let (role, block_type, text) = if kind == "userMessage" {
                let text = item
                    .get("content")
                    .and_then(Value::as_array)
                    .map(|blocks| {
                        blocks
                            .iter()
                            .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                            .filter_map(|b| b.get("text").and_then(Value::as_str))
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                    .unwrap_or_default();
                ("user", "input_text", text)
            } else {
                (
                    "assistant",
                    "output_text",
                    item.get("text")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                )
            };
            if text.trim().is_empty() {
                continue;
            }
            lines.push(json!({
                "type": "response_item",
                "timestamp": at.and_then(iso),
                "payload": { "type": "message", "role": role, "content": [{ "type": block_type, "text": text }] },
            }));
        }
    }
    Ok(lines.iter().map(|l| l.to_string() + "\n").collect())
}

/// RFC 3339 / ISO-8601 in UTC without extra dependencies.
fn humantime_iso(t: std::time::SystemTime) -> String {
    let d = t.duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let secs = d.as_secs() as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // civil-from-days (Howard Hinnant's algorithm)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60,
        d.subsec_millis()
    )
}

// ------------------------------------------------------------- Antigravity

fn antigravity_db(root: &Path) -> PathBuf {
    root.join("conversation_summaries.db")
}

/// Stable change marker for a timestamp string (the summaries table has no epoch column).
fn fnv1a(s: &str) -> i64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    (h >> 1) as i64
}

pub fn list_antigravity(root: &Path) -> AppResult<Vec<SessionFile>> {
    let db = antigravity_db(root);
    if !db.exists() {
        return Ok(Vec::new());
    }
    let conn = open_ro(&db)?;
    let mut stmt = conn.prepare(
        "SELECT conversation_id, COALESCE(last_modified_time, '') || ':' || COALESCE(step_count, 0)
         FROM conversation_summaries
         WHERE COALESCE(nesting_depth, 0) = 0 AND COALESCE(step_count, 0) > 0",
    )?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let mut out = Vec::new();
    for row in rows {
        let (id, marker) = row?;
        if valid_id(&id) {
            out.push(SessionFile {
                path: format!("{ANTIGRAVITY_PREFIX}{id}"),
                mtime_ms: fnv1a(&marker),
                size: 0,
            });
        }
    }
    Ok(out)
}

/// One summary as a single JSON line (see core/importers/antigravity.ts).
pub fn read_antigravity(root: &Path, id: &str) -> AppResult<String> {
    if !valid_id(id) {
        return Err(AppError::Invalid("invalid conversation id".into()));
    }
    let conn = open_ro(&antigravity_db(root))?;
    let row = conn
        .query_row(
            "SELECT conversation_id, title, preview, last_modified_time, workspace_uris, step_count
             FROM conversation_summaries WHERE conversation_id = ?1",
            [id],
            |r| {
                Ok(json!({
                    "conversationId": r.get::<_, String>(0)?,
                    "title": r.get::<_, Option<String>>(1)?,
                    "preview": r.get::<_, Option<String>>(2)?,
                    "lastModified": r.get::<_, Option<String>>(3)?,
                    "workspaceUris": r.get::<_, Option<String>>(4)?,
                    "stepCount": r.get::<_, Option<i64>>(5)?,
                }))
            },
        )
        .optional()?
        .ok_or_else(|| AppError::Invalid("conversation not found".into()))?;
    Ok(row.to_string() + "\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn codex_fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let state = Connection::open(dir.path().join("state_5.sqlite")).unwrap();
        state
            .execute_batch(
                "CREATE TABLE threads (id TEXT, created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER,
                   updated_at_ms INTEGER, source TEXT, thread_source TEXT, cwd TEXT, model TEXT, title TEXT);
                 INSERT INTO threads VALUES
                   ('t-user', 1, 2, 1767225600000, 1767225900000, 'vscode', 'user', 'C:/api', 'gpt-5.5', 'Fix login'),
                   ('t-cli', 1, 2, 1767225600000, 1767225600500, 'cli', NULL, NULL, NULL, ''),
                   ('t-guard', 1, 2, 1, 2, '{\"subagent\":{\"other\":\"guardian\"}}', 'guardian_review', NULL, NULL, 'review'),
                   ('t-sub', 1, 2, 1, 2, 'vscode', 'subagent', NULL, NULL, 'sub');",
            )
            .unwrap();
        // older schema file must be ignored in favour of the newest one
        Connection::open(dir.path().join("state_4.sqlite"))
            .unwrap()
            .execute_batch("CREATE TABLE x (y);")
            .unwrap();
        let hist = Connection::open(dir.path().join("thread_history_1.sqlite")).unwrap();
        hist.execute_batch(
            r#"CREATE TABLE thread_items (thread_id TEXT, rollout_ordinal INTEGER, created_at_ms INTEGER, item_json TEXT, item_type TEXT);
               INSERT INTO thread_items VALUES
                 ('t-user', 1, 1767225601000, '{"type":"userMessage","content":[{"type":"text","text":"Add rate limiting"}]}', 'userMessage'),
                 ('t-user', 2, 1767225602000, '{"type":"reasoning","summary":[]}', 'reasoning'),
                 ('t-user', 3, 1767225603000, '{"type":"commandExecution","aggregatedOutput":"SECRET OUTPUT"}', 'commandExecution'),
                 ('t-user', 4, 1767225604000, '{"type":"agentMessage","text":"Done, added a limiter."}', 'agentMessage'),
                 ('t-user', 5, 1767225605000, '{"type":"agentMessage","text":"   "}', 'agentMessage');"#,
        )
        .unwrap();
        dir
    }

    #[test]
    fn lists_only_the_users_own_codex_threads() {
        let dir = codex_fixture();
        let threads = list_codex_threads(dir.path()).unwrap();
        let ids: Vec<_> = threads.iter().map(|t| t.path.as_str()).collect();
        assert_eq!(ids, ["codex-thread:t-user", "codex-thread:t-cli"]);
        assert_eq!(threads[0].mtime_ms, 1767225900000);
    }

    #[test]
    fn converts_a_thread_to_rollout_jsonl_with_text_only() {
        let dir = codex_fixture();
        let out = read_codex_thread(dir.path(), "t-user").unwrap();
        let lines: Vec<Value> = out
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(
            lines[0]["payload"],
            json!({"id": "t-user", "timestamp": "2026-01-01T00:00:00.000Z", "cwd": "C:/api"})
        );
        assert_eq!(lines[1]["payload"]["model"], "gpt-5.5");
        assert_eq!(
            lines[2],
            json!({"type": "thread_title", "payload": {"title": "Fix login"}})
        );
        assert_eq!(
            lines[3]["payload"]["content"][0],
            json!({"type": "input_text", "text": "Add rate limiting"})
        );
        assert_eq!(lines[4]["payload"]["role"], "assistant");
        assert_eq!(lines.len(), 5);
        assert!(!out.contains("SECRET OUTPUT"));
    }

    #[test]
    fn refuses_sub_agent_threads_and_bad_ids() {
        let dir = codex_fixture();
        assert!(read_codex_thread(dir.path(), "t-guard").is_err());
        assert!(read_codex_thread(dir.path(), "x' OR '1'='1").is_err());
    }

    #[test]
    fn missing_codex_data_means_no_threads() {
        assert!(
            list_codex_threads(Path::new("/definitely/not/here"))
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn reads_antigravity_summaries() {
        let dir = tempfile::tempdir().unwrap();
        let conn = Connection::open(dir.path().join("conversation_summaries.db")).unwrap();
        conn.execute_batch(
            "CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT, step_count INTEGER,
               last_modified_time TEXT, workspace_uris TEXT, nesting_depth INTEGER);
             INSERT INTO conversation_summaries VALUES
               ('a-1', 'Build a 3D factory', 'make an isometric factory', 104, '2026-02-28 12:34:56.1234567+05:30', '[\"file:///c%3A/dev/factory\"]', 0),
               ('a-empty', '', '', 0, '2026-02-01 00:00:00+00:00', '', 0),
               ('a-child', 'sub', 'x', 5, '2026-02-01 00:00:00+00:00', '', 1);",
        )
        .unwrap();
        let list = list_antigravity(dir.path()).unwrap();
        assert_eq!(
            list.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(),
            ["antigravity:a-1"]
        );
        let v: Value =
            serde_json::from_str(read_antigravity(dir.path(), "a-1").unwrap().trim()).unwrap();
        assert_eq!(v["title"], "Build a 3D factory");
        assert_eq!(v["stepCount"], 104);
        assert!(
            list_antigravity(Path::new("/definitely/not/here"))
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn formats_utc_timestamps() {
        let t = std::time::UNIX_EPOCH + Duration::from_millis(1_767_225_600_500);
        assert_eq!(humantime_iso(t), "2026-01-01T00:00:00.500Z");
        assert_eq!(
            humantime_iso(std::time::UNIX_EPOCH + Duration::from_secs(951_782_400)),
            "2000-02-29T00:00:00.000Z"
        );
    }
}
