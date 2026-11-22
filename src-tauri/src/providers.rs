//! Which models exist on this machine and how to invoke them.
//!
//! The UI can only refer to a provider by id. The program and arguments are
//! fixed here, so a prompt or a compromised webview can never choose what gets
//! executed. Prompts always go through stdin, never the command line.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::runner::{CommandSpec, run_capture};

pub const OLLAMA_URL: &str = "http://127.0.0.1:11434";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProviderKind {
    ClaudeCli,
    CodexCli,
    GeminiCli,
    Ollama,
    OpenaiCompat,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum ProviderStatus {
    Ready,
    Missing,
    SignedOut { hint: String },
    Error { message: String },
}

/// Mirrors `DetectedProvider` in core/types.ts.
#[derive(Debug, Clone, Serialize)]
pub struct DetectedProvider {
    pub id: String,
    pub kind: ProviderKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub status: ProviderStatus,
}

/// A parsed provider id: "claude-cli", "codex-cli", "gemini-cli",
/// "ollama:<model>" or "endpoint:<slug>".
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProviderRef {
    Claude,
    Codex,
    Gemini,
    Ollama { model: String },
    Endpoint { id: String },
}

impl ProviderRef {
    pub fn parse(id: &str) -> AppResult<Self> {
        match id {
            "claude-cli" => Ok(Self::Claude),
            "codex-cli" => Ok(Self::Codex),
            "gemini-cli" => Ok(Self::Gemini),
            _ => {
                if let Some(model) = id
                    .strip_prefix("ollama:")
                    .filter(|m| is_valid_model_name(m))
                {
                    return Ok(Self::Ollama {
                        model: model.into(),
                    });
                }
                let slug_ok = |s: &str| {
                    !s.is_empty()
                        && s.len() <= 50
                        && s.chars()
                            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
                };
                match id.strip_prefix("endpoint:") {
                    Some(slug) if slug_ok(slug) => Ok(Self::Endpoint { id: id.into() }),
                    _ => Err(AppError::Invalid(format!("unknown provider '{id}'"))),
                }
            }
        }
    }
}

/// Same rule as `isValidModelName` in core/providers/registry.ts.
pub fn is_valid_model_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphanumeric())
        && name.len() <= 80
        && chars.all(|c| c.is_ascii_alphanumeric() || "._:-/".contains(c))
}

/// Builds the fixed command line for a CLI provider.
pub type SpecBuilder = fn(PathBuf, Option<&str>, &Path) -> CommandSpec;

/// Claude Code in print mode with every tool disabled, no MCP servers, and no
/// session file written (so our own calls never show up in the import list).
pub fn claude_spec(program: PathBuf, model: Option<&str>, cwd: &Path) -> CommandSpec {
    let mut args: Vec<String> = [
        "-p",
        "--tools",
        "",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--output-format",
        "text",
    ]
    .map(String::from)
    .to_vec();
    if let Some(m) = model {
        args.extend(["--model".into(), m.into()]);
    }
    CommandSpec::new(program, args, cwd)
}

/// Codex in non-interactive mode with a read-only sandbox, ignoring the user's
/// config.toml (MCP servers, hooks, unsupported default models), no session
/// file, prompt read from stdin ("-").
pub fn codex_spec(program: PathBuf, model: Option<&str>, cwd: &Path) -> CommandSpec {
    let mut args: Vec<String> = [
        "exec",
        "--ignore-user-config",
        "--sandbox",
        "read-only",
        "--skip-git-repo-check",
        "--ephemeral",
        "--color",
        "never",
    ]
    .map(String::from)
    .to_vec();
    if let Some(m) = model {
        args.extend(["-m".into(), m.into()]);
    }
    args.extend(["-C".into(), cwd.display().to_string(), "-".into()]);
    CommandSpec::new(program, args, cwd)
}

/// Gemini CLI in non-interactive mode: the prompt arrives on stdin, so it
/// answers once and exits. Non-interactive runs never auto-approve tools that
/// write files or run commands, and the working folder is empty.
pub fn gemini_spec(program: PathBuf, model: Option<&str>, cwd: &Path) -> CommandSpec {
    let mut args: Vec<String> = Vec::new();
    if let Some(m) = model {
        args.extend(["-m".into(), m.into()]);
    }
    CommandSpec::new(program, args, cwd)
}

pub fn find_program(name: &str) -> Option<PathBuf> {
    which::which(name).ok()
}

const PROBE_TIMEOUT: Duration = Duration::from_secs(20);

fn first_line(s: &str) -> Option<String> {
    s.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(String::from)
}

/// `claude auth status` prints JSON like {"loggedIn": false, ...}.
pub fn parse_claude_auth(stdout: &str) -> Option<bool> {
    let v: serde_json::Value = serde_json::from_str(stdout.trim()).ok()?;
    v.get("loggedIn")?.as_bool()
}

pub async fn detect_claude(cwd: &Path) -> DetectedProvider {
    let mut d = DetectedProvider {
        id: "claude-cli".into(),
        kind: ProviderKind::ClaudeCli,
        model: None,
        name: None,
        version: None,
        status: ProviderStatus::Missing,
    };
    let Some(program) = find_program("claude") else {
        return d;
    };
    let version = run_capture(
        &CommandSpec::new(program.clone(), vec!["--version".into()], cwd),
        PROBE_TIMEOUT,
    )
    .await;
    d.version = version.ok().and_then(|o| first_line(&o.stdout));
    let auth = run_capture(
        &CommandSpec::new(program, vec!["auth".into(), "status".into()], cwd),
        PROBE_TIMEOUT,
    )
    .await;
    d.status = match auth.map(|o| parse_claude_auth(&o.stdout)) {
        Ok(Some(true)) => ProviderStatus::Ready,
        Ok(Some(false)) => ProviderStatus::SignedOut {
            hint: "Installed but not signed in. Run `claude auth login` in a terminal.".into(),
        },
        // Older CLIs without `auth status`: assume usable, errors surface on run.
        Ok(None) => ProviderStatus::Ready,
        Err(e) => ProviderStatus::Error {
            message: e.to_string(),
        },
    };
    d
}

pub async fn detect_codex(cwd: &Path) -> DetectedProvider {
    let mut d = DetectedProvider {
        id: "codex-cli".into(),
        kind: ProviderKind::CodexCli,
        model: None,
        name: None,
        version: None,
        status: ProviderStatus::Missing,
    };
    let Some(program) = find_program("codex") else {
        return d;
    };
    let version = run_capture(
        &CommandSpec::new(program.clone(), vec!["--version".into()], cwd),
        PROBE_TIMEOUT,
    )
    .await;
    d.version = version.ok().and_then(|o| first_line(&o.stdout));
    let login = run_capture(
        &CommandSpec::new(program, vec!["login".into(), "status".into()], cwd),
        PROBE_TIMEOUT,
    )
    .await;
    d.status = match login {
        Ok(o) if o.success => ProviderStatus::Ready,
        Ok(_) => ProviderStatus::SignedOut {
            hint: "Installed but not signed in. Run `codex login` in a terminal.".into(),
        },
        Err(e) => ProviderStatus::Error {
            message: e.to_string(),
        },
    };
    d
}

/// Gemini has no auth-status command, so an installed CLI counts as ready;
/// a missing sign-in surfaces as a clear error on the first run.
pub async fn detect_gemini(cwd: &Path) -> DetectedProvider {
    let mut d = DetectedProvider {
        id: "gemini-cli".into(),
        kind: ProviderKind::GeminiCli,
        model: None,
        name: None,
        version: None,
        status: ProviderStatus::Missing,
    };
    let Some(program) = find_program("gemini") else {
        return d;
    };
    let version = run_capture(
        &CommandSpec::new(program, vec!["--version".into()], cwd),
        PROBE_TIMEOUT,
    )
    .await;
    d.status = match version {
        Ok(o) => {
            d.version = first_line(&o.stdout);
            ProviderStatus::Ready
        }
        Err(e) => ProviderStatus::Error {
            message: e.to_string(),
        },
    };
    d
}

#[derive(Deserialize)]
struct OllamaTags {
    models: Vec<OllamaModel>,
}
#[derive(Deserialize)]
struct OllamaModel {
    name: String,
}

/// One entry per installed Ollama model. A missing server means "missing";
/// a running server with no models gets a hint to pull one.
pub async fn detect_ollama(http: &reqwest::Client) -> Vec<DetectedProvider> {
    let placeholder = |status| DetectedProvider {
        id: "ollama".into(),
        kind: ProviderKind::Ollama,
        model: None,
        name: None,
        version: None,
        status,
    };
    let resp = http
        .get(format!("{OLLAMA_URL}/api/tags"))
        .timeout(Duration::from_secs(3))
        .send()
        .await;
    let tags = match resp {
        Ok(r) => r.json::<OllamaTags>().await,
        Err(_) => return vec![placeholder(ProviderStatus::Missing)],
    };
    match tags {
        Ok(t) if !t.models.is_empty() => t
            .models
            .into_iter()
            .filter(|m| is_valid_model_name(&m.name))
            .map(|m| DetectedProvider {
                id: format!("ollama:{}", m.name),
                kind: ProviderKind::Ollama,
                model: Some(m.name),
                name: None,
                version: None,
                status: ProviderStatus::Ready,
            })
            .collect(),
        Ok(_) => vec![placeholder(ProviderStatus::SignedOut {
            hint: "Ollama is running but has no models. Run `ollama pull llama3.2`.".into(),
        })],
        Err(e) => vec![placeholder(ProviderStatus::Error {
            message: e.to_string(),
        })],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_provider_ids() {
        assert_eq!(
            ProviderRef::parse("claude-cli").unwrap(),
            ProviderRef::Claude
        );
        assert_eq!(ProviderRef::parse("codex-cli").unwrap(), ProviderRef::Codex);
        assert_eq!(
            ProviderRef::parse("ollama:llama3.2:8b").unwrap(),
            ProviderRef::Ollama {
                model: "llama3.2:8b".into()
            }
        );
        assert_eq!(
            ProviderRef::parse("gemini-cli").unwrap(),
            ProviderRef::Gemini
        );
        assert_eq!(
            ProviderRef::parse("endpoint:lm-studio").unwrap(),
            ProviderRef::Endpoint {
                id: "endpoint:lm-studio".into()
            }
        );
        assert!(ProviderRef::parse("endpoint:").is_err());
        assert!(ProviderRef::parse("endpoint:../x").is_err());
        assert!(ProviderRef::parse("bash").is_err());
        assert!(ProviderRef::parse("ollama:").is_err());
        assert!(ProviderRef::parse("ollama:x&calc").is_err());
    }

    #[test]
    fn model_names_match_the_typescript_rule() {
        for ok in ["sonnet", "gpt-5.5", "llama3.2:8b", "hf.co/org/model"] {
            assert!(is_valid_model_name(ok), "{ok}");
        }
        for bad in [
            "",
            "a b",
            "x&calc",
            "-rf",
            "x;y",
            "$(whoami)",
            &"a".repeat(81),
        ] {
            assert!(!is_valid_model_name(bad), "{bad}");
        }
    }

    #[test]
    fn claude_runs_without_tools_or_session_files() {
        let spec = claude_spec("claude".into(), Some("sonnet"), Path::new("/tmp/x"));
        let a = spec.args.join(" ");
        assert!(spec.args.windows(2).any(|w| w == ["--tools", ""]));
        assert!(a.contains("--no-session-persistence"));
        assert!(a.contains("--strict-mcp-config"));
        assert!(a.ends_with("--model sonnet"));
        assert!(!a.contains("dangerously"));
    }

    #[test]
    fn codex_runs_read_only_and_reads_prompt_from_stdin() {
        let spec = codex_spec("codex".into(), None, Path::new("/tmp/x"));
        assert!(
            spec.args
                .windows(2)
                .any(|w| w == ["--sandbox", "read-only"])
        );
        assert!(spec.args.contains(&"--ephemeral".to_string()));
        assert!(spec.args.contains(&"--ignore-user-config".to_string()));
        assert_eq!(spec.args.last().unwrap(), "-");
        assert!(!spec.args.join(" ").contains("dangerously"));
    }

    #[test]
    fn gemini_takes_the_prompt_on_stdin_and_never_auto_approves() {
        let spec = gemini_spec("gemini".into(), None, Path::new("/tmp/x"));
        assert!(spec.args.is_empty());
        let spec = gemini_spec(
            "gemini".into(),
            Some("gemini-2.5-flash"),
            Path::new("/tmp/x"),
        );
        assert_eq!(spec.args, ["-m", "gemini-2.5-flash"]);
        assert!(
            !spec
                .args
                .iter()
                .any(|a| a.contains("yolo") || a.contains("approval"))
        );
    }

    #[test]
    fn parses_claude_auth_status() {
        assert_eq!(parse_claude_auth(r#"{"loggedIn": true}"#), Some(true));
        assert_eq!(
            parse_claude_auth("{\n  \"loggedIn\": false\n}\n"),
            Some(false)
        );
        assert_eq!(parse_claude_auth("Unknown command auth"), None);
    }

    #[test]
    fn status_serializes_like_the_typescript_union() {
        let s = serde_json::to_string(&ProviderStatus::SignedOut { hint: "h".into() }).unwrap();
        assert_eq!(s, r#"{"state":"signed-out","hint":"h"}"#);
        assert_eq!(
            serde_json::to_string(&ProviderStatus::Ready).unwrap(),
            r#"{"state":"ready"}"#
        );
    }
}
