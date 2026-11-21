//! Carryover native host: process running, provider detection, local files
//! and SQLite. Domain logic lives in the TypeScript `core/` package.

mod claude_code;
mod commands;
mod db;
mod error;
mod ollama;
mod providers;
mod runner;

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
                sessions_root: claude_code::sessions_root(&paths.home_dir()?),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::detect_providers,
            commands::run_prompt,
            commands::cancel_run,
            commands::list_claude_code_sessions,
            commands::read_claude_code_session,
            commands::mark_claude_code_imported,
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
