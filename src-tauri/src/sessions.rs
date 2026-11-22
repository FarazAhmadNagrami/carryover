//! Reads local agent session files straight from disk. Read-only.
//!
//! * Claude Code: `~/.claude/projects/<project-dir>/<session-id>.jsonl`
//! * Codex CLI:   `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`
//!
//! Before a file crosses IPC it is "slimmed" to the records the TypeScript
//! importer uses. Real sessions are mostly tool output (hundreds of MB); the
//! parsing rules themselves stay in `core/importers/`.

use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::error::{AppError, AppResult};
use crate::stores;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SessionSource {
    ClaudeCode,
    Codex,
    Antigravity,
}

impl SessionSource {
    /// Where this tool keeps its sessions, honoring its config-dir env var.
    pub fn root(self, home: &Path) -> PathBuf {
        match self {
            Self::ClaudeCode => std::env::var_os("CLAUDE_CONFIG_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".claude"))
                .join("projects"),
            Self::Codex => codex_home(home).join("sessions"),
            Self::Antigravity => home.join(".gemini").join("antigravity"),
        }
    }

    /// Depths (relative to the root) at which session files live.
    /// Claude Code sub-agent transcripts sit deeper and are skipped on purpose.
    fn depths(self) -> RangeInclusive<usize> {
        match self {
            Self::ClaudeCode => 2..=2,
            Self::Codex => 1..=4,
            Self::Antigravity => 0..=0, // no plain files; read from its database
        }
    }

    fn slim(self, jsonl: &str) -> String {
        match self {
            Self::ClaudeCode => slim_claude_code(jsonl),
            Self::Codex => slim_codex(jsonl),
            Self::Antigravity => jsonl.to_string(),
        }
    }
}

/// `$CODEX_HOME`, else `~/.codex`.
pub fn codex_home(home: &Path) -> PathBuf {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"))
}

/// Everything importable for a source: plain session files plus, for apps
/// that use SQLite, one virtual entry per conversation (see `stores`).
pub fn list_all(source: SessionSource, home: &Path) -> AppResult<Vec<SessionFile>> {
    let mut files = list_session_files(source, &source.root(home))?;
    match source {
        SessionSource::ClaudeCode => {}
        SessionSource::Codex => {
            let threads = stores::list_codex_threads(&codex_home(home))?;
            // A thread may also exist as an old rollout file; prefer the database copy.
            files.retain(|f| {
                !threads.iter().any(|t| {
                    t.path
                        .strip_prefix(stores::CODEX_PREFIX)
                        .is_some_and(|id| f.path.contains(id))
                })
            });
            files.extend(threads);
        }
        SessionSource::Antigravity => files = stores::list_antigravity(&source.root(home))?,
    }
    files.sort_by_key(|f| std::cmp::Reverse(f.mtime_ms));
    Ok(files)
}

/// Read one entry from `list_all`, slimmed for IPC.
pub fn read_any(source: SessionSource, home: &Path, path: &str) -> AppResult<String> {
    match (source, path) {
        (SessionSource::Codex, p) if p.starts_with(stores::CODEX_PREFIX) => {
            stores::read_codex_thread(&codex_home(home), &p[stores::CODEX_PREFIX.len()..])
        }
        (SessionSource::Antigravity, p) => match p.strip_prefix(stores::ANTIGRAVITY_PREFIX) {
            Some(id) => stores::read_antigravity(&source.root(home), id),
            None => Err(AppError::Invalid("not an Antigravity conversation".into())),
        },
        _ => read_session(source, &source.root(home), path),
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionFile {
    pub path: String,
    pub mtime_ms: i64,
    pub size: u64,
}

pub fn list_session_files(source: SessionSource, root: &Path) -> AppResult<Vec<SessionFile>> {
    let mut out = Vec::new();
    walk(root, 1, &source.depths(), &mut out);
    out.sort_by_key(|f| std::cmp::Reverse(f.mtime_ms));
    Ok(out)
}

fn walk(dir: &Path, depth: usize, depths: &RangeInclusive<usize>, out: &mut Vec<SessionFile>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let Ok(ft) = e.file_type() else { continue };
        let path = e.path();
        if ft.is_dir() {
            if depth < *depths.end() {
                walk(&path, depth + 1, depths, out);
            }
            continue;
        }
        if !ft.is_file()
            || !depths.contains(&depth)
            || path.extension().and_then(|x| x.to_str()) != Some("jsonl")
        {
            continue;
        }
        let Ok(meta) = e.metadata() else { continue };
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

/// Read one session file (slimmed), refusing anything outside the root.
pub fn read_session(source: SessionSource, root: &Path, path: &str) -> AppResult<String> {
    let root = root.canonicalize()?;
    let target = Path::new(path)
        .canonicalize()
        .map_err(|_| AppError::Invalid("session file not found".into()))?;
    if !target.starts_with(&root) || target.extension().and_then(|e| e.to_str()) != Some("jsonl") {
        return Err(AppError::Invalid("not a session file".into()));
    }
    let bytes = std::fs::read(&target)?;
    Ok(source.slim(&String::from_utf8_lossy(&bytes)))
}

fn text_blocks(blocks: &[Value], types: &[&str]) -> Vec<Value> {
    blocks
        .iter()
        .filter(|b| {
            b.get("type")
                .and_then(Value::as_str)
                .is_some_and(|t| types.contains(&t))
        })
        .cloned()
        .collect()
}

fn pick(rec: &Map<String, Value>, keys: &[&str]) -> Map<String, Value> {
    keys.iter()
        .filter_map(|k| rec.get(*k).map(|v| ((*k).to_string(), v.clone())))
        .collect()
}

/// Claude Code: keep titles and user/assistant text blocks (see claudeCode.ts).
pub fn slim_claude_code(jsonl: &str) -> String {
    let mut out = String::new();
    let mut have_id = false;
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
                        let text = text_blocks(blocks, &["text"]);
                        if text.is_empty() {
                            continue;
                        }
                        Value::Array(text)
                    }
                    _ => continue,
                };
                let mut m = pick(msg, &["role", "model"]);
                m.insert("content".into(), content);
                let mut r = pick(&rec, &["type", "sessionId", "timestamp", "cwd", "isMeta"]);
                r.insert("message".into(), Value::Object(m));
                Value::Object(r)
            }
            // keep the session id even if no message carries one
            _ => match rec.get("sessionId") {
                Some(id) if !have_id => json!({ "type": "meta", "sessionId": id }),
                _ => continue,
            },
        };
        have_id |= slim.get("sessionId").is_some();
        out.push_str(&slim.to_string());
        out.push('\n');
    }
    out
}

/// Codex: keep session_meta ids, the model, and user/assistant text (see codex.ts).
pub fn slim_codex(jsonl: &str) -> String {
    let mut out = String::new();
    for line in jsonl.lines() {
        let Ok(Value::Object(rec)) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(p) = rec.get("payload").and_then(Value::as_object) else {
            continue;
        };
        let payload = match rec.get("type").and_then(Value::as_str) {
            Some("session_meta") => pick(p, &["id", "session_id", "timestamp", "cwd"]),
            Some("turn_context") => pick(p, &["model"]),
            Some("response_item") => {
                let role = p.get("role").and_then(Value::as_str);
                if p.get("type").and_then(Value::as_str) != Some("message")
                    || !matches!(role, Some("user" | "assistant"))
                {
                    continue;
                }
                let Some(blocks) = p.get("content").and_then(Value::as_array) else {
                    continue;
                };
                let text = text_blocks(blocks, &["input_text", "output_text"]);
                if text.is_empty() {
                    continue;
                }
                let mut m = pick(p, &["type", "role"]);
                m.insert("content".into(), Value::Array(text));
                m
            }
            _ => continue,
        };
        let mut r = pick(&rec, &["type", "timestamp"]);
        r.insert("payload".into(), Value::Object(payload));
        out.push_str(&Value::Object(r).to_string());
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
    fn lists_top_level_claude_code_sessions_only() {
        let (_d, root) = setup();
        let files = list_session_files(SessionSource::ClaudeCode, &root).unwrap();
        assert_eq!(files.len(), 1);
        assert!(files[0].path.ends_with("sess-1.jsonl"));
        assert_eq!(files[0].size, SESSION.len() as u64);
        assert_eq!(
            list_session_files(SessionSource::ClaudeCode, &root)
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn lists_codex_sessions_in_date_folders() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("sessions");
        fs::create_dir_all(root.join("2026/11/17")).unwrap();
        fs::write(root.join("2026/11/17/rollout-a.jsonl"), "{}").unwrap();
        fs::write(root.join("2026/11/17/notes.md"), "x").unwrap();
        fs::write(root.join("rollout-top.jsonl"), "{}").unwrap();
        assert_eq!(
            list_session_files(SessionSource::Codex, &root)
                .unwrap()
                .len(),
            2
        );
    }

    #[test]
    fn missing_root_means_no_sessions() {
        assert!(
            list_session_files(SessionSource::Codex, Path::new("/definitely/not/here"))
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn reads_files_inside_the_root() {
        let (_d, root) = setup();
        let p = root.join("C--dev-a/sess-1.jsonl");
        let out = read_session(SessionSource::ClaudeCode, &root, p.to_str().unwrap()).unwrap();
        let v: Value = serde_json::from_str(out.trim()).unwrap();
        assert_eq!(v, serde_json::from_str::<Value>(SESSION.trim()).unwrap());
    }

    #[test]
    fn slimming_claude_code_keeps_chat_text_and_drops_tool_noise() {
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

        let out = slim_claude_code(&input);
        let lines: Vec<Value> = out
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
    fn slimming_codex_keeps_meta_model_and_messages() {
        let input = [
            r#"{"timestamp":"t0","type":"session_meta","payload":{"id":"cx","cwd":"C:/api","base_instructions":{"text":"HUGE"}}}"#,
            r#"{"timestamp":"t1","type":"turn_context","payload":{"model":"gpt-x","sandbox_policy":{}}}"#,
            r#"{"timestamp":"t2","type":"response_item","payload":{"type":"message","role":"developer","content":[{"type":"input_text","text":"rules"}]}}"#,
            r#"{"timestamp":"t3","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"hi"}],"internal_chat_message_metadata_passthrough":{}}}"#,
            r#"{"timestamp":"t4","type":"response_item","payload":{"type":"reasoning","encrypted_content":"ENC"}}"#,
            r#"{"timestamp":"t5","type":"response_item","payload":{"type":"custom_tool_call_output","output":"TOOL"}}"#,
            r#"{"timestamp":"t6","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"hello"}]}}"#,
            r#"{"timestamp":"t7","type":"event_msg","payload":{"type":"token_count"}}"#,
        ]
        .join("\n");
        let out = slim_codex(&input);
        let lines: Vec<Value> = out
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 4, "{out}");
        assert_eq!(lines[0]["payload"], json!({"id": "cx", "cwd": "C:/api"}));
        assert_eq!(lines[1]["payload"], json!({"model": "gpt-x"}));
        assert_eq!(lines[2]["payload"]["content"][0]["text"], "hi");
        assert_eq!(lines[3]["payload"]["role"], "assistant");
        for gone in ["HUGE", "rules", "ENC", "TOOL", "internal_chat"] {
            assert!(!out.contains(gone), "{gone}");
        }
    }

    #[test]
    fn refuses_paths_outside_the_root_or_wrong_type() {
        let (d, root) = setup();
        let outside = d.path().join("secret.jsonl");
        let traversal = root.join("C--dev-a/../../secret.jsonl");
        let txt = root.join("C--dev-a/notes.txt");
        for p in [outside, traversal, txt] {
            assert!(
                read_session(SessionSource::ClaudeCode, &root, p.to_str().unwrap()).is_err(),
                "{}",
                p.display()
            );
        }
    }
}
