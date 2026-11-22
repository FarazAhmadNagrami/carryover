//! "Run" buttons on the setup screen. The UI asks for (app, step); the command
//! comes only from the fixed allow-list below, so nothing the webview sends can
//! choose what runs. Commands open in a new, visible terminal window because
//! sign-in flows are interactive (browser login, prompts) and the user should
//! see exactly what is running.

use std::process::Command;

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

/// Open a terminal window running `cmd`, left open so the user can read the result.
fn open_terminal(cmd: &str) -> AppResult<()> {
    #[cfg(windows)]
    let result = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // `start "<title>" cmd /K <command>` opens a new console that stays open.
        Command::new("cmd")
            .args(["/C", "start", "Carryover setup", "cmd", "/K", cmd])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
    };
    #[cfg(target_os = "macos")]
    let result = Command::new("osascript")
        .args([
            "-e",
            &format!("tell application \"Terminal\" to do script \"{cmd}\""),
            "-e",
            "tell application \"Terminal\" to activate",
        ])
        .spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = Command::new("x-terminal-emulator")
        .args(["-e", "sh", "-c", &format!("{cmd}; exec sh")])
        .spawn();

    result
        .map(|_| ())
        .map_err(|e| AppError::Provider(format!("could not open a terminal: {e}")))
}

/// Run an allow-listed setup step. Returns the command that was started.
pub fn run_step(app_id: &str, step: &str) -> AppResult<&'static str> {
    let cmd = command_for(app_id, step)
        .ok_or_else(|| AppError::Invalid(format!("no setup step '{step}' for '{app_id}'")))?;
    open_terminal(cmd)?;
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
}
