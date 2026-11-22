//! Detects which AI apps are installed, so the setup screen can show what is
//! usable, what needs sign-in, and what Carryover saw but can't use yet.
//! Detection only checks for files and PATH entries; nothing is launched.

use std::path::PathBuf;

use serde::Serialize;

use crate::sessions::{SessionSource, list_all};

/// Mirrors `DetectedApp` in core/apps/catalog.ts.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DetectedApp {
    pub id: &'static str,
    pub installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sessions: Option<usize>,
}

/// Well-known folders, injectable for tests.
pub struct Dirs {
    pub home: PathBuf,
    /// %LOCALAPPDATA% on Windows
    pub local: Option<PathBuf>,
    /// %APPDATA% on Windows
    pub roaming: Option<PathBuf>,
}

impl Dirs {
    pub fn from_env(home: PathBuf) -> Self {
        Self {
            home,
            local: std::env::var_os("LOCALAPPDATA").map(PathBuf::from),
            roaming: std::env::var_os("APPDATA").map(PathBuf::from),
        }
    }
}

enum Probe {
    /// A file or folder exists.
    Path(PathBuf),
    /// A folder contains an entry whose name starts with this prefix
    /// (Microsoft Store packages: `OpenAI.Codex_2p2nqsd0c76g0`).
    Prefix(PathBuf, &'static str),
    /// A program is on PATH.
    Program(&'static str),
}

impl Probe {
    fn hit(&self) -> bool {
        match self {
            Probe::Path(p) => p.exists(),
            Probe::Prefix(dir, prefix) => std::fs::read_dir(dir)
                .map(|it| {
                    it.flatten()
                        .any(|e| e.file_name().to_string_lossy().starts_with(prefix))
                })
                .unwrap_or(false),
            Probe::Program(name) => which::which(name).is_ok(),
        }
    }
}

fn probes(id: &str, d: &Dirs) -> Vec<Probe> {
    let mut v = Vec::new();
    let local = |p: &str| d.local.as_ref().map(|l| Probe::Path(l.join(p)));
    let packages = |prefix: &'static str| {
        d.local
            .as_ref()
            .map(|l| Probe::Prefix(l.join("Packages"), prefix))
    };
    let start_menu = |p: &str| {
        d.roaming
            .as_ref()
            .map(|r| Probe::Path(r.join("Microsoft/Windows/Start Menu/Programs").join(p)))
    };
    let mac = |app: &str| Probe::Path(PathBuf::from("/Applications").join(app));
    match id {
        "claude-code" => v.extend([
            Some(Probe::Program("claude")),
            Some(Probe::Path(d.home.join(".claude"))),
        ]),
        "codex" => v.extend([
            Some(Probe::Program("codex")),
            Some(Probe::Path(d.home.join(".codex"))),
            packages("OpenAI.Codex_"),
        ]),
        // Not ~/.gemini: Antigravity creates that folder too.
        "gemini-cli" => v.push(Some(Probe::Program("gemini"))),
        "claude-app" => v.extend([
            local("AnthropicClaude"),
            packages("Claude_"),
            start_menu("Claude.lnk"),
            Some(mac("Claude.app")),
        ]),
        "chatgpt-app" => v.extend([
            packages("OpenAI.ChatGPT-Desktop_"),
            local("Programs/ChatGPT"),
            start_menu("ChatGPT.lnk"),
            Some(mac("ChatGPT.app")),
        ]),
        "ollama" => v.extend([
            Some(Probe::Program("ollama")),
            local("Programs/Ollama"),
            Some(mac("Ollama.app")),
        ]),
        "antigravity" => v.extend([
            local("Programs/Antigravity"),
            Some(Probe::Path(d.home.join(".gemini/antigravity"))),
            Some(mac("Antigravity.app")),
        ]),
        "kimi-code" => v.extend([local("Programs/Kimi Code"), Some(mac("Kimi Code.app"))]),
        "cursor" => v.extend([
            Some(Probe::Program("cursor")),
            local("Programs/cursor"),
            Some(mac("Cursor.app")),
        ]),
        _ => {}
    }
    v.into_iter().flatten().collect()
}

pub const APP_IDS: [&str; 9] = [
    "claude-code",
    "codex",
    "gemini-cli",
    "claude-app",
    "chatgpt-app",
    "ollama",
    "antigravity",
    "kimi-code",
    "cursor",
];

pub fn detect_apps(d: &Dirs) -> Vec<DetectedApp> {
    APP_IDS
        .iter()
        .map(|&id| {
            let count = |src| list_all(src, &d.home).map(|f| f.len()).unwrap_or(0);
            let sessions = match id {
                "claude-code" => Some(count(SessionSource::ClaudeCode)),
                "codex" => Some(count(SessionSource::Codex)),
                "antigravity" => Some(count(SessionSource::Antigravity)),
                _ => None,
            };
            DetectedApp {
                id,
                installed: probes(id, d).iter().any(Probe::hit),
                sessions,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn detects_apps_from_their_install_folders() {
        let t = tempfile::tempdir().unwrap();
        let home = t.path().join("home");
        let local = t.path().join("local");
        let roaming = t.path().join("roaming");
        fs::create_dir_all(home.join(".codex/sessions/2026/11/17")).unwrap();
        fs::write(
            home.join(".codex/sessions/2026/11/17/rollout-1.jsonl"),
            "{}",
        )
        .unwrap();
        fs::create_dir_all(local.join("Programs/Antigravity")).unwrap();
        fs::create_dir_all(local.join("Packages/OpenAI.ChatGPT-Desktop_abc123")).unwrap();
        fs::create_dir_all(roaming.join("Microsoft/Windows/Start Menu/Programs")).unwrap();
        fs::write(
            roaming.join("Microsoft/Windows/Start Menu/Programs/Claude.lnk"),
            "",
        )
        .unwrap();

        let found = detect_apps(&Dirs {
            home,
            local: Some(local),
            roaming: Some(roaming),
        });
        let get = |id: &str| found.iter().find(|a| a.id == id).unwrap().clone();

        assert_eq!(
            get("codex"),
            DetectedApp {
                id: "codex",
                installed: true,
                sessions: Some(1)
            }
        );
        assert!(get("antigravity").installed);
        assert!(get("chatgpt-app").installed);
        assert!(get("claude-app").installed);
        assert!(!get("kimi-code").installed);
        assert_eq!(get("claude-code").sessions, Some(0));
        assert_eq!(found.len(), APP_IDS.len());
    }

    #[test]
    fn serializes_like_the_typescript_type() {
        let a = DetectedApp {
            id: "antigravity",
            installed: true,
            sessions: None,
        };
        assert_eq!(
            serde_json::to_string(&a).unwrap(),
            r#"{"id":"antigravity","installed":true}"#
        );
    }
}
