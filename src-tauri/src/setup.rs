//! Play buttons. The UI names an action (a setup step, adding the MCP server
//! to an app, opening an app for a carried-over chat); the command comes only
//! from the fixed list below, built by the host, so nothing the webview sends
//! can choose what runs. Terminal commands open in a new, visible window
//! because sign-in flows and the apps themselves are interactive, and the user
//! should see exactly what is running. The UI asks for approval first.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// Mirrors `setup.install` / `setup.signIn` in core/apps/catalog.ts.
pub fn command_for(app_id: &str, step: &str) -> Option<&'static str> {
    Some(match (app_id, step) {
        ("claude-code", "install") => "npm install -g @anthropic-ai/claude-code",
        ("claude-code", "signIn") => "claude auth login",
        ("codex", "install") => "npm install -g @openai/codex",
        ("codex", "signIn") => "codex login",
        ("gemini-cli", "install") => "npm install -g @google/gemini-cli",
        ("gemini-cli", "signIn") => "gemini",
        ("ollama", "signIn") => "ollama pull llama3.2",
        _ => return None,
    })
}

/// What a Play button may ask for.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RunAction {
    #[serde(rename_all = "camelCase")]
    Setup { app_id: String, step: String },
    /// Register Carryover's MCP server with Claude Code or Codex.
    #[serde(rename_all = "camelCase")]
    McpAdd { client: String },
    /// Open an app to continue a carried-over chat, in the chat's project folder if it has one.
    #[serde(rename_all = "camelCase")]
    OpenApp {
        app: String,
        conversation_id: Option<i64>,
    },
}

/// Exactly what will run, shown to the user before they approve it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionPlan {
    /// Command typed into a new terminal (absent for web pages).
    pub command: Option<String>,
    /// Folder the terminal starts in.
    pub dir: Option<String>,
    /// Web page opened in the default browser instead of a terminal.
    pub url: Option<String>,
}

/// Characters that would let a path change the meaning of a command line.
const UNSAFE_IN_PATH: [char; 6] = ['"', '%', '^', '!', '\n', '\r'];

/// Build the plan for an action. `mcp_server` is the host's own server binary;
/// `project_of` looks up a chat's working folder in the database.
pub fn plan(
    action: &RunAction,
    mcp_server: Option<&str>,
    project_of: impl Fn(i64) -> Option<String>,
) -> AppResult<ActionPlan> {
    let terminal = |cmd: String, dir: Option<String>| ActionPlan {
        command: Some(cmd),
        dir,
        url: None,
    };
    match action {
        RunAction::Setup { app_id, step } => command_for(app_id, step)
            .map(|c| terminal(c.to_string(), None))
            .ok_or_else(|| AppError::Invalid(format!("no setup step '{step}' for '{app_id}'"))),
        RunAction::McpAdd { client } => {
            let cli = match client.as_str() {
                "claude-code" => "claude",
                "codex" => "codex",
                _ => return Err(AppError::Invalid(format!("can't add MCP to '{client}'"))),
            };
            let server = mcp_server.ok_or_else(|| {
                AppError::Invalid("the carryover-mcp program wasn't found next to the app".into())
            })?;
            if server.contains(UNSAFE_IN_PATH) {
                return Err(AppError::Invalid(
                    "the server path has characters that can't be used safely".into(),
                ));
            }
            Ok(terminal(
                format!("{cli} mcp add carryover -- \"{server}\""),
                None,
            ))
        }
        RunAction::OpenApp {
            app,
            conversation_id,
        } => {
            let dir = conversation_id
                .and_then(&project_of)
                .filter(|p| Path::new(p).is_dir())
                .map(|p| PathBuf::from(p).display().to_string());
            match app.as_str() {
                "claude-code" => Ok(terminal("claude".into(), dir)),
                "codex" => Ok(terminal("codex".into(), dir)),
                "claude" => Ok(web("https://claude.ai/new")),
                "chatgpt" => Ok(web("https://chatgpt.com/")),
                _ => Err(AppError::Invalid(format!("Carryover can't open '{app}'"))),
            }
        }
    }
}

fn web(url: &str) -> ActionPlan {
    ActionPlan {
        command: None,
        dir: None,
        url: Some(url.into()),
    }
}

/// Run a plan built by [`plan`].
pub fn run(plan: &ActionPlan) -> AppResult<()> {
    match (&plan.command, &plan.url) {
        (Some(cmd), _) => open_terminal(cmd, plan.dir.as_deref().map(Path::new)),
        (None, Some(url)) => open_url(url),
        _ => Err(AppError::Invalid("nothing to run".into())),
    }
}

/// Open a terminal window running `cmd`, left open so the user can read the result.
fn open_terminal(cmd: &str, dir: Option<&Path>) -> AppResult<()> {
    #[cfg(windows)]
    let result = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // `start "<title>" cmd /K <command>` opens a new console that stays open and
        // starts in this process's folder. Passed raw so quoted paths reach cmd intact.
        let mut c = Command::new("cmd");
        c.raw_arg(format!("/C start \"Carryover\" cmd /K {cmd}"))
            .creation_flags(CREATE_NO_WINDOW);
        if let Some(d) = dir {
            c.current_dir(d);
        }
        c.spawn()
    };
    #[cfg(target_os = "macos")]
    let result = {
        let line = match dir {
            Some(d) => format!("cd {} && {cmd}", sh_quote(&d.display().to_string())),
            None => cmd.to_string(),
        };
        let escaped = line.replace('\\', "\\\\").replace('"', "\\\"");
        Command::new("osascript")
            .args([
                "-e",
                &format!("tell application \"Terminal\" to do script \"{escaped}\""),
                "-e",
                "tell application \"Terminal\" to activate",
            ])
            .spawn()
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = {
        let mut c = Command::new("x-terminal-emulator");
        c.args(["-e", "sh", "-c", &format!("{cmd}; exec sh")]);
        if let Some(d) = dir {
            c.current_dir(d);
        }
        c.spawn()
    };

    result
        .map(|_| ())
        .map_err(|e| AppError::Provider(format!("could not open a terminal: {e}")))
}

#[cfg(target_os = "macos")]
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Open one of the fixed web pages in the default browser.
fn open_url(url: &str) -> AppResult<()> {
    if !url.starts_with("https://") || url.contains([' ', '"', '&', '^', '%']) {
        return Err(AppError::Invalid("not an allowed address".into()));
    }
    #[cfg(windows)]
    let result = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("cmd")
            .raw_arg(format!("/C start \"\" {url}"))
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
    };
    #[cfg(target_os = "macos")]
    let result = Command::new("open").arg(url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = Command::new("xdg-open").arg(url).spawn();

    result
        .map(|_| ())
        .map_err(|e| AppError::Provider(format!("could not open the browser: {e}")))
}

/// Run an allow-listed setup step. Returns the command that was started.
pub fn run_step(app_id: &str, step: &str) -> AppResult<&'static str> {
    let cmd = command_for(app_id, step)
        .ok_or_else(|| AppError::Invalid(format!("no setup step '{step}' for '{app_id}'")))?;
    open_terminal(cmd, None)?;
    Ok(cmd)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_allow_listed_steps_have_commands() {
        assert_eq!(
            command_for("claude-code", "signIn"),
            Some("claude auth login")
        );
        assert_eq!(
            command_for("codex", "install"),
            Some("npm install -g @openai/codex")
        );
        assert_eq!(command_for("ollama", "install"), None); // installer is a download, not a command
        assert_eq!(command_for("antigravity", "signIn"), None);
        assert_eq!(command_for("claude-code", "rm -rf /"), None);
    }

    #[test]
    fn allow_listed_commands_are_plain() {
        // No shell metacharacters, so they are safe to hand to cmd / Terminal as-is.
        for (app, step) in [
            ("claude-code", "install"),
            ("claude-code", "signIn"),
            ("codex", "install"),
            ("codex", "signIn"),
            ("gemini-cli", "install"),
            ("gemini-cli", "signIn"),
            ("ollama", "signIn"),
        ] {
            let cmd = command_for(app, step).unwrap();
            assert!(
                !cmd.contains(['&', '|', ';', '>', '<', '"', '\'', '`', '$', '%', '^']),
                "{cmd}"
            );
        }
    }

    #[test]
    fn unknown_steps_are_rejected_before_anything_runs() {
        assert!(run_step("claude-code", "uninstall").is_err());
    }

    fn none(_: i64) -> Option<String> {
        None
    }

    #[test]
    fn mcp_add_uses_the_hosts_own_server_path() {
        let a = RunAction::McpAdd {
            client: "codex".into(),
        };
        let p = plan(
            &a,
            Some(r"C:\Program Files\Carryover\carryover-mcp.exe"),
            none,
        )
        .unwrap();
        assert_eq!(
            p.command.as_deref(),
            Some(r#"codex mcp add carryover -- "C:\Program Files\Carryover\carryover-mcp.exe""#)
        );
        assert!(plan(&a, None, none).is_err());
        assert!(plan(&a, Some(r#"C:\x" & calc & ".exe"#), none).is_err());
        assert!(plan(&a, Some(r"C:\%PATH%\m.exe"), none).is_err());
        let other = RunAction::McpAdd {
            client: "calc".into(),
        };
        assert!(plan(&other, Some("m.exe"), none).is_err());
    }

    #[test]
    fn open_app_starts_in_the_chats_folder_only_if_it_exists() {
        let here = std::env::temp_dir().display().to_string();
        let lookup = |id: i64| match id {
            1 => Some(here.clone()),
            2 => Some(r"Z:\definitely\not\here".to_string()),
            _ => None,
        };
        let open = |app: &str, id| RunAction::OpenApp {
            app: app.into(),
            conversation_id: Some(id),
        };
        let p = plan(&open("codex", 1), None, lookup).unwrap();
        assert_eq!(p.command.as_deref(), Some("codex"));
        assert_eq!(p.dir.as_deref(), Some(here.as_str()));
        assert_eq!(
            plan(&open("claude-code", 2), None, lookup).unwrap().dir,
            None
        );
        assert_eq!(
            plan(&open("chatgpt", 1), None, lookup)
                .unwrap()
                .url
                .as_deref(),
            Some("https://chatgpt.com/")
        );
        assert!(plan(&open("antigravity", 1), None, lookup).is_err());
        assert!(plan(&open("rm -rf", 1), None, lookup).is_err());
    }

    #[test]
    fn only_fixed_https_pages_open() {
        assert!(open_url("file:///etc/passwd").is_err());
        assert!(open_url("https://x.com/ & calc").is_err());
    }
}
