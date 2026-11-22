//! Built-in MCP server (stdio, JSON-RPC 2.0) so Claude Desktop, Claude Code
//! and Codex can read the user's Carryover memory.
//!
//! Privacy: whatever an MCP client reads is sent on to that client's model
//! provider. So only facts the user APPROVED are exposed, plus chat titles and
//! dates; message text never is. The database is opened read-only.

use std::io::{BufRead, Write};
use std::path::PathBuf;

use rusqlite::{Connection, OpenFlags, params};
use serde_json::{Value, json};

const PROTOCOL: &str = "2025-06-18";

/// Where the desktop app keeps its database (Tauri's app_data_dir), or $CARRYOVER_DB.
pub fn default_db_path() -> PathBuf {
    if let Some(p) = std::env::var_os("CARRYOVER_DB") {
        return PathBuf::from(p);
    }
    let base = if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support"))
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
    };
    base.unwrap_or_default()
        .join("dev.carryover.app")
        .join("carryover.db")
}

pub fn open_db(path: &std::path::Path) -> rusqlite::Result<Connection> {
    Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
}

fn tools() -> Value {
    json!([
        {
            "name": "get_memories",
            "description": "Facts the user has approved about themselves (preferences, projects, tools, skills, goals, decisions), gathered from their chats in other AI apps. Call this at the start of a conversation to personalize answers.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "category": {
                        "type": "string",
                        "enum": ["preference", "project", "tool", "skill", "goal", "decision", "personal"],
                        "description": "Only return this kind of fact."
                    }
                }
            }
        },
        {
            "name": "search_memories",
            "description": "Find approved facts about the user that mention the given words.",
            "inputSchema": {
                "type": "object",
                "properties": { "query": { "type": "string" } },
                "required": ["query"]
            }
        },
        {
            "name": "list_recent_chats",
            "description": "Titles and dates of the user's recent chats across AI apps (no message text), to see what they have been working on.",
            "inputSchema": {
                "type": "object",
                "properties": { "limit": { "type": "integer", "minimum": 1, "maximum": 50 } }
            }
        }
    ])
}

fn text_result(text: String) -> Value {
    json!({ "content": [{ "type": "text", "text": text }] })
}

fn facts(db: &Connection, category: Option<&str>, query: Option<&str>) -> rusqlite::Result<String> {
    let like = query.map(|q| format!("%{}%", q.trim().replace(['%', '_'], "")));
    let mut stmt = db.prepare(
        "SELECT text, category, sources, learned_at FROM facts
         WHERE status = 'approved' AND (?1 IS NULL OR category = ?1) AND (?2 IS NULL OR text LIKE ?2)
         ORDER BY learned_at DESC, confidence DESC LIMIT 200",
    )?;
    let rows: Vec<(String, String, String, String)> = stmt
        .query_map(params![category, like], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?
        .collect::<Result<_, _>>()?;
    if rows.is_empty() {
        return Ok(
            "No approved memories match. The user can approve memories in the Carryover app."
                .into(),
        );
    }
    let mut out = String::from("Facts the user approved (newest first):\n");
    for (text, cat, sources, learned) in rows {
        let from: Vec<String> = serde_json::from_str(&sources).unwrap_or_default();
        out.push_str(&format!(
            "- [{cat}] {text} (learned {}; from {})\n",
            &learned[..learned.len().min(10)],
            from.join(", ")
        ));
    }
    Ok(out)
}

fn recent_chats(db: &Connection, limit: i64) -> rusqlite::Result<String> {
    let mut stmt = db.prepare(
        "SELECT title, source, updated_at FROM conversations ORDER BY updated_at DESC LIMIT ?1",
    )?;
    let rows: Vec<(String, String, String)> = stmt
        .query_map([limit], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<Result<_, _>>()?;
    let mut out = String::from("Recent chats (title, app, date):\n");
    for (title, source, updated) in rows {
        out.push_str(&format!(
            "- {title} ({source}, {})\n",
            &updated[..updated.len().min(10)]
        ));
    }
    Ok(out)
}

fn call_tool(db: &Connection, name: &str, args: &Value) -> Result<Value, String> {
    let s = |k: &str| args.get(k).and_then(Value::as_str);
    let res = match name {
        "get_memories" => facts(db, s("category"), None),
        "search_memories" => match s("query") {
            Some(q) if !q.trim().is_empty() => facts(db, None, Some(q)),
            _ => return Err("query is required".into()),
        },
        "list_recent_chats" => recent_chats(
            db,
            args.get("limit")
                .and_then(Value::as_i64)
                .unwrap_or(20)
                .clamp(1, 50),
        ),
        _ => return Err(format!("unknown tool '{name}'")),
    };
    res.map(text_result)
        .map_err(|e| format!("could not read Carryover memory: {e}"))
}

/// Handle one JSON-RPC message. Returns None for notifications.
pub fn handle(db: &Connection, msg: &Value) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let id = id?; // notifications (no id) get no reply
    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": params.get("protocolVersion").and_then(Value::as_str).unwrap_or(PROTOCOL),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "carryover", "version": env!("CARGO_PKG_VERSION") },
            "instructions": "Carryover holds facts the user approved about themselves, gathered from their other AI apps. Use get_memories to personalize answers."
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools() })),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            match call_tool(db, name, &args) {
                Ok(v) => Ok(v),
                Err(e) => {
                    Ok(json!({ "content": [{ "type": "text", "text": e }], "isError": true }))
                }
            }
        }
        _ => Err(json!({ "code": -32601, "message": format!("method not found: {method}") })),
    };
    Some(match result {
        Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
        Err(e) => json!({ "jsonrpc": "2.0", "id": id, "error": e }),
    })
}

/// Serve MCP over stdin/stdout until stdin closes.
pub fn serve_stdio() -> std::io::Result<()> {
    let path = default_db_path();
    let db = open_db(&path)
        .map_err(|e| std::io::Error::other(format!("cannot open {}: {e}", path.display())))?;
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(msg) => handle(&db, &msg),
            Err(_) => Some(
                json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "parse error" } }),
            ),
        };
        if let Some(r) = reply {
            writeln!(stdout, "{r}")?;
            stdout.flush()?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE facts (text TEXT, category TEXT, confidence REAL, status TEXT, sources TEXT, learned_at TEXT);
             INSERT INTO facts VALUES
               ('Prefers Rust for CLIs', 'preference', 0.9, 'approved', '[\"codex\"]', '2026-11-01T00:00:00Z'),
               ('Builds Carryover', 'project', 0.8, 'approved', '[\"claude-code\"]', '2026-11-05T00:00:00Z'),
               ('Pending guess', 'preference', 0.5, 'pending', '[]', '2026-11-06T00:00:00Z'),
               ('Rejected guess', 'preference', 0.5, 'rejected', '[]', '2026-11-06T00:00:00Z');
             CREATE TABLE conversations (title TEXT, source TEXT, updated_at TEXT);
             INSERT INTO conversations VALUES ('Fix login', 'codex', '2026-11-07T00:00:00Z');",
        )
        .unwrap();
        c
    }

    fn call(c: &Connection, name: &str, args: Value) -> Value {
        handle(c, &json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}})).unwrap()
    }
    fn text(v: &Value) -> String {
        v["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_string()
    }

    #[test]
    fn initializes_and_lists_tools() {
        let c = db();
        let init = handle(&c, &json!({"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-03-26"}})).unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(init["result"]["serverInfo"]["name"], "carryover");
        assert!(
            handle(
                &c,
                &json!({"jsonrpc":"2.0","method":"notifications/initialized"})
            )
            .is_none()
        );
        let list = handle(&c, &json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})).unwrap();
        let names: Vec<&str> = list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        assert_eq!(
            names,
            ["get_memories", "search_memories", "list_recent_chats"]
        );
    }

    #[test]
    fn exposes_only_approved_facts() {
        let c = db();
        let all = text(&call(&c, "get_memories", json!({})));
        assert!(all.contains("Prefers Rust for CLIs") && all.contains("Builds Carryover"));
        assert!(!all.contains("Pending") && !all.contains("Rejected"));
        assert!(
            all.find("Builds Carryover").unwrap() < all.find("Prefers Rust").unwrap(),
            "newest first"
        );

        let projects = text(&call(&c, "get_memories", json!({"category": "project"})));
        assert!(projects.contains("Builds Carryover") && !projects.contains("Rust"));
        assert!(
            text(&call(&c, "search_memories", json!({"query": "rust"}))).contains("Prefers Rust")
        );
        assert!(
            text(&call(&c, "search_memories", json!({"query": "zzz"})))
                .contains("No approved memories")
        );
    }

    #[test]
    fn lists_chat_titles_without_message_text() {
        let c = db();
        assert!(
            text(&call(&c, "list_recent_chats", json!({"limit": 5})))
                .contains("Fix login (codex, 2026-11-07)")
        );
    }

    #[test]
    fn reports_errors_the_mcp_way() {
        let c = db();
        let bad = call(&c, "search_memories", json!({}));
        assert_eq!(bad["result"]["isError"], true);
        let unknown = handle(
            &c,
            &json!({"jsonrpc":"2.0","id":9,"method":"resources/list"}),
        )
        .unwrap();
        assert_eq!(unknown["error"]["code"], -32601);
    }
}
