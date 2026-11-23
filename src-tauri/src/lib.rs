//! Carryover native host: process running, provider detection, local files
//! and SQLite. Domain logic lives in the TypeScript `core/` package.

mod apps;
mod backup;
mod commands;
mod db;
mod error;
pub mod mcp;
mod memory_file;
mod ollama;
mod openai_compat;
mod providers;
mod runner;
mod sessions;
mod setup;
mod stores;
mod watcher;

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{Emitter, Manager};

use commands::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Signed updates from the public releases (see plugins.updater in tauri.conf.json).
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let paths = app.path();
            let data_dir = paths.app_data_dir()?;
            let sandbox_dir = paths.app_cache_dir()?.join("sandbox");
            std::fs::create_dir_all(&sandbox_dir)?;
            let db_path = data_dir.join("carryover.db");
            let db = db::Db::open(&db_path)?;
            let auto_sync_on = db
                .get_setting("autoSync")
                .ok()
                .flatten()
                .and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok())
                .and_then(|v| v.get("enabled").and_then(|e| e.as_bool()))
                .unwrap_or(false);
            app.manage(AppState {
                db: Mutex::new(db),
                runs: Mutex::new(HashMap::new()),
                http: reqwest::Client::new(),
                sandbox_dir,
                home: paths.home_dir()?,
                db_path,
                auto_sync: Mutex::new(None),
            });
            if auto_sync_on {
                let handle = app.handle().clone();
                let state = app.state::<AppState>();
                let watcher = watcher::start(state.home.clone(), move |src| {
                    let _ = handle.emit("sources-changed", src);
                });
                *state.auto_sync.lock().unwrap_or_else(|e| e.into_inner()) = watcher.ok();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::detect_providers,
            commands::run_prompt,
            commands::cancel_run,
            commands::detect_apps,
            commands::list_sessions,
            commands::read_session,
            commands::mark_sessions_imported,
            commands::get_setting,
            commands::set_setting,
            commands::save_endpoints,
            commands::list_endpoints,
            commands::run_setup_step,
            commands::set_auto_sync,
            commands::search,
            commands::forget_conversation,
            commands::list_verdicts,
            commands::memory_inputs,
            commands::mark_memory_processed,
            commands::save_facts,
            commands::list_facts,
            commands::set_fact_status,
            commands::update_fact_text,
            commands::delete_fact,
            commands::memory_file_status,
            commands::write_memory_file,
            commands::remove_memory_section,
            commands::mcp_info,
            commands::action_plan,
            commands::run_action,
            commands::create_backup,
            commands::restore_backup,
            commands::list_prompts,
            commands::save_prompt,
            commands::delete_prompt,
            commands::list_topic_inputs,
            commands::save_topic_set,
            commands::list_topic_sets,
            commands::get_topic_set,
            commands::delete_topic_set,
            commands::save_conversations,
            commands::list_conversations,
            commands::get_messages,
            commands::save_comparison,
            commands::save_verdict,
            commands::save_explanation,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
