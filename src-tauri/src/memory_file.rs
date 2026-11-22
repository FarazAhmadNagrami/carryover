//! Writes a Carryover-managed section into another app's memory file:
//! Claude Code reads `~/.claude/CLAUDE.md`, Codex reads `~/.codex/AGENTS.md`.
//!
//! Only the text between our markers is ever changed; everything else in the
//! file is preserved byte for byte. A backup of the previous file is written
//! next to it before every change, and the section can be removed again.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::sessions::codex_home;

pub const BEGIN: &str =
    "<!-- carryover:begin (managed by Carryover; edits between these markers are replaced) -->";
pub const END: &str = "<!-- carryover:end -->";
const MAX_SECTION: usize = 50_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Target {
    ClaudeCode,
    Codex,
}

impl Target {
    pub fn path(self, home: &Path) -> PathBuf {
        match self {
            Self::ClaudeCode => std::env::var_os("CLAUDE_CONFIG_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".claude"))
                .join("CLAUDE.md"),
            Self::Codex => codex_home(home).join("AGENTS.md"),
        }
    }
}

fn find_section(text: &str) -> Option<(usize, usize)> {
    let start = text.find(BEGIN)?;
    let end_rel = text[start..].find(END)?;
    Some((start, start + end_rel + END.len()))
}

/// Insert or replace our section; the rest of the file is untouched.
pub fn upsert_section(existing: Option<&str>, section: &str) -> String {
    let block = format!("{BEGIN}\n{}\n{END}", section.trim_end());
    match existing {
        None | Some("") => format!("{block}\n"),
        Some(text) => match find_section(text) {
            Some((s, e)) => format!("{}{}{}", &text[..s], block, &text[e..]),
            None => {
                let sep = if text.ends_with("\n\n") {
                    ""
                } else if text.ends_with('\n') {
                    "\n"
                } else {
                    "\n\n"
                };
                format!("{text}{sep}{block}\n")
            }
        },
    }
}

/// Remove our section (and the blank line we added before it).
pub fn remove_section(text: &str) -> String {
    match find_section(text) {
        None => text.to_string(),
        Some((s, e)) => {
            let before = text[..s].trim_end_matches('\n');
            let after = text[e..].trim_start_matches('\n');
            match (before.is_empty(), after.is_empty()) {
                (true, true) => String::new(),
                (true, false) => after.to_string(),
                (false, true) => format!("{before}\n"),
                (false, false) => format!("{before}\n\n{after}"),
            }
        }
    }
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileStatus {
    pub path: String,
    pub exists: bool,
    /// The text currently inside our markers, if the section exists.
    pub section: Option<String>,
}

pub fn status(target: Target, home: &Path) -> AppResult<FileStatus> {
    let path = target.path(home);
    let text = std::fs::read_to_string(&path).ok();
    let section = text.as_deref().and_then(|t| {
        find_section(t).map(|(s, e)| t[s + BEGIN.len()..e - END.len()].trim().to_string())
    });
    Ok(FileStatus {
        path: path.display().to_string(),
        exists: text.is_some(),
        section,
    })
}

fn backup_and_write(path: &Path, new_text: &str) -> AppResult<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    if path.exists() {
        let backup = path.with_extension("md.carryover-backup");
        std::fs::copy(path, backup)?;
    }
    std::fs::write(path, new_text)?;
    Ok(())
}

pub fn write(target: Target, home: &Path, section: &str) -> AppResult<String> {
    if section.len() > MAX_SECTION {
        return Err(AppError::Invalid("memory section is too large".into()));
    }
    if section.contains("carryover:begin") || section.contains("carryover:end") {
        return Err(AppError::Invalid(
            "memory section must not contain Carryover markers".into(),
        ));
    }
    let path = target.path(home);
    let existing = std::fs::read_to_string(&path).ok();
    backup_and_write(&path, &upsert_section(existing.as_deref(), section))?;
    Ok(path.display().to_string())
}

pub fn remove(target: Target, home: &Path) -> AppResult<()> {
    let path = target.path(home);
    let Ok(existing) = std::fs::read_to_string(&path) else {
        return Ok(());
    };
    if find_section(&existing).is_none() {
        return Ok(());
    }
    backup_and_write(&path, &remove_section(&existing))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appends_a_section_without_touching_existing_text() {
        let original = "# My rules\n\nUse tabs.\n";
        let out = upsert_section(Some(original), "## Memory\n- Prefers Rust");
        assert!(out.starts_with(original));
        assert!(out.ends_with(&format!("{BEGIN}\n## Memory\n- Prefers Rust\n{END}\n")));
        assert_eq!(upsert_section(None, "x"), format!("{BEGIN}\nx\n{END}\n"));
    }

    #[test]
    fn replaces_only_our_section_on_update() {
        let first = upsert_section(Some("top\n"), "old");
        let with_more = format!("{first}\nbottom notes\n");
        let updated = upsert_section(Some(&with_more), "new");
        assert!(updated.starts_with("top\n"));
        assert!(updated.contains(&format!("{BEGIN}\nnew\n{END}")));
        assert!(!updated.contains("old"));
        assert!(updated.ends_with("\nbottom notes\n"));
        assert_eq!(updated.matches(BEGIN).count(), 1);
    }

    #[test]
    fn removing_restores_the_original_shape() {
        let original = "# My rules\n\nUse tabs.\n";
        let with = upsert_section(Some(original), "mem");
        assert_eq!(remove_section(&with), original);
        assert_eq!(remove_section(&upsert_section(None, "mem")), "");
        assert_eq!(remove_section("no section here\n"), "no section here\n");
    }

    #[test]
    fn writes_with_a_backup_reports_status_and_removes() {
        let home = tempfile::tempdir().unwrap();
        let path = Target::Codex.path(home.path());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "keep me\n").unwrap();

        write(Target::Codex, home.path(), "## Memory\n- Prefers Rust").unwrap();
        let st = status(Target::Codex, home.path()).unwrap();
        assert_eq!(st.section.as_deref(), Some("## Memory\n- Prefers Rust"));
        assert_eq!(
            std::fs::read_to_string(path.with_extension("md.carryover-backup")).unwrap(),
            "keep me\n"
        );

        remove(Target::Codex, home.path()).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "keep me\n");
        assert_eq!(status(Target::Codex, home.path()).unwrap().section, None);
    }

    #[test]
    fn creates_the_file_when_missing_and_rejects_marker_injection() {
        let home = tempfile::tempdir().unwrap();
        write(Target::ClaudeCode, home.path(), "hello").unwrap();
        assert!(Target::ClaudeCode.path(home.path()).exists());
        assert!(write(Target::ClaudeCode, home.path(), &format!("x {END} y")).is_err());
        assert!(write(Target::ClaudeCode, home.path(), &"x".repeat(60_000)).is_err());
    }
}
