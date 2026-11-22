//! Opt-in auto-sync: watch the folders where local apps keep chats and tell the
//! UI when one has changed, so it can run the normal incremental import.
//!
//! Cheap by design:
//! * OS file notifications (no polling, no reading while idle)
//! * only chat stores are watched; Codex's busy log database is ignored
//! * per-source debounce: one event after the app has been quiet for a while,
//!   so a chat that is still streaming doesn't trigger a sync per token

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use crate::sessions::{SessionSource, codex_home};

pub const QUIET_PERIOD: Duration = Duration::from_secs(20);

/// Which source a changed path belongs to, if any.
pub fn classify(path: &Path, home: &Path) -> Option<SessionSource> {
    let claude = SessionSource::ClaudeCode.root(home);
    let codex = codex_home(home);
    let agy = SessionSource::Antigravity.root(home);
    let name = path.file_name()?.to_string_lossy();
    if path.starts_with(&claude) {
        return name
            .ends_with(".jsonl")
            .then_some(SessionSource::ClaudeCode);
    }
    if path.starts_with(codex.join("sessions")) {
        return name.ends_with(".jsonl").then_some(SessionSource::Codex);
    }
    if path.parent() == Some(codex.as_path()) {
        // state_N.sqlite(-wal) and thread_history_N.sqlite(-wal); not logs_*.sqlite
        return (name.starts_with("state_") || name.starts_with("thread_history_"))
            .then_some(SessionSource::Codex);
    }
    if path.parent() == Some(agy.as_path()) {
        return name
            .starts_with("conversation_summaries.db")
            .then_some(SessionSource::Antigravity);
    }
    None
}

/// Collapses bursts of changes into one notification per source.
#[derive(Default)]
pub struct Debouncer {
    pending: HashMap<SessionSource, Instant>,
}

impl Debouncer {
    pub fn touch(&mut self, source: SessionSource, now: Instant) {
        self.pending.insert(source, now);
    }

    /// Sources that have been quiet for `quiet`; they are removed from pending.
    pub fn due(&mut self, now: Instant, quiet: Duration) -> Vec<SessionSource> {
        let ready: Vec<_> = self
            .pending
            .iter()
            .filter(|(_, t)| now.duration_since(**t) >= quiet)
            .map(|(s, _)| *s)
            .collect();
        for s in &ready {
            self.pending.remove(s);
        }
        ready
    }
}

/// A running watcher. Dropping it stops watching and ends the thread.
pub struct AutoSync {
    _watcher: RecommendedWatcher,
}

/// Start watching. `emit` is called (from a background thread) with each
/// source that changed and then went quiet.
pub fn start(
    home: PathBuf,
    emit: impl Fn(SessionSource) + Send + 'static,
) -> notify::Result<AutoSync> {
    start_with(home, QUIET_PERIOD, emit)
}

fn start_with(
    home: PathBuf,
    quiet: Duration,
    emit: impl Fn(SessionSource) + Send + 'static,
) -> notify::Result<AutoSync> {
    let (tx, rx) = mpsc::channel::<notify::Result<notify::Event>>();
    let mut watcher = notify::recommended_watcher(tx)?;

    let targets = [
        (
            SessionSource::ClaudeCode.root(&home),
            RecursiveMode::Recursive,
        ),
        (codex_home(&home).join("sessions"), RecursiveMode::Recursive),
        (codex_home(&home), RecursiveMode::NonRecursive),
        (
            SessionSource::Antigravity.root(&home),
            RecursiveMode::NonRecursive,
        ),
    ];
    for (path, mode) in targets {
        if path.exists() {
            // A folder we can't watch just means no auto-sync for that app.
            let _ = watcher.watch(&path, mode);
        }
    }

    std::thread::spawn(move || {
        let mut debounce = Debouncer::default();
        loop {
            match rx.recv_timeout(quiet.min(Duration::from_secs(2))) {
                Ok(Ok(event)) => {
                    if matches!(event.kind, EventKind::Create(_) | EventKind::Modify(_)) {
                        for p in &event.paths {
                            if let Some(src) = classify(p, &home) {
                                debounce.touch(src, Instant::now());
                            }
                        }
                    }
                }
                Ok(Err(_)) | Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break, // watcher dropped
            }
            for src in debounce.due(Instant::now(), quiet) {
                emit(src);
            }
        }
    });
    Ok(AutoSync { _watcher: watcher })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_only_chat_stores() {
        let home = PathBuf::from("/h");
        let c = |p: &str| classify(Path::new(p), &home);
        assert_eq!(
            c("/h/.claude/projects/C--dev/abc.jsonl"),
            Some(SessionSource::ClaudeCode)
        );
        assert_eq!(c("/h/.claude/projects/C--dev/notes.md"), None);
        assert_eq!(c("/h/.claude/settings.json"), None);
        assert_eq!(
            c("/h/.codex/sessions/2026/11/17/rollout-x.jsonl"),
            Some(SessionSource::Codex)
        );
        assert_eq!(
            c("/h/.codex/state_5.sqlite-wal"),
            Some(SessionSource::Codex)
        );
        assert_eq!(
            c("/h/.codex/thread_history_1.sqlite"),
            Some(SessionSource::Codex)
        );
        assert_eq!(
            c("/h/.codex/logs_2.sqlite-wal"),
            None,
            "log db changes constantly; ignore it"
        );
        assert_eq!(c("/h/.codex/config.toml"), None);
        assert_eq!(
            c("/h/.gemini/antigravity/conversation_summaries.db"),
            Some(SessionSource::Antigravity)
        );
        assert_eq!(c("/h/.gemini/antigravity/conversations/x.pb"), None);
        assert_eq!(c("/elsewhere/file.jsonl"), None);
    }

    #[test]
    fn real_file_changes_reach_the_ui_once_after_going_quiet() {
        let home = tempfile::tempdir().unwrap();
        let project = home.path().join(".claude/projects/C--dev-x");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(home.path().join(".codex")).unwrap();

        let (tx, rx) = mpsc::channel();
        let _sync = start_with(
            home.path().to_path_buf(),
            Duration::from_millis(400),
            move |s| {
                let _ = tx.send(s);
            },
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(200)); // let the OS watch register

        // a burst of writes to one session, plus noise that must be ignored
        for i in 0..5 {
            std::fs::write(project.join("s.jsonl"), format!("line {i}\n")).unwrap();
            std::thread::sleep(Duration::from_millis(50));
        }
        std::fs::write(home.path().join(".codex/logs_2.sqlite-wal"), "noise").unwrap();

        assert_eq!(
            rx.recv_timeout(Duration::from_secs(10)).unwrap(),
            SessionSource::ClaudeCode
        );
        assert!(
            rx.recv_timeout(Duration::from_millis(1500)).is_err(),
            "one event per burst; log db ignored"
        );
    }

    #[test]
    fn debounces_bursts_into_one_event_per_source() {
        let mut d = Debouncer::default();
        let t0 = Instant::now();
        let quiet = Duration::from_secs(20);
        for i in 0..50 {
            d.touch(SessionSource::Codex, t0 + Duration::from_millis(i * 100)); // a 5 s burst
        }
        d.touch(SessionSource::ClaudeCode, t0);
        assert!(
            d.due(t0 + Duration::from_secs(10), quiet).is_empty(),
            "nothing is due while still busy"
        );
        let mut due = d.due(t0 + Duration::from_secs(21), quiet);
        due.sort_by_key(|s| format!("{s:?}"));
        assert_eq!(due, [SessionSource::ClaudeCode]); // Codex was still writing until t0+4.9s
        assert_eq!(
            d.due(t0 + Duration::from_secs(25), quiet),
            [SessionSource::Codex]
        );
        assert!(
            d.due(t0 + Duration::from_secs(60), quiet).is_empty(),
            "each burst fires once"
        );
    }
}
