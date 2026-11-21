//! Reads Claude Code session files straight from disk
//! (`~/.claude/projects/<project-dir>/<session-id>.jsonl`). Read-only.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionFile {
    pub path: String,
    pub mtime_ms: i64,
    pub size: u64,
}

/// `$CLAUDE_CONFIG_DIR/projects`, else `~/.claude/projects`.
pub fn sessions_root(home: &Path) -> PathBuf {
    std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".claude"))
        .join("projects")
}

/// All `<root>/<project>/<session>.jsonl` files. Sub-agent transcripts live
/// deeper in the tree and are intentionally skipped.
pub fn list_session_files(root: &Path) -> AppResult<Vec<SessionFile>> {
    let mut out = Vec::new();
    let Ok(projects) = std::fs::read_dir(root) else {
        return Ok(out);
    };
    for project in projects.flatten() {
        if !project.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let Ok(files) = std::fs::read_dir(project.path()) else {
            continue;
        };
        for f in files.flatten() {
            let path = f.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Ok(meta) = f.metadata() else { continue };
            if !meta.is_file() {
                continue;
            }
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as i64);
            out.push(SessionFile {
                path: path.display().to_string(),
                mtime_ms,
                size: meta.len(),
            });
        }
    }
    out.sort_by_key(|f| std::cmp::Reverse(f.mtime_ms));
    Ok(out)
}

/// Read one session file, refusing anything outside the sessions folder.
pub fn read_session(root: &Path, path: &str) -> AppResult<String> {
    let root = root.canonicalize()?;
    let target = Path::new(path)
        .canonicalize()
        .map_err(|_| AppError::Invalid("session file not found".into()))?;
    if !target.starts_with(&root) || target.extension().and_then(|e| e.to_str()) != Some("jsonl") {
        return Err(AppError::Invalid("not a Claude Code session file".into()));
    }
    let bytes = std::fs::read(&target)?;
    Ok(slim_session(&String::from_utf8_lossy(&bytes)))
}

/// Shrink a session to the records the TypeScript importer actually uses
/// before it crosses IPC. Real sessions are mostly tool output (tens of MB);
/// this keeps titles plus user/assistant text blocks and drops the rest.
/// Parsing rules stay in `core/importers/claudeCode.ts`; this only removes
/// data that parser would discard anyway.
pub fn slim_session(jsonl: &str) -> String {
    use serde_json::{Map, Value, json};

    let mut out = String::new();
    for line in jsonl.lines() {
        let Ok(Value::Object(rec)) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let kind = rec.get("type").and_then(Value::as_str).unwrap_or("");
        let slim = match kind {
            "ai-title" | "custom-title" => Value::Object(rec),
            "user" | "assistant" => {
                if rec.get("isSidechain") == Some(&Value::Bool(true)) {
                    continue;
                }
                let Some(msg) = rec.get("message").and_then(Value::as_object) else {
                    continue;
                };
                let content = match msg.get("content") {
                    Some(Value::String(s)) => Value::String(s.clone()),
                    Some(Value::Array(blocks)) => {
                        let text: Vec<Value> = blocks
                            .iter()
                            .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                            .cloned()
                            .collect();
                        if text.is_empty() {
                            continue;
                        }
                        Value::Array(text)
                    }
                    _ => continue,
                };
                let mut m = Map::new();
                m.insert(
                    "role".into(),
                    msg.get("role").cloned().unwrap_or(Value::Null),
                );
                if let Some(model) = msg.get("model") {
                    m.insert("model".into(), model.clone());
                }
                m.insert("content".into(), content);
                let mut r = Map::new();
                for key in ["type", "sessionId", "timestamp", "cwd", "isMeta"] {
                    if let Some(v) = rec.get(key) {
                        r.insert(key.into(), v.clone());
                    }
                }
                r.insert("message".into(), Value::Object(m));
                Value::Object(r)
            }
            // keep the session id even if no message carries one
            _ => match rec.get("sessionId") {
                Some(id) if !out.contains("\"sessionId\"") => {
                    json!({ "type": "meta", "sessionId": id })
                }
                _ => continue,
            },
        };
        out.push_str(&slim.to_string());
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const SESSION: &str =
        "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"hi\"}}\n";

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("projects");
        fs::create_dir_all(root.join("C--dev-a/sess-1/subagents")).unwrap();
        fs::write(root.join("C--dev-a/sess-1.jsonl"), SESSION).unwrap();
        fs::write(root.join("C--dev-a/notes.txt"), "x").unwrap();
        fs::write(root.join("C--dev-a/sess-1/subagents/agent.jsonl"), "{}").unwrap();
        fs::write(dir.path().join("secret.jsonl"), "private").unwrap();
        (dir, root)
    }

    #[test]
    fn lists_top_level_session_files_only() {
        let (_d, root) = setup();
        let files = list_session_files(&root).unwrap();
        assert_eq!(files.len(), 1);
        assert!(files[0].path.ends_with("sess-1.jsonl"));
        assert_eq!(files[0].size, SESSION.len() as u64);
    }

    #[test]
    fn missing_root_means_no_sessions() {
        assert!(
            list_session_files(Path::new("/definitely/not/here"))
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn reads_files_inside_the_root() {
        let (_d, root) = setup();
        let p = root.join("C--dev-a/sess-1.jsonl");
        let out = read_session(&root, p.to_str().unwrap()).unwrap();
        let v: serde_json::Value = serde_json::from_str(out.trim()).unwrap();
        assert_eq!(
            v,
            serde_json::from_str::<serde_json::Value>(SESSION.trim()).unwrap()
        );
    }

    #[test]
    fn slimming_keeps_chat_text_and_drops_tool_noise() {
        let big = "x".repeat(10_000);
        let input = [
            r#"{"type":"queue-operation","sessionId":"s1","content":"q"}"#.to_string(),
            r#"{"type":"user","sessionId":"s1","timestamp":"t1","cwd":"C:/d","message":{"role":"user","content":"hi"},"permissionMode":"x"}"#.into(),
            format!(r#"{{"type":"user","message":{{"role":"user","content":[{{"type":"tool_result","content":"{big}"}}]}},"toolUseResult":"{big}"}}"#),
            r#"{"type":"assistant","message":{"role":"assistant","model":"m","content":[{"type":"thinking","thinking":"secret"},{"type":"text","text":"hello"}],"usage":{}}}"#.into(),
            r#"{"type":"assistant","isSidechain":true,"message":{"role":"assistant","content":[{"type":"text","text":"sub"}]}}"#.into(),
            r#"{"type":"ai-title","aiTitle":"T","sessionId":"s1"}"#.into(),
            "not json".into(),
        ]
        .join("\n");

        let out = slim_session(&input);
        let lines: Vec<serde_json::Value> = out
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 4, "{out}");
        assert_eq!(lines[0]["sessionId"], "s1");
        assert_eq!(lines[1]["message"]["content"], "hi");
        assert_eq!(lines[1]["cwd"], "C:/d");
        assert!(lines[1].get("permissionMode").is_none());
        assert_eq!(lines[2]["message"]["content"][0]["text"], "hello");
        assert_eq!(lines[2]["message"]["model"], "m");
        assert_eq!(lines[3]["aiTitle"], "T");
        assert!(!out.contains("secret") && !out.contains(&big) && !out.contains("sub"));
    }

    #[test]
    fn refuses_paths_outside_the_root_or_wrong_type() {
        let (d, root) = setup();
        let outside = d.path().join("secret.jsonl");
        let traversal = root.join("C--dev-a/../../secret.jsonl");
        let txt = root.join("C--dev-a/notes.txt");
        for p in [outside, traversal, txt] {
            assert!(
                read_session(&root, p.to_str().unwrap()).is_err(),
                "{}",
                p.display()
            );
        }
    }
}
