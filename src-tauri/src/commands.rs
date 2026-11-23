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

use crate::apps::{self, DetectedApp, Dirs};
use crate::db::{
    ConversationIn, ConversationSummary, Db, FactIn, FactOut, MemoryInput, MessageDto, ResponseIn,
    SavedPrompt, SearchHit, TopicInput, TopicSetMeta, UpsertStats, VerdictRecord,
};
use crate::error::{AppError, AppResult};
use crate::openai_compat::{self, Endpoint};
use crate::providers::{self, DetectedProvider, OLLAMA_URL, ProviderRef};
use crate::sessions::{self, SessionFile, SessionSource};
use crate::{ollama, runner};

const RUN_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_PROMPT_BYTES: usize = 400_000;

pub struct AppState {
    pub db: Mutex<Db>,
    pub runs: Mutex<HashMap<String, oneshot::Sender<()>>>,
    pub http: reqwest::Client,
    /// Empty directory CLIs run in, so they never see a real project.
    pub sandbox_dir: PathBuf,
    pub home: PathBuf,
    /// Where the live database file is (for backup restore).
    pub db_path: PathBuf,
    /// Running folder watcher while auto-sync is on.
    pub auto_sync: Mutex<Option<crate::watcher::AutoSync>>,
}

impl AppState {
    fn db(&self) -> std::sync::MutexGuard<'_, Db> {
        // A panic while holding the lock leaves data consistent (every write is
        // a transaction), so recover instead of poisoning the app forever.
        self.db.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn endpoints(&self) -> AppResult<Vec<Endpoint>> {
        match self.db().get_setting("endpoints")? {
            Some(json) => Ok(serde_json::from_str(&json)?),
            None => Ok(Vec::new()),
        }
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
    let (claude, codex, gemini, ollama) = tokio::join!(
        providers::detect_claude(dir),
        providers::detect_codex(dir),
        providers::detect_gemini(dir),
        providers::detect_ollama(&state.http)
    );
    let mut all = vec![claude, codex, gemini];
    all.extend(ollama);
    let endpoints = state.endpoints()?;
    let pings = futures_util::future::join_all(
        endpoints
            .iter()
            .map(|e| openai_compat::ping(&state.http, e)),
    )
    .await;
    for (e, ping) in endpoints.into_iter().zip(pings) {
        all.push(DetectedProvider {
            id: e.id,
            kind: providers::ProviderKind::OpenaiCompat,
            model: Some(e.model),
            name: Some(e.name),
            version: None,
            status: match ping {
                Ok(()) => providers::ProviderStatus::Ready,
                Err(message) => providers::ProviderStatus::Error { message },
            },
        });
    }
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
        ProviderRef::Claude | ProviderRef::Codex | ProviderRef::Gemini => {
            let (name, build): (&str, providers::SpecBuilder) = match provider {
                ProviderRef::Claude => ("claude", providers::claude_spec),
                ProviderRef::Codex => ("codex", providers::codex_spec),
                _ => ("gemini", providers::gemini_spec),
            };
            match providers::find_program(name) {
                None => Err(AppError::Provider(format!("{name} is not installed"))),
                Some(program) => {
                    let spec = build(program, None, &state.sandbox_dir);
                    runner::run_streaming(&spec, &prompt, RUN_TIMEOUT, cancel, emit).await
                }
            }
        }
        ProviderRef::Endpoint { id } => match state.endpoints()?.into_iter().find(|e| e.id == id) {
            None => Err(AppError::Invalid(format!("no local endpoint '{id}'"))),
            Some(e) => {
                openai_compat::generate(&state.http, &e, &prompt, RUN_TIMEOUT, cancel, emit).await
            }
        },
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

/// Which AI apps are installed, with local session counts.
#[tauri::command]
pub fn detect_apps(state: State<'_, AppState>) -> Vec<DetectedApp> {
    apps::detect_apps(&Dirs::from_env(state.home.clone()))
}

/// Session files that are new or changed since the last import (all if `force`).
#[tauri::command]
pub fn list_sessions(
    state: State<'_, AppState>,
    source: SessionSource,
    force: bool,
) -> AppResult<Vec<SessionFile>> {
    let files = sessions::list_all(source, &state.home)?;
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
pub fn read_session(
    state: State<'_, AppState>,
    source: SessionSource,
    path: String,
) -> AppResult<String> {
    sessions::read_any(source, &state.home, &path)
}

/// Only whitelisted keys (see `db::SETTING_KEYS`). Values are JSON strings.
#[tauri::command]
pub fn get_setting(state: State<'_, AppState>, key: String) -> AppResult<Option<String>> {
    state.db().get_setting(&key)
}

#[tauri::command]
pub fn set_setting(state: State<'_, AppState>, key: String, value: String) -> AppResult<()> {
    if key == "endpoints" {
        return Err(AppError::Invalid("use save_endpoints".into()));
    }
    serde_json::from_str::<serde_json::Value>(&value)?;
    state.db().set_setting(&key, &value)
}

/// Replace the list of local endpoints. Each one is validated (loopback only).
#[tauri::command]
pub fn save_endpoints(state: State<'_, AppState>, endpoints: Vec<Endpoint>) -> AppResult<()> {
    let mut seen = std::collections::HashSet::new();
    for e in &endpoints {
        openai_compat::validate(e)?;
        if !seen.insert(&e.id) {
            return Err(AppError::Invalid(format!(
                "two endpoints are named '{}'",
                e.name
            )));
        }
    }
    state
        .db()
        .set_setting("endpoints", &serde_json::to_string(&endpoints)?)
}

/// Turn auto-sync on or off and remember the choice. While on, the host emits
/// `sources-changed` (payload: the source) after an app's chats change and go quiet.
#[tauri::command]
pub fn set_auto_sync(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> AppResult<()> {
    use tauri::Emitter;
    let mut slot = state.auto_sync.lock().unwrap_or_else(|e| e.into_inner());
    if enabled && slot.is_none() {
        let watcher = crate::watcher::start(state.home.clone(), move |src| {
            let _ = app.emit("sources-changed", src);
        })
        .map_err(|e| AppError::Provider(format!("could not watch chat folders: {e}")))?;
        *slot = Some(watcher);
    } else if !enabled {
        *slot = None; // dropping the watcher stops it
    }
    state.db().set_setting(
        "autoSync",
        &serde_json::json!({ "enabled": enabled }).to_string(),
    )
}

/// Open a terminal running an allow-listed install / sign-in command.
/// The UI asks the user for confirmation first.
#[tauri::command]
pub fn run_setup_step(app_id: String, step: String) -> AppResult<String> {
    crate::setup::run_step(&app_id, &step).map(String::from)
}

#[tauri::command]
pub fn search(state: State<'_, AppState>, query: String) -> AppResult<Vec<SearchHit>> {
    if query.len() > 500 {
        return Err(AppError::Invalid("search is too long".into()));
    }
    state.db().search(&query, 50)
}

/// Forget a conversation everywhere Carryover keeps it. The original app's
/// files are not touched; the chat is just never imported again.
#[tauri::command]
pub fn forget_conversation(state: State<'_, AppState>, conversation_id: i64) -> AppResult<()> {
    state.db().forget_conversation(conversation_id)
}

#[tauri::command]
pub fn memory_inputs(
    state: State<'_, AppState>,
    only_new: bool,
    full: Option<bool>,
) -> AppResult<Vec<MemoryInput>> {
    state.db().memory_inputs(only_new, full.unwrap_or(false))
}

#[tauri::command]
pub fn mark_memory_processed(
    state: State<'_, AppState>,
    conversation_ids: Vec<i64>,
) -> AppResult<()> {
    state.db().mark_memory_processed(&conversation_ids)
}

#[tauri::command]
pub fn save_facts(state: State<'_, AppState>, facts: Vec<FactIn>) -> AppResult<Vec<i64>> {
    state.db().save_facts(&facts)
}

#[tauri::command]
pub fn list_facts(state: State<'_, AppState>) -> AppResult<Vec<FactOut>> {
    state.db().list_facts()
}

#[tauri::command]
pub fn set_fact_status(state: State<'_, AppState>, id: i64, status: String) -> AppResult<()> {
    state.db().set_fact_status(id, &status)
}

#[tauri::command]
pub fn update_fact_text(state: State<'_, AppState>, id: i64, text: String) -> AppResult<()> {
    state.db().update_fact_text(id, &text)
}

#[tauri::command]
pub fn delete_fact(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.db().delete_fact(id)
}

#[tauri::command]
pub fn memory_file_status(
    state: State<'_, AppState>,
    target: crate::memory_file::Target,
) -> AppResult<crate::memory_file::FileStatus> {
    crate::memory_file::status(target, &state.home)
}

/// Write the Carryover section into Claude Code's CLAUDE.md or Codex's AGENTS.md.
/// Only our marked section changes; a backup is kept next to the file.
#[tauri::command]
pub fn write_memory_file(
    state: State<'_, AppState>,
    target: crate::memory_file::Target,
    section: String,
) -> AppResult<String> {
    crate::memory_file::write(target, &state.home, &section)
}

#[tauri::command]
pub fn remove_memory_section(
    state: State<'_, AppState>,
    target: crate::memory_file::Target,
) -> AppResult<()> {
    crate::memory_file::remove(target, &state.home)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupResult {
    path: String,
    bytes: u64,
}

/// Write an encrypted backup of everything to the Downloads folder.
#[tauri::command]
pub fn create_backup(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    password: String,
) -> AppResult<BackupResult> {
    use tauri::Manager;
    let dir = app
        .path()
        .download_dir()
        .map_err(|e| AppError::Invalid(format!("no Downloads folder: {e}")))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let path = dir.join(format!("carryover-backup-{stamp}.carryover"));
    let bytes = crate::backup::export(state.db().conn(), &password, &path)?;
    Ok(BackupResult {
        path: path.display().to_string(),
        bytes,
    })
}

/// Restore from an encrypted backup sent as the raw request body; the
/// password comes in the `x-carryover-password` header. The current database
/// is kept next to it as `carryover.db.before-restore`.
#[tauri::command]
pub fn restore_backup(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> AppResult<()> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::Invalid(
            "send the backup file as raw bytes".into(),
        ));
    };
    let password = request
        .headers()
        .get("x-carryover-password")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| AppError::Invalid("missing password".into()))?;
    let staged = state.db_path.with_extension("db.restore");
    crate::backup::restore_to(bytes, password, &staged)?;
    state.db().swap_in(&state.db_path, &staged)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpInfo {
    /// Path of the carryover-mcp executable, if it was built next to the app.
    server_path: Option<String>,
    db_path: String,
}

/// The MCP server binary next to the app, if it was built / shipped.
fn mcp_server_path() -> Option<String> {
    let name = if cfg!(windows) {
        "carryover-mcp.exe"
    } else {
        "carryover-mcp"
    };
    std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|d| d.join(name)))
        .filter(|p| p.exists())
        .map(|p| p.display().to_string())
}

#[tauri::command]
pub fn mcp_info() -> McpInfo {
    McpInfo {
        server_path: mcp_server_path(),
        db_path: crate::mcp::default_db_path().display().to_string(),
    }
}

fn plan_action(
    state: &AppState,
    action: &crate::setup::RunAction,
) -> AppResult<crate::setup::ActionPlan> {
    let server = mcp_server_path();
    crate::setup::plan(action, server.as_deref(), |id| {
        state.db().conversation_project(id).ok().flatten()
    })
}

/// What a Play button would run, shown to the user before they approve it.
#[tauri::command]
pub fn action_plan(
    state: State<'_, AppState>,
    action: crate::setup::RunAction,
) -> AppResult<crate::setup::ActionPlan> {
    plan_action(&state, &action)
}

/// Run an allow-listed action after the user approved it in the UI.
#[tauri::command]
pub fn run_action(
    state: State<'_, AppState>,
    action: crate::setup::RunAction,
) -> AppResult<crate::setup::ActionPlan> {
    let plan = plan_action(&state, &action)?;
    crate::setup::run(&plan)?;
    Ok(plan)
}

#[tauri::command]
pub fn list_verdicts(state: State<'_, AppState>) -> AppResult<Vec<VerdictRecord>> {
    state.db().list_verdicts()
}

#[tauri::command]
pub fn list_prompts(state: State<'_, AppState>) -> AppResult<Vec<SavedPrompt>> {
    state.db().list_prompts()
}

#[tauri::command]
pub fn save_prompt(state: State<'_, AppState>, name: String, text: String) -> AppResult<i64> {
    state.db().save_prompt(&name, &text)
}

#[tauri::command]
pub fn delete_prompt(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.db().delete_prompt(id)
}

#[tauri::command]
pub fn list_topic_inputs(state: State<'_, AppState>) -> AppResult<Vec<TopicInput>> {
    state.db().topic_inputs()
}

#[tauri::command]
pub fn save_topic_set(
    state: State<'_, AppState>,
    provider_id: String,
    provider_label: String,
    conversation_count: i64,
    topics: serde_json::Value,
) -> AppResult<i64> {
    state
        .db()
        .save_topic_set(&provider_id, &provider_label, conversation_count, &topics)
}

#[tauri::command]
pub fn list_topic_sets(state: State<'_, AppState>) -> AppResult<Vec<TopicSetMeta>> {
    state.db().list_topic_sets()
}

#[tauri::command]
pub fn get_topic_set(state: State<'_, AppState>, id: i64) -> AppResult<serde_json::Value> {
    state.db().get_topic_set(id)
}

#[tauri::command]
pub fn delete_topic_set(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.db().delete_topic_set(id)
}

#[tauri::command]
pub fn list_endpoints(state: State<'_, AppState>) -> AppResult<Vec<Endpoint>> {
    state.endpoints()
}

#[tauri::command]
pub fn mark_sessions_imported(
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
