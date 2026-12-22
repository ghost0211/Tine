pub mod commands;
pub mod state;
mod watcher;

use std::sync::Arc;

use state::AppState;
use tracing_subscriber::EnvFilter;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();

    let app_state = Arc::new(AppState::new());

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(app_state)
        .manage(watcher::ActiveWatch::default())
        .invoke_handler(tauri::generate_handler![
            commands::detect_git_env,
            commands::open_repo,
            commands::close_repo,
            commands::get_repo_overview,
            commands::get_status,
            commands::sync_remote,
            commands::cancel_sync,
            commands::list_stashes,
            commands::apply_stash_action,
            commands::get_log_stderr,
            watcher::watch_repo,
            commands::list_remotes,
            commands::apply_ref_action,
            commands::start_graph_session,
            commands::get_graph_next_page,
            commands::get_file_diff,
            commands::apply_selection,
            commands::get_commit_detail,
            commands::get_last_commit_message,
            commands::stage_files,
            commands::stage_all,
            commands::unstage_files,
            commands::unstage_all,
            commands::discard_files,
            commands::create_commit,
            commands::get_command_log,
            commands::clear_command_log,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tine application");
}
