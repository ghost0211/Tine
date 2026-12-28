pub mod commands;
pub mod config;
pub mod diagnostics;
pub mod logging;
pub mod settings;
pub mod state;
pub mod updater;
mod watcher;

use std::sync::Arc;

use state::AppState;
use tauri::Manager;

#[cfg(target_os = "windows")]
fn configure_platform_window_chrome(window: &tauri::WebviewWindow) {
    if let Err(err) = window.set_decorations(false) {
        tracing::debug!("Failed to disable native window decorations on Windows: {err}");
    }
    if let Err(err) = window.set_shadow(true) {
        tracing::debug!("Failed to enable undecorated window shadow on Windows: {err}");
    }
}

#[cfg(not(target_os = "windows"))]
fn configure_platform_window_chrome(_window: &tauri::WebviewWindow) {}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app_state = Arc::new(AppState::new());
    let exit_state = Arc::clone(&app_state);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(app_state)
        .manage(watcher::ActiveWatch::default())
        .setup(|app| {
            let state = app.state::<Arc<AppState>>();
            let log_outcome = logging::init_logging(app.path().app_log_dir().ok());
            state.set_log_state(log_outcome.log_dir, log_outcome.file_logging_active);

            let initial_theme = match app.path().app_config_dir() {
                Ok(dir) => {
                    state.init_config_store(dir);
                    if let Ok(settings_store) = state.settings_store() {
                        let loaded = settings_store.load();
                        let startup_git_path = loaded.settings.git.custom_git_path.clone();
                        let startup_state = Arc::clone(state.inner());
                        tauri::async_runtime::spawn(async move {
                            if let Err(err) = startup_state
                                .apply_configured_git_path(startup_git_path.as_deref())
                                .await
                            {
                                tracing::warn!("Initial Git discovery failed: {err}");
                            }
                        });
                        loaded.settings.appearance.theme.to_tauri_theme()
                    } else {
                        None
                    }
                }
                Err(err) => {
                    tracing::warn!("Unable to resolve application config directory: {err}");
                    None
                }
            };

            if let Some(window) = app.get_webview_window("main") {
                // Capture the real OS theme BEFORE applying any fixed window theme override,
                // so switching from fixed Dark/Light back to System knows the un-overridden OS theme.
                if let Ok(os_theme) = window.theme() {
                    state.set_initial_os_theme(commands::settings::format_tauri_theme(os_theme));
                }
                if let Some(tauri_theme) = initial_theme
                    && let Err(err) = window.set_theme(Some(tauri_theme))
                {
                    tracing::debug!("Initial window theme sync skipped: {err}");
                }
                configure_platform_window_chrome(&window);
                if let Err(err) = window.show() {
                    tracing::debug!("Initial window show skipped: {err}");
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::config::load_repo_config,
            commands::config::get_repo_config,
            commands::config::save_repo_config,
            commands::config::get_repo_proxy_config,
            commands::config::set_repo_proxy_config,
            commands::config::test_repo_proxy,
            commands::settings::get_app_settings,
            commands::settings::update_appearance_settings,
            commands::settings::reset_appearance_settings,
            commands::settings::update_shortcut_settings,
            commands::settings::reset_shortcut_settings,
            commands::settings::update_language_settings,
            commands::settings::reset_language_settings,
            commands::settings::update_general_settings,
            commands::settings::reset_general_settings,
            commands::settings::update_git_settings,
            commands::settings::reset_git_settings,
            commands::settings::update_diff_settings,
            commands::settings::reset_diff_settings,
            commands::settings::update_updates_settings,
            commands::settings::reset_updates_settings,
            commands::settings::sync_window_theme,
            commands::get_window_chrome_info,
            commands::detect_git_env,
            commands::validate_git_path,
            commands::get_global_git_identity,
            commands::set_global_git_identity,
            commands::diagnostics::get_diagnostics_info,
            commands::diagnostics::open_log_directory,
            commands::diagnostics::export_diagnostic_bundle,
            commands::updater::get_updater_config_status,
            commands::updater::check_for_updates,
            commands::updater::download_update,
            commands::updater::install_update,
            commands::updater::cancel_update,
            commands::updater::restart_app,
            commands::reveal_repo_path,
            commands::open_repo,
            commands::close_repo,
            commands::close_repos,
            commands::check_exit,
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
            commands::conflict::get_conflict_file,
            commands::conflict::get_conflict_merge_document,
            commands::conflict::save_conflict_result,
            commands::conflict::resolve_conflict,
            commands::conflict::resolve_conflict_with_side,
            commands::conflict::resolve_conflict_as_deleted,
            commands::get_commit_detail,
            commands::get_last_commit_message,
            commands::stage_files,
            commands::stage_all,
            commands::unstage_files,
            commands::unstage_all,
            commands::prepare_discard,
            commands::discard_files,
            commands::create_commit,
            commands::get_command_log,
            commands::clear_command_log,
            commands::rebase::get_rebase_state,
            commands::rebase::start_interactive_rebase,
            commands::rebase::submit_rebase_plan,
            commands::rebase::submit_rebase_message,
            commands::rebase::cancel_rebase,
            commands::rebase::continue_rebase,
            commands::rebase::skip_rebase,
            commands::rebase::abort_rebase,
            commands::rebase::continue_repo_operation,
            commands::rebase::skip_repo_operation,
            commands::rebase::abort_repo_operation,
            commands::commit_operation::preview_commit_operation,
            commands::commit_operation::execute_commit_operation,
            commands::history::start_file_history,
            commands::history::get_file_history_next_page,
            commands::history::close_file_history,
            commands::history::get_file_blame,
            commands::history::get_blame_previous_target,
            commands::history::get_historical_file,
            commands::history::get_historical_file_diff,
            commands::history::cancel_git_task,
            commands::submodule::list_submodules,
            commands::submodule::get_submodule_detail,
            commands::submodule::preview_submodule_sync,
            commands::submodule::init_submodule,
            commands::submodule::update_submodule,
            commands::submodule::batch_update_submodules,
            commands::submodule::sync_submodules,
            commands::submodule::add_submodule,
            commands::submodule::deinit_submodule,
            commands::submodule::remove_submodule,
            commands::submodule::verify_submodule_open_path,
            commands::submodule::cancel_submodule_task,
            commands::worktree::list_worktrees,
            commands::worktree::get_worktree_detail,
            commands::worktree::suggest_worktree_path,
            commands::worktree::preview_create_worktree,
            commands::worktree::create_worktree,
            commands::worktree::lock_worktree,
            commands::worktree::unlock_worktree,
            commands::worktree::move_worktree,
            commands::worktree::remove_worktree,
            commands::worktree::preview_prune_worktrees,
            commands::worktree::prune_worktrees,
            commands::worktree::verify_worktree_open_path,
            commands::worktree::cancel_worktree_task,
            commands::lfs::detect_lfs_env,
            commands::lfs::preview_lfs_init,
            commands::lfs::init_lfs_local,
            commands::lfs::list_lfs_rules,
            commands::lfs::preview_lfs_track,
            commands::lfs::track_lfs_pattern,
            commands::lfs::preview_lfs_untrack,
            commands::lfs::untrack_lfs_pattern,
            commands::lfs::preview_lfs_renormalize,
            commands::lfs::renormalize_lfs_files,
            commands::lfs::list_lfs_files,
            commands::lfs::get_lfs_file_detail,
            commands::lfs::lfs_fetch,
            commands::lfs::fetch_historical_lfs_object,
            commands::lfs::preview_lfs_pull,
            commands::lfs::lfs_pull,
            commands::lfs::lfs_checkout,
            commands::lfs::cancel_lfs_task,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Tine application");
    app.run(move |_app, event| {
        if matches!(event, tauri::RunEvent::ExitRequested { .. }) {
            exit_state.shutdown_rebases();
            exit_state.shutdown_history_sessions();
        }
    });
}
