pub mod commit_operation;
pub mod config;
pub mod conflict;
pub mod diagnostics;
pub mod history;
pub mod lfs;
pub mod rebase;
pub mod settings;
pub mod submodule;
pub mod updater;
pub mod worktree;

use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::State;
use tine_git::cli::diff::{
    get_commit_detail as cli_get_commit_detail,
    get_file_diff_with_options as cli_get_file_diff_with_options,
};
use tine_git::cli::identity::{
    get_global_git_identity as cli_get_global_git_identity,
    set_global_git_identity as cli_set_global_git_identity,
};
use tine_git::cli::refs::{self, RefAction, RemoteInfo};
use tine_git::cli::status::get_status as cli_get_status;
use tine_git::cli::write::{
    create_commit as cli_create_commit, discard_checked, discard_snapshot,
    stage_all as cli_stage_all, stage_files as cli_stage_files, unstage_all as cli_unstage_all,
    unstage_files as cli_unstage_files,
};
use tine_git::cli::{detect_git, validate_git_path as cli_validate_git_path};
use tine_git::error::{GitError, SerializableError};
use tine_git::types::{
    CommandLogEntry, CommitDetail, CommitResult, DiffOptions, DiffTarget, FileDiff, GitEnvironment,
    GitPathValidation, GlobalGitIdentity, GraphPage, GraphQuery, StatusSummary,
};

use crate::state::{AppState, OpenedRepo};

const DEFAULT_PAGE_SIZE: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WindowChromeInfo {
    pub platform: String,
    pub custom_titlebar: bool,
}

impl WindowChromeInfo {
    pub fn current() -> Self {
        Self {
            platform: std::env::consts::OS.to_string(),
            custom_titlebar: cfg!(target_os = "windows"),
        }
    }
}

#[tauri::command]
pub fn get_window_chrome_info() -> WindowChromeInfo {
    WindowChromeInfo::current()
}

#[tauri::command]
pub async fn detect_git_env(
    state: State<'_, Arc<AppState>>,
    custom_path: Option<String>,
) -> Result<GitEnvironment, SerializableError> {
    let effective_custom = match custom_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(explicit) => Some(PathBuf::from(explicit)),
        None => state
            .settings_store()
            .ok()
            .and_then(|store| store.get_or_load().settings.git.custom_git_path)
            .map(PathBuf::from),
    };
    let env = detect_git(effective_custom.as_deref())
        .await
        .map_err(|e| e.to_serializable())?;
    if env.supported {
        state.set_git_executable(PathBuf::from(&env.executable));
    }
    Ok(env)
}

#[tauri::command]
pub async fn validate_git_path(path: String) -> Result<GitPathValidation, SerializableError> {
    Ok(cli_validate_git_path(&path).await)
}

#[tauri::command]
pub async fn get_global_git_identity(
    state: State<'_, Arc<AppState>>,
) -> Result<GlobalGitIdentity, SerializableError> {
    cli_get_global_git_identity(&state.runner())
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn set_global_git_identity(
    state: State<'_, Arc<AppState>>,
    expected: GlobalGitIdentity,
    name: String,
    email: String,
) -> Result<GlobalGitIdentity, SerializableError> {
    cli_set_global_git_identity(&state.runner(), &expected, &name, &email)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn open_repo(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<OpenedRepo, SerializableError> {
    let state = Arc::clone(&state);
    let path_buf = PathBuf::from(path.trim());
    tokio::task::spawn_blocking(move || state.open_repo(&path_buf))
        .await
        .map_err(|e| tine_git::error::GitError::Internal(e.to_string()).to_serializable())?
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub fn check_exit(state: State<'_, Arc<AppState>>) -> Result<(), SerializableError> {
    state.check_exit()
}

#[tauri::command]
pub async fn close_repos(
    state: State<'_, Arc<AppState>>,
    repo_ids: Vec<String>,
) -> Result<(), SerializableError> {
    let state = Arc::clone(&state);
    tokio::task::spawn_blocking(move || state.close_repos(&repo_ids))
        .await
        .map_err(|e| GitError::Internal(e.to_string()).to_serializable())?
}

#[tauri::command]
pub async fn close_repo(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<(), SerializableError> {
    let state = Arc::clone(&state);
    tokio::task::spawn_blocking(move || state.close_repo(&repo_id))
        .await
        .map_err(|e| GitError::Internal(e.to_string()).to_serializable())?
}

#[cfg(target_os = "linux")]
fn reveal_command(path: &std::path::Path) -> (String, Vec<std::ffi::OsString>) {
    (
        "xdg-open".to_string(),
        vec![path.as_os_str().to_os_string()],
    )
}

#[cfg(target_os = "macos")]
fn reveal_command(path: &std::path::Path) -> (String, Vec<std::ffi::OsString>) {
    (
        "open".to_string(),
        vec![
            std::ffi::OsString::from("-R"),
            path.as_os_str().to_os_string(),
        ],
    )
}

#[cfg(target_os = "windows")]
fn reveal_command(path: &std::path::Path) -> (String, Vec<std::ffi::OsString>) {
    (
        "explorer.exe".to_string(),
        vec![
            std::ffi::OsString::from("/select,"),
            path.as_os_str().to_os_string(),
        ],
    )
}

#[tauri::command]
pub async fn reveal_repo_path(
    state: State<'_, Arc<AppState>>,
    repo_id: Option<String>,
    path: Option<String>,
) -> Result<(), SerializableError> {
    let resolved = if let Some(repo_id) = repo_id {
        state
            .get_repo(&repo_id)
            .map_err(|e| e.to_serializable())?
            .repo_path()
    } else if let Some(path) = path {
        PathBuf::from(path)
    } else {
        return Err(GitError::InvalidInput {
            message: "No repository path was provided.".into(),
        }
        .to_serializable());
    };
    if !resolved.exists() {
        return Err(GitError::InvalidInput {
            message: format!("Repository path does not exist: {}", resolved.display()),
        }
        .to_serializable());
    }
    let (program, args) = reveal_command(&resolved);
    std::process::Command::new(&program)
        .args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|err| {
            GitError::Io(std::io::Error::new(
                err.kind(),
                format!("failed to open file manager with {program}: {err}"),
            ))
            .to_serializable()
        })?;
    Ok(())
}

#[cfg(test)]
mod reveal_tests {
    use super::*;

    #[test]
    fn reveal_command_uses_expected_executable() {
        let path = std::path::Path::new("/tmp/repo");
        let (program, args) = reveal_command(path);
        #[cfg(target_os = "linux")]
        assert_eq!(program, "xdg-open");
        #[cfg(target_os = "macos")]
        assert_eq!(program, "open");
        #[cfg(target_os = "windows")]
        assert_eq!(program, "explorer.exe");
        assert!(
            args.iter()
                .any(|arg| arg.to_string_lossy().contains("repo"))
        );
    }
}

#[tauri::command]
pub async fn get_repo_overview(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<OpenedRepo, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    tokio::task::spawn_blocking(move || {
        let info = ctx.handle.repo_info()?;
        let refs = ctx.handle.list_refs()?;
        Ok::<OpenedRepo, tine_git::error::GitError>(OpenedRepo {
            repo_id: ctx.repo_id.clone(),
            info,
            refs,
            lifecycle: ctx.lifecycle(),
        })
    })
    .await
    .map_err(|e| tine_git::error::GitError::Internal(e.to_string()).to_serializable())?
    .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn get_status(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<StatusSummary, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let Some(workdir) = ctx.handle.workdir().map(PathBuf::from) else {
        return Ok(StatusSummary::default());
    };
    let runner = state.runner();
    let mut status = cli_get_status(&runner, &workdir)
        .await
        .map_err(|e| e.to_serializable())?;
    tine_git::lfs::quick_enrich_status_with_lfs(
        &runner,
        &workdir,
        Some(&ctx.common_git_dir),
        &mut status,
    )
    .await;
    Ok(status)
}

#[tauri::command]
pub async fn start_graph_session(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    query: Option<GraphQuery>,
    page_size: Option<usize>,
) -> Result<GraphPage, SerializableError> {
    let session = state
        .create_graph_session(&repo_id, query.unwrap_or_default())
        .map_err(|e| e.to_serializable())?;
    session
        .next_page(page_size.unwrap_or(DEFAULT_PAGE_SIZE))
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn get_graph_next_page(
    state: State<'_, Arc<AppState>>,
    session_id: String,
    page_size: Option<usize>,
) -> Result<GraphPage, SerializableError> {
    let session = state
        .get_graph_session(&session_id)
        .map_err(|e| e.to_serializable())?;
    session
        .next_page(page_size.unwrap_or(DEFAULT_PAGE_SIZE))
        .await
        .map_err(|e| e.to_serializable())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayDiff {
    #[serde(flatten)]
    diff: FileDiff,
    // A whole-file operation must verify the unfiltered patch, even in -w mode.
    whole_file_patch_id: Option<String>,
}

async fn display_diff(
    runner: &tine_git::cli::GitCommandRunner,
    repo_path: &std::path::Path,
    workdir: Option<&std::path::Path>,
    target: &DiffTarget,
    force_large: bool,
    options: DiffOptions,
) -> Result<DisplayDiff, SerializableError> {
    let whole_file_patch_id =
        if options.ignore_whitespace && !matches!(target, DiffTarget::CommitFile { .. }) {
            cli_get_file_diff_with_options(
                runner,
                repo_path,
                workdir,
                target,
                false,
                DiffOptions {
                    ignore_whitespace: false,
                    ..options
                },
            )
            .await
            .map_err(|e| e.to_serializable())?
            .patch_id
        } else {
            None
        };
    let diff =
        cli_get_file_diff_with_options(runner, repo_path, workdir, target, force_large, options)
            .await
            .map_err(|e| e.to_serializable())?;
    Ok(DisplayDiff {
        diff,
        whole_file_patch_id,
    })
}

#[tauri::command]
pub async fn get_file_diff(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    target: DiffTarget,
    force_large: Option<bool>,
    context_lines: Option<u8>,
    ignore_whitespace: Option<bool>,
) -> Result<DisplayDiff, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let workdir = ctx.handle.workdir().map(PathBuf::from);
    let runner = state.runner();
    let options = DiffOptions::sanitized(context_lines, ignore_whitespace);
    let mut display = display_diff(
        &runner,
        &repo_path,
        workdir.as_deref(),
        &target,
        force_large.unwrap_or(false),
        options,
    )
    .await?;
    if let Some(ref mut lfs_meta) = display.diff.lfs_diff {
        let media_dir =
            tine_git::lfs::resolve_lfs_media_dir(&runner, &repo_path, &ctx.common_git_dir).await;
        if let Some(ref oid) = lfs_meta.previous_oid {
            lfs_meta.previous_cached = Some(
                tine_git::lfs::local_object_cache_size(
                    &media_dir,
                    lfs_meta.oid_type.as_deref().unwrap_or("sha256"),
                    oid,
                )
                .is_some(),
            );
        }
        if let Some(ref oid) = lfs_meta.current_oid {
            lfs_meta.current_cached = Some(
                tine_git::lfs::local_object_cache_size(
                    &media_dir,
                    lfs_meta.oid_type.as_deref().unwrap_or("sha256"),
                    oid,
                )
                .is_some(),
            );
        }
    }
    Ok(display)
}

#[tauri::command]
pub async fn get_commit_detail(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    oid: String,
) -> Result<CommitDetail, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let repo_path = ctx.repo_path();
    let runner = state.runner();
    cli_get_commit_detail(&ctx.handle, &runner, &repo_path, &oid)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn get_last_commit_message(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<Option<String>, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    tokio::task::spawn_blocking(move || ctx.handle.last_commit_message())
        .await
        .map_err(|e| tine_git::error::GitError::Internal(e.to_string()).to_serializable())?
        .map_err(|e| e.to_serializable())
}

// Re-read the displayed patch inside the repository write lease. An editor
// can change the file before the watcher has invalidated the status query.
async fn check_selected_patch(
    runner: &tine_git::cli::GitCommandRunner,
    workdir: &std::path::Path,
    target: DiffTarget,
    expected: &str,
    context_lines: Option<u8>,
    configured_context_lines: Option<u8>,
) -> Result<(), SerializableError> {
    let primary = DiffOptions::sanitized(context_lines, Some(false));
    let live =
        cli_get_file_diff_with_options(runner, workdir, Some(workdir), &target, false, primary)
            .await
            .map_err(|e| e.to_serializable())?;
    if live.patch_id.as_deref() == Some(expected) {
        return Ok(());
    }
    if context_lines.is_none()
        && let Some(cfg_lines) = configured_context_lines
        && cfg_lines != primary.context_lines
    {
        let secondary = DiffOptions::sanitized(Some(cfg_lines), Some(false));
        let alt = cli_get_file_diff_with_options(
            runner,
            workdir,
            Some(workdir),
            &target,
            false,
            secondary,
        )
        .await
        .map_err(|e| e.to_serializable())?;
        if alt.patch_id.as_deref() == Some(expected) {
            return Ok(());
        }
    }
    Err(GitError::StaleSnapshot {
        message: "The selected file changed. Refresh and review the diff before retrying.".into(),
    }
    .to_serializable())
}

#[tauri::command]
pub async fn stage_files(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    paths: Vec<String>,
    expected_patch_id: Option<String>,
    untracked: Option<bool>,
    context_lines: Option<u8>,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let runner = state.runner();
    for path in &paths {
        tine_git::conflict::ensure_no_unresolved_marker_blocks(&runner, &workdir, path)
            .await
            .map_err(|e| e.to_serializable())?;
    }
    if let (Some(expected), Some(path)) = (expected_patch_id, paths.last()) {
        let path = path.clone();
        let target = if untracked.unwrap_or(false) {
            DiffTarget::Untracked { path }
        } else {
            DiffTarget::WorktreeUnstaged { path }
        };
        let configured_ctx = state
            .settings_store()
            .ok()
            .map(|store| store.get_or_load().settings.diff.context_lines);
        check_selected_patch(
            &runner,
            &workdir,
            target,
            &expected,
            context_lines,
            configured_ctx,
        )
        .await?;
    }
    cli_stage_files(&runner, &workdir, &paths)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn stage_all(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let runner = state.runner();
    cli_stage_all(&runner, &workdir)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn unstage_files(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    paths: Vec<String>,
    expected_patch_id: Option<String>,
    context_lines: Option<u8>,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let has_head = ctx.handle.has_head_commit();
    let runner = state.runner();
    if let (Some(expected), Some(path)) = (expected_patch_id, paths.last()) {
        let path = path.clone();
        let target = DiffTarget::WorktreeStaged { path };
        let configured_ctx = state
            .settings_store()
            .ok()
            .map(|store| store.get_or_load().settings.diff.context_lines);
        check_selected_patch(
            &runner,
            &workdir,
            target,
            &expected,
            context_lines,
            configured_ctx,
        )
        .await?;
    }
    cli_unstage_files(&runner, &workdir, &paths, has_head)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn unstage_all(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let has_head = ctx.handle.has_head_commit();
    let runner = state.runner();
    cli_unstage_all(&runner, &workdir, has_head)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn prepare_discard(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
    untracked: bool,
) -> Result<String, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    discard_snapshot(&state.runner(), &workdir, &path, untracked)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn discard_files(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    path: String,
    untracked: bool,
    snapshot: String,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    discard_checked(&state.runner(), &workdir, path, untracked, &snapshot)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn create_commit(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    message: String,
    amend: bool,
    expected_head_oid: Option<String>,
    expected_branch: Option<String>,
) -> Result<CommitResult, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let workdir = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let runner = state.runner();
    if amend {
        tine_git::cli::write::check_amend_target(
            &runner,
            &workdir,
            expected_head_oid.as_deref(),
            expected_branch.as_deref(),
        )
        .await
        .map_err(|e| e.to_serializable())?;
    }
    cli_create_commit(&runner, &workdir, &message, amend)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub fn get_command_log(state: State<'_, Arc<AppState>>) -> Vec<CommandLogEntry> {
    state.log_store().list()
}

#[tauri::command]
pub fn clear_command_log(state: State<'_, Arc<AppState>>) {
    state.log_store().clear();
}

#[tauri::command]
pub async fn list_remotes(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<Vec<RemoteInfo>, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    refs::list_remotes(&state.runner(), &ctx.repo_path())
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn apply_ref_action(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    action: RefAction,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let _lease = Arc::clone(&state).try_acquire_common_ref_write_lease(&repo_id)?;
    let runner = state.runner();
    let repo_path = ctx.repo_path();
    match &action {
        RefAction::SwitchBranch { name } => {
            if let Some(other_wt) = tine_git::worktree::find_branch_worktree(
                &runner,
                &repo_path,
                name,
                Some(&repo_path),
            )
            .await
            .map_err(|e| e.to_serializable())?
            {
                return Err(GitError::InvalidInput {
                    message: format!(
                        "Branch '{name}' is already checked out in worktree '{other_wt}'. Open that worktree instead."
                    ),
                }
                .to_serializable());
            }
        }
        RefAction::DeleteBranch { name } => {
            if let Some(wt) =
                tine_git::worktree::find_branch_worktree(&runner, &repo_path, name, None)
                    .await
                    .map_err(|e| e.to_serializable())?
            {
                return Err(GitError::InvalidInput {
                    message: format!(
                        "Cannot delete branch '{name}' because it is checked out in worktree '{wt}'."
                    ),
                }
                .to_serializable());
            }
        }
        _ => {}
    }
    refs::apply_ref_action(&runner, &repo_path, &action)
        .await
        .map_err(|e| e.to_serializable())
}

use tine_git::cli::{
    network::{self, Progress, SyncAction},
    proxy::ProxyConfigResolution,
    stash::{self, StashAction, StashEntry},
};
#[tauri::command]
pub async fn sync_remote(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    task_id: String,
    action: SyncAction,
    progress: tauri::ipc::Channel<Progress>,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let path = ctx.repo_path();
    let proxy_resolution = match state.config_store() {
        Ok(store) => tokio::task::spawn_blocking(move || {
            store.repo_proxy_resolution(&path.to_string_lossy())
        })
        .await
        .map_err(|err| GitError::Internal(err.to_string()).to_serializable())?,
        Err(_) => ProxyConfigResolution::Invalid {
            reason: "Repository network settings are unavailable.".into(),
        },
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    *ctx.sync_task.lock().unwrap() = Some((task_id, tx));
    let result = network::sync_with_proxy(
        &state.runner(),
        &ctx.repo_path(),
        &action,
        &proxy_resolution,
        rx,
        |event| {
            let _ = progress.send(event);
        },
    )
    .await;
    ctx.sync_task.lock().unwrap().take();
    result.map_err(|e| e.to_serializable())
}

#[tauri::command]
pub fn cancel_sync(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    task_id: String,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let mut task = ctx.sync_task.lock().unwrap();
    if let Some((_, tx)) = task.take_if(|(id, _)| *id == task_id) {
        let _ = tx.send(());
        Ok(())
    } else {
        Err(GitError::InvalidInput {
            message: "This operation is no longer running.".into(),
        }
        .to_serializable())
    }
}

#[tauri::command]
pub async fn list_stashes(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
) -> Result<Vec<StashEntry>, SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    stash::list(&state.runner(), &ctx.repo_path())
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn apply_stash_action(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    action: StashAction,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let path = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    stash::apply(&state.runner(), &path, &action)
        .await
        .map_err(|e| e.to_serializable())
}

#[tauri::command]
pub fn get_log_stderr(state: State<'_, Arc<AppState>>, id: u64) -> Option<String> {
    state.log_store().stderr(id)
}

#[tauri::command]
pub async fn apply_selection(
    state: State<'_, Arc<AppState>>,
    repo_id: String,
    request: tine_git::patch::PatchRequest,
) -> Result<(), SerializableError> {
    let ctx = state.get_repo(&repo_id).map_err(|e| e.to_serializable())?;
    let _guard = ctx.try_write()?;
    let path = ctx.require_workdir().map_err(|e| e.to_serializable())?;
    tine_git::patch::apply_selection(&state.runner(), &path, &request)
        .await
        .map_err(|e| e.to_serializable())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_chrome_info_current_matches_target_os() {
        let info = WindowChromeInfo::current();
        assert!(!info.platform.is_empty());
        assert_eq!(info.platform, std::env::consts::OS);
        assert_eq!(info.custom_titlebar, cfg!(target_os = "windows"));

        let json = serde_json::to_value(&info).unwrap();
        assert_eq!(json["platform"], std::env::consts::OS);
        assert_eq!(json["customTitlebar"], cfg!(target_os = "windows"));

        let roundtrip: WindowChromeInfo = serde_json::from_value(json).unwrap();
        assert_eq!(roundtrip, info);
    }

    #[tokio::test]
    async fn selected_file_guard_checks_the_worktree_and_index_independently() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(
            std::process::Command::new("git")
                .args(["init", "-q"])
                .current_dir(root)
                .status()
                .unwrap()
                .success()
        );
        let runner = AppState::new().runner();
        let path = "draft.txt".to_owned();
        let file = root.join(&path);
        std::fs::write(&file, "first\n").unwrap();
        let untracked = DiffTarget::Untracked { path: path.clone() };
        let expected = cli_get_file_diff_with_options(
            &runner,
            root,
            Some(root),
            &untracked,
            false,
            DiffOptions::default(),
        )
        .await
        .unwrap()
        .patch_id
        .unwrap();
        let ignored = display_diff(
            &runner,
            root,
            Some(root),
            &untracked,
            false,
            DiffOptions::sanitized(Some(5), Some(true)),
        )
        .await
        .unwrap();
        assert!(ignored.diff.patch_id.is_none());
        let raw = ignored.whole_file_patch_id.unwrap();
        check_selected_patch(&runner, root, untracked.clone(), &raw, Some(5), None)
            .await
            .unwrap();
        check_selected_patch(&runner, root, untracked.clone(), &expected, None, None)
            .await
            .unwrap();
        std::fs::write(&file, "other\n").unwrap();
        assert!(
            check_selected_patch(&runner, root, untracked.clone(), &raw, Some(5), None)
                .await
                .is_err()
        );
        assert!(
            check_selected_patch(&runner, root, untracked, &expected, None, None)
                .await
                .is_err()
        );

        cli_stage_files(&runner, root, std::slice::from_ref(&path))
            .await
            .unwrap();
        let staged = DiffTarget::WorktreeStaged { path: path.clone() };
        let expected = cli_get_file_diff_with_options(
            &runner,
            root,
            Some(root),
            &staged,
            false,
            DiffOptions::default(),
        )
        .await
        .unwrap()
        .patch_id
        .unwrap();
        std::fs::write(&file, "third version\n").unwrap();
        check_selected_patch(&runner, root, staged.clone(), &expected, None, None)
            .await
            .unwrap();
        cli_stage_files(&runner, root, &[path]).await.unwrap();
        assert!(
            check_selected_patch(&runner, root, staged, &expected, None, None)
                .await
                .is_err()
        );
    }
}
