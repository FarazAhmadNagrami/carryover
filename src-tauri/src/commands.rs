//! Tauri commands: the only surface the UI can call. Thin wrappers that
//! validate input and delegate to the modules that hold the logic.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::State;
use tauri::ipc::Channel;
use tokio::sync::oneshot;

use crate::claude_code::{self, SessionFile};
use crate::db::{ConversationIn, ConversationSummary, Db, MessageDto, ResponseIn, UpsertStats};
use crate::error::{AppError, AppResult};
use crate::providers::{self, DetectedProvider, OLLAMA_URL, ProviderRef};
use crate::{ollama, runner};

const RUN_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_PROMPT_BYTES: usize = 400_000;

pub struct AppState {
    pub db: Mutex<Db>,
    pub runs: Mutex<HashMap<String, oneshot::Sender<()>>>,
    pub http: reqwest::Client,
    /// Empty directory CLIs run in, so they never see a real project.
    pub sandbox_dir: PathBuf,
    pub sessions_root: PathBuf,
}

impl AppState {
    fn db(&self) -> std::sync::MutexGuard<'_, Db> {
        // A panic while holding the lock leaves data consistent (every write is
        // a transaction), so recover instead of poisoning the app forever.
        self.db.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RunEvent {
    Chunk { text: String },
}

#[tauri::command]
pub async fn detect_providers(state: State<'_, AppState>) -> AppResult<Vec<DetectedProvider>> {
    let dir = &state.sandbox_dir;
    let (claude, codex, ollama) = tokio::join!(
        providers::detect_claude(dir),
        providers::detect_codex(dir),
        providers::detect_ollama(&state.http)
    );
    let mut all = vec![claude, codex];
    all.extend(ollama);
    Ok(all)
}

/// Run a prompt on one provider, streaming text through `on_event`.
/// `run_id` lets the UI cancel it with `cancel_run`.
#[tauri::command]
pub async fn run_prompt(
    state: State<'_, AppState>,
    run_id: String,
    provider_id: String,
    prompt: String,
    on_event: Channel<RunEvent>,
) -> AppResult<String> {
    if prompt.trim().is_empty() {
        return Err(AppError::Invalid("prompt is empty".into()));
    }
    if prompt.len() > MAX_PROMPT_BYTES {
        return Err(AppError::Invalid("prompt is too long".into()));
    }
    let provider = ProviderRef::parse(&provider_id)?;
    let (tx, cancel) = oneshot::channel();
    state
        .runs
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(run_id.clone(), tx);

    let emit = |text: &str| {
        let _ = on_event.send(RunEvent::Chunk {
            text: text.to_string(),
        });
    };
    let result = match provider {
        ProviderRef::Claude | ProviderRef::Codex => {
            let name = if provider == ProviderRef::Claude {
                "claude"
            } else {
                "codex"
            };
            match providers::find_program(name) {
                None => Err(AppError::Provider(format!("{name} is not installed"))),
                Some(program) => {
                    let spec = if provider == ProviderRef::Claude {
                        providers::claude_spec(program, None, &state.sandbox_dir)
                    } else {
                        providers::codex_spec(program, None, &state.sandbox_dir)
                    };
                    runner::run_streaming(&spec, &prompt, RUN_TIMEOUT, cancel, emit).await
                }
            }
        }
        ProviderRef::Ollama { model } => {
            ollama::generate(
                &state.http,
                OLLAMA_URL,
                &model,
                &prompt,
                RUN_TIMEOUT,
                cancel,
                emit,
            )
            .await
        }
    };
    state
        .runs
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&run_id);
    result.map(|s| s.trim().to_string())
}

#[tauri::command]
pub fn cancel_run(state: State<'_, AppState>, run_id: String) -> bool {
    let tx = state
        .runs
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&run_id);
    tx.is_some_and(|tx| tx.send(()).is_ok())
}

/// Session files that are new or changed since the last import (all if `force`).
#[tauri::command]
pub fn list_claude_code_sessions(
    state: State<'_, AppState>,
    force: bool,
) -> AppResult<Vec<SessionFile>> {
    let files = claude_code::list_session_files(&state.sessions_root)?;
    if force {
        return Ok(files);
    }
    let seen = state.db().import_file_mtimes()?;
    Ok(files
        .into_iter()
        .filter(|f| seen.get(&f.path) != Some(&f.mtime_ms))
        .collect())
}

#[tauri::command]
pub fn read_claude_code_session(state: State<'_, AppState>, path: String) -> AppResult<String> {
    claude_code::read_session(&state.sessions_root, &path)
}

#[tauri::command]
pub fn mark_claude_code_imported(
    state: State<'_, AppState>,
    files: Vec<(String, i64)>,
) -> AppResult<()> {
    state.db().mark_files_imported(&files)
}

#[tauri::command]
pub fn save_conversations(
    state: State<'_, AppState>,
    conversations: Vec<ConversationIn>,
) -> AppResult<UpsertStats> {
    state.db().upsert_conversations(&conversations)
}

#[tauri::command]
pub fn list_conversations(state: State<'_, AppState>) -> AppResult<Vec<ConversationSummary>> {
    state.db().list_conversations()
}

#[tauri::command]
pub fn get_messages(
    state: State<'_, AppState>,
    conversation_id: i64,
) -> AppResult<Vec<MessageDto>> {
    state.db().get_messages(conversation_id)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedComparison {
    comparison_id: i64,
    response_ids: Vec<i64>,
}

#[tauri::command]
pub fn save_comparison(
    state: State<'_, AppState>,
    prompt: String,
    responses: Vec<ResponseIn>,
) -> AppResult<SavedComparison> {
    let (comparison_id, response_ids) = state.db().save_comparison(&prompt, &responses)?;
    Ok(SavedComparison {
        comparison_id,
        response_ids,
    })
}

#[tauri::command]
pub fn save_verdict(
    state: State<'_, AppState>,
    comparison_id: i64,
    judge_provider_id: String,
    verdict: serde_json::Value,
) -> AppResult<i64> {
    state
        .db()
        .save_verdict(comparison_id, &judge_provider_id, &verdict)
}

#[tauri::command]
pub fn save_explanation(
    state: State<'_, AppState>,
    response_id: i64,
    provider_id: String,
    quote: String,
    answer: String,
) -> AppResult<i64> {
    state
        .db()
        .save_explanation(response_id, &provider_id, &quote, &answer)
}
