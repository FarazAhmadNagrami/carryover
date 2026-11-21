//! Spawns CLI processes. No shell is involved: the program path and argument
//! list are passed straight to the OS (Rust escapes arguments for `.cmd` shims
//! on Windows), and the prompt is written to stdin.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::oneshot;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone)]
pub struct CommandSpec {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
}

impl CommandSpec {
    pub fn new(program: impl Into<PathBuf>, args: Vec<String>, cwd: &Path) -> Self {
        Self {
            program: program.into(),
            args,
            cwd: cwd.to_path_buf(),
        }
    }

    fn command(&self) -> Command {
        let mut cmd = Command::new(&self.program);
        cmd.args(&self.args)
            .current_dir(&self.cwd)
            .env("NO_COLOR", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd
    }
}

#[derive(Debug)]
pub struct Output {
    pub stdout: String,
    pub success: bool,
}

/// Run a short command (version / auth probes) and capture its output.
pub async fn run_capture(spec: &CommandSpec, timeout: Duration) -> AppResult<Output> {
    let mut cmd = spec.command();
    cmd.stdin(Stdio::null());
    let out = tokio::time::timeout(timeout, cmd.output())
        .await
        .map_err(|_| AppError::Provider(format!("{} timed out", spec.program.display())))??;
    Ok(Output {
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        success: out.status.success(),
    })
}

/// Decodes a byte stream as UTF-8 without breaking multi-byte characters
/// that are split across read boundaries.
#[derive(Default)]
pub struct Utf8Stream {
    pending: Vec<u8>,
}

impl Utf8Stream {
    pub fn push(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let valid = match std::str::from_utf8(&self.pending) {
            Ok(_) => self.pending.len(),
            Err(e) if e.error_len().is_none() => e.valid_up_to(), // incomplete tail: keep it
            Err(_) => {
                // genuinely invalid bytes: decode lossily rather than stall
                let s = String::from_utf8_lossy(&self.pending).into_owned();
                self.pending.clear();
                return s;
            }
        };
        let rest = self.pending.split_off(valid);
        String::from_utf8(std::mem::replace(&mut self.pending, rest)).unwrap_or_default()
    }

    pub fn finish(&mut self) -> String {
        let s = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        s
    }
}

/// Turn a CLI's stderr into a short message a person can act on.
/// Prefers JSON `"message"` fields (Codex) and lines mentioning errors.
pub fn summarize_stderr(stderr: &str) -> String {
    let lines: Vec<&str> = stderr
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let picked = lines
        .iter()
        .rev()
        .find(|l| l.to_ascii_lowercase().contains("error"))
        .or(lines.last())
        .copied()
        .unwrap_or("");
    if let Some(start) = picked.find('{')
        && let Ok(v) = serde_json::from_str::<serde_json::Value>(&picked[start..])
        && let Some(m) = v
            .pointer("/error/message")
            .or(v.get("message"))
            .and_then(|m| m.as_str())
    {
        return m.to_string();
    }
    let mut s = picked.trim_start_matches("ERROR:").trim().to_string();
    if s.len() > 500 {
        s.truncate(s.char_indices().nth(500).map_or(s.len(), |(i, _)| i));
        s.push('…');
    }
    s
}

/// Run a prompt through a CLI, calling `on_chunk` as stdout arrives.
/// Resolves with the full stdout. Fails on non-zero exit, timeout or cancel.
pub async fn run_streaming(
    spec: &CommandSpec,
    stdin_text: &str,
    timeout: Duration,
    cancel: oneshot::Receiver<()>,
    mut on_chunk: impl FnMut(&str),
) -> AppResult<String> {
    let mut cmd = spec.command();
    cmd.stdin(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| {
        AppError::Provider(format!("could not start {}: {e}", spec.program.display()))
    })?;

    let mut stdin = child.stdin.take().expect("stdin is piped");
    let mut stdout = child.stdout.take().expect("stdout is piped");
    let mut stderr = child.stderr.take().expect("stderr is piped");

    let input = stdin_text.to_owned();
    let writer = tokio::spawn(async move {
        // Ignore broken pipes: some programs exit before reading all input.
        let _ = stdin.write_all(input.as_bytes()).await;
        let _ = stdin.shutdown().await;
    });
    let err_reader = tokio::spawn(async move {
        let mut buf = Vec::new();
        let _ = stderr.read_to_end(&mut buf).await;
        String::from_utf8_lossy(&buf).into_owned()
    });

    let work = async {
        let mut full = String::new();
        let mut decoder = Utf8Stream::default();
        let mut buf = [0u8; 4096];
        loop {
            let n = stdout.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            let text = decoder.push(&buf[..n]);
            if !text.is_empty() {
                on_chunk(&text);
                full.push_str(&text);
            }
        }
        let tail = decoder.finish();
        if !tail.is_empty() {
            on_chunk(&tail);
            full.push_str(&tail);
        }
        let status = child.wait().await?;
        Ok::<_, AppError>((full, status))
    };

    let result = tokio::select! {
        r = work => r,
        _ = tokio::time::sleep(timeout) => Err(AppError::Provider(format!("timed out after {}s", timeout.as_secs()))),
        _ = cancel => Err(AppError::Provider("cancelled".into())),
    };
    let (full, status) = match result {
        Ok(v) => v,
        Err(e) => {
            // Timeout/cancel/read error: stop the process and don't wait on
            // pipes it may never drain.
            let _ = child.start_kill();
            writer.abort();
            err_reader.abort();
            return Err(e);
        }
    };
    let _ = writer.await;
    let stderr_text = err_reader.await.unwrap_or_default();
    if !status.success() {
        let summary = summarize_stderr(&stderr_text);
        return Err(AppError::Provider(if summary.is_empty() {
            format!("exited with {status}")
        } else {
            summary
        }));
    }
    Ok(full)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A command that echoes stdin to stdout on every platform.
    fn cat_spec() -> CommandSpec {
        let cwd = std::env::temp_dir();
        if cfg!(windows) {
            CommandSpec::new(
                "powershell",
                vec!["-NoProfile".into(), "-Command".into(), "$input".into()],
                &cwd,
            )
        } else {
            CommandSpec::new("cat", vec![], &cwd)
        }
    }

    fn sleep_spec() -> CommandSpec {
        let cwd = std::env::temp_dir();
        if cfg!(windows) {
            CommandSpec::new(
                "powershell",
                vec![
                    "-NoProfile".into(),
                    "-Command".into(),
                    "Start-Sleep 30".into(),
                ],
                &cwd,
            )
        } else {
            CommandSpec::new("sleep", vec!["30".into()], &cwd)
        }
    }

    fn failing_spec() -> CommandSpec {
        let cwd = std::env::temp_dir();
        let script = "[Console]::Error.WriteLine('progress'); [Console]::Error.WriteLine('ERROR: {\"error\":{\"message\":\"model not supported\"}}'); exit 3";
        if cfg!(windows) {
            CommandSpec::new(
                "powershell",
                vec!["-NoProfile".into(), "-Command".into(), script.into()],
                &cwd,
            )
        } else {
            CommandSpec::new(
                "sh",
                vec!["-c".into(), "echo progress >&2; echo 'ERROR: {\"error\":{\"message\":\"model not supported\"}}' >&2; exit 3".into()],
                &cwd,
            )
        }
    }

    #[tokio::test]
    async fn streams_stdin_back_through_stdout() {
        let (_tx, rx) = oneshot::channel();
        let mut chunks = Vec::new();
        let out = run_streaming(
            &cat_spec(),
            "héllo wörld",
            Duration::from_secs(30),
            rx,
            |c| chunks.push(c.to_string()),
        )
        .await
        .unwrap();
        assert_eq!(out.trim(), "héllo wörld");
        assert_eq!(chunks.concat(), out);
    }

    #[tokio::test]
    async fn times_out_and_kills_the_process() {
        let (_tx, rx) = oneshot::channel();
        let started = std::time::Instant::now();
        let err = run_streaming(&sleep_spec(), "", Duration::from_millis(1500), rx, |_| {})
            .await
            .unwrap_err();
        assert!(err.to_string().contains("timed out"));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[tokio::test]
    async fn can_be_cancelled() {
        let (tx, rx) = oneshot::channel();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let _ = tx.send(());
        });
        let err = run_streaming(&sleep_spec(), "", Duration::from_secs(30), rx, |_| {})
            .await
            .unwrap_err();
        assert_eq!(err.to_string(), "cancelled");
    }

    #[tokio::test]
    async fn reports_the_cli_error_message_on_failure() {
        let (_tx, rx) = oneshot::channel();
        let err = run_streaming(&failing_spec(), "", Duration::from_secs(30), rx, |_| {})
            .await
            .unwrap_err();
        assert_eq!(err.to_string(), "model not supported");
    }

    #[tokio::test]
    async fn reports_a_missing_program() {
        let (_tx, rx) = oneshot::channel();
        let spec = CommandSpec::new(
            "definitely-not-installed-xyz",
            vec![],
            &std::env::temp_dir(),
        );
        let err = run_streaming(&spec, "", Duration::from_secs(5), rx, |_| {})
            .await
            .unwrap_err();
        assert!(err.to_string().starts_with("could not start"));
    }

    #[test]
    fn utf8_stream_keeps_split_characters_together() {
        let bytes = "aé😀b".as_bytes();
        let mut d = Utf8Stream::default();
        let mut out = String::new();
        for b in bytes {
            out.push_str(&d.push(std::slice::from_ref(b)));
        }
        out.push_str(&d.finish());
        assert_eq!(out, "aé😀b");
    }

    #[test]
    fn summarizes_stderr() {
        assert_eq!(
            summarize_stderr("starting\nERROR: something broke\n"),
            "something broke"
        );
        assert_eq!(summarize_stderr("just a last line\n"), "just a last line");
        assert_eq!(summarize_stderr(""), "");
        assert_eq!(
            summarize_stderr(r#"ERROR: {"type":"error","error":{"message":"bad model"}}"#),
            "bad model"
        );
    }
}
