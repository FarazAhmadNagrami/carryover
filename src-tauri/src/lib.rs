//! Carryover native host: process running, provider detection, local files
//! and SQLite. Domain logic lives in the TypeScript `core/` package.

mod apps;
mod commands;
mod db;
mod error;
mod ollama;
mod openai_compat;
mod providers;
mod runner;
mod sessions;
mod setup;
mod stores;

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::Manager;

use commands::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let paths = app.path();
            let data_dir = paths.app_data_dir()?;
            let sandbox_dir = paths.app_cache_dir()?.join("sandbox");
            std::fs::create_dir_all(&sandbox_dir)?;
            let db = db::Db::open(&data_dir.join("carryover.db"))?;
            app.manage(AppState {
                db: Mutex::new(db),
                runs: Mutex::new(HashMap::new()),
                http: reqwest::Client::new(),
                sandbox_dir,
                home: paths.home_dir()?,
            });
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
