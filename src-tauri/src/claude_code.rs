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
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("projects");
        fs::create_dir_all(root.join("C--dev-a/sess-1/subagents")).unwrap();
        fs::write(root.join("C--dev-a/sess-1.jsonl"), "{}\n").unwrap();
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
        assert_eq!(files[0].size, 3);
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
        assert_eq!(read_session(&root, p.to_str().unwrap()).unwrap(), "{}\n");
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
