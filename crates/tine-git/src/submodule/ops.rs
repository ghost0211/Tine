use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use tokio::sync::watch;

use crate::cli::network::{
    NetworkErrorKind, classify_network_error, read_progress, spawn_network_command,
};
use crate::cli::proxy::{
    ProxyCommandSpec, ProxyConfigResolution, classify_remote_transport, redact_text,
};
use crate::cli::{GitCommandRunner, format_command_for_log, wait_for_cancel};
use crate::error::{ErrorCode, GitError, Result};
use crate::read::GixRepoHandle;

use super::discover::{
    ProxyLookupFn, canonical_common_dir, check_detached_unique_commit, check_gitmodules_unstaged,
    check_unpushed_local_commits, compute_submodule_snapshot, get_submodule_remote_url,
    load_repo_submodule_context, resolve_effective_transport_url, resolve_submodule_default_remote,
};
use super::path::{
    display_submodule_url, is_safe_config_submodule_name, resolve_safe_submodule_dir,
    safe_dot_relative_path, submodule_config_key, validate_submodule_add_url,
    validate_submodule_branch, validate_submodule_name, validate_submodule_path,
};
use super::proxy_resolve::{build_submodule_proxy_command_spec, resolve_submodule_proxy};
use super::types::{
    MAX_SUBMODULE_BATCH_COUNT, MAX_SUBMODULE_DEPTH, SubmoduleActionResult, SubmoduleAddOutcome,
    SubmoduleAddRequest, SubmoduleBatchItemResult, SubmoduleBatchResult, SubmoduleBatchStatus,
    SubmoduleEntry, SubmoduleProgress, SubmoduleSnapshot, SubmoduleUpdateMode,
};

/// Default timeout for a single submodule network command (`add`, `clone`, `fetch`).
pub const SUBMODULE_NETWORK_TIMEOUT: Duration = Duration::from_secs(120);

fn verify_snapshot(actual: &SubmoduleSnapshot, expected: &SubmoduleSnapshot) -> Result<()> {
    if actual.snapshot_id != expected.snapshot_id {
        return Err(GitError::StaleSnapshot {
            message: format!(
                "Submodule '{}' changed since it was inspected. Refresh and try again.",
                actual.path
            ),
        });
    }
    Ok(())
}

async fn run_network_git_with_progress(
    runner: &GitCommandRunner,
    cwd: &Path,
    proxy_spec: &ProxyCommandSpec,
    args: &[String],
    timeout_duration: Duration,
    mut cancel: Option<watch::Receiver<bool>>,
    mut on_progress: impl FnMut(String, Option<u8>),
) -> Result<std::result::Result<(), (NetworkErrorKind, ErrorCode, String, String, String)>> {
    let extra_envs = [("GCM_INTERACTIVE", "never"), ("GIT_LITERAL_PATHSPECS", "1")];
    // Nested fetches must each resolve their own proxy policy and write lease.
    let mut isolated_args = vec![
        "-c".into(),
        "submodule.recurse=false".into(),
        "-c".into(),
        "fetch.recurseSubmodules=false".into(),
    ];
    isolated_args.extend_from_slice(args);
    let args = &isolated_args;
    let (full_args, mut cmd) =
        spawn_network_command(runner, cwd, proxy_spec, args, &extra_envs, false);
    let display = format_command_for_log(
        runner.executable(),
        &full_args.iter().map(String::as_str).collect::<Vec<_>>(),
    );
    let started = Instant::now();

    let mut child = cmd.spawn().map_err(|err| {
        let err_str = redact_text(&err.to_string());
        runner.log_store().record(
            Some(cwd),
            display.clone(),
            None,
            started.elapsed(),
            &err_str,
            false,
        );
        if err.kind() == std::io::ErrorKind::NotFound {
            GitError::GitNotFound { detail: err_str }
        } else {
            GitError::Io(err)
        }
    })?;

    let stderr = child
        .stderr()
        .take()
        .ok_or_else(|| GitError::Internal("Missing git stderr".into()))?;

    enum WaitOutcome {
        Finished(std::io::Result<(std::process::ExitStatus, String)>),
        TimedOut,
        Cancelled,
    }

    let outcome = tokio::select! {
        res = async {
            tokio::try_join!(
                child.wait(),
                read_progress(stderr, |evt| on_progress(evt.message, evt.percent)),
            )
        } => WaitOutcome::Finished(res),
        _ = tokio::time::sleep(timeout_duration) => WaitOutcome::TimedOut,
        _ = wait_for_cancel(&mut cancel) => WaitOutcome::Cancelled,
    };

    match outcome {
        WaitOutcome::Cancelled => {
            let _ = Box::into_pin(child.kill()).await;
            runner.log_store().record(
                Some(cwd),
                display.clone(),
                None,
                started.elapsed(),
                "Operation was cancelled",
                false,
            );
            Ok(Err((
                NetworkErrorKind::Cancelled,
                ErrorCode::Cancelled,
                "Submodule operation was cancelled.".into(),
                display,
                String::new(),
            )))
        }
        WaitOutcome::TimedOut => {
            let _ = Box::into_pin(child.kill()).await;
            let detail = format!("Operation timed out after {}s", timeout_duration.as_secs());
            runner.log_store().record(
                Some(cwd),
                display.clone(),
                None,
                started.elapsed(),
                &detail,
                false,
            );
            Ok(Err((
                NetworkErrorKind::Timeout,
                ErrorCode::CommandFailed,
                detail.clone(),
                display,
                detail,
            )))
        }
        WaitOutcome::Finished(Err(err)) => {
            let detail = redact_text(&err.to_string());
            runner
                .log_store()
                .record(Some(cwd), display, None, started.elapsed(), &detail, false);
            Err(GitError::Io(err))
        }
        WaitOutcome::Finished(Ok((status, raw_stderr))) => {
            let redacted_stderr = redact_text(&raw_stderr);
            let ok = status.success();
            runner.log_store().record(
                Some(cwd),
                display.clone(),
                status.code(),
                started.elapsed(),
                if ok { "" } else { &redacted_stderr },
                ok,
            );
            if ok {
                Ok(Ok(()))
            } else {
                let (kind, code, msg) = classify_network_error(
                    &redacted_stderr,
                    false,
                    false,
                    proxy_spec.custom_proxy.as_ref(),
                );
                Ok(Err((kind, code, msg, display, redacted_stderr)))
            }
        }
    }
}

/// Registers a single submodule's configuration in `.git/config` (`git submodule init`).
/// Does NOT clone, fetch, or check out any files.
pub async fn init_submodule(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    path: &str,
    expected_snapshot: &SubmoduleSnapshot,
    parent_proxy_resolution: &ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'_>,
) -> Result<SubmoduleActionResult> {
    let validated = validate_submodule_path(path)?;
    let _ = resolve_safe_submodule_dir(workdir, &validated)?;
    let (entry, current_snapshot, ctx, _) = compute_submodule_snapshot(
        runner,
        workdir,
        git_dir,
        &validated,
        parent_proxy_resolution,
        proxy_lookup,
    )
    .await?;
    verify_snapshot(&current_snapshot, expected_snapshot)?;
    if ctx.gitmodules_conflicted {
        return Err(GitError::Conflict_or_invalid(
            "Resolve conflicts in .gitmodules first.",
        ));
    }
    if !entry.actions.init.enabled {
        return Err(GitError::InvalidInput {
            message: entry
                .actions
                .init
                .reason
                .unwrap_or_else(|| "Submodule cannot be initialized right now.".into()),
        });
    }
    let safe_path = safe_dot_relative_path(&validated);
    runner
        .run_write(
            workdir,
            &["--literal-pathspecs", "submodule", "init", "--", &safe_path],
            None,
        )
        .await?;
    Ok(SubmoduleActionResult {
        path: validated,
        name: Some(entry.name),
        message: "Submodule configuration registered in .git/config. No files were downloaded or checked out."
            .into(),
        warnings: Vec::new(),
        parent_gitlink_changed: false,
        new_actual_head_oid: entry.actual_head_oid,
        new_index_oid: entry.index_oid,
    })
}

trait ConflictExt {
    #[allow(non_snake_case)]
    fn Conflict_or_invalid(message: impl Into<String>) -> GitError;
}

impl ConflictExt for GitError {
    fn Conflict_or_invalid(message: impl Into<String>) -> GitError {
        GitError::InvalidInput {
            message: message.into(),
        }
    }
}

/// Checks whether a submodule commit object already exists locally inside `sub_dir`.
async fn commit_exists_locally(runner: &GitCommandRunner, sub_dir: &Path, oid: &str) -> bool {
    let spec = format!("{oid}^{{commit}}");
    runner
        .run_read(sub_dir, &["cat-file", "-e", &spec])
        .await
        .is_ok()
}

/// Checks safety constraints before moving HEAD or removing files in a valid checked-out submodule.
async fn verify_submodule_clean_and_safe(
    runner: &GitCommandRunner,
    entry: &SubmoduleEntry,
    sub_dir: &Path,
    require_no_unpushed: bool,
    parent_head_gitlink: Option<&str>,
    target_oid: Option<&str>,
) -> Result<()> {
    if let Some(reason) = &entry.unavailable_reason {
        return Err(GitError::InvalidInput {
            message: reason.clone(),
        });
    }
    if entry.has_invalid_utf8 {
        return Err(GitError::InvalidInput {
            message: "Submodule path or configuration contains invalid UTF-8 bytes.".into(),
        });
    }
    if entry.has_parent_gitlink_conflict {
        return Err(GitError::InvalidInput {
            message: "Resolve the parent repository gitlink conflict first.".into(),
        });
    }
    if entry.has_conflicts {
        return Err(GitError::UnresolvedConflicts {
            message: "Submodule has unresolved conflicts inside its working tree.".into(),
        });
    }
    if entry.has_staged_changes {
        return Err(GitError::InvalidInput {
            message: "Submodule has staged changes. Commit, stash, or unstage them first.".into(),
        });
    }
    if entry.has_unstaged_changes {
        return Err(GitError::InvalidInput {
            message:
                "Submodule has unstaged modifications. Commit or stash them before proceeding."
                    .into(),
        });
    }
    if entry.has_untracked_files {
        return Err(GitError::InvalidInput {
            message:
                "Submodule has untracked files. Move, commit, or remove them before proceeding."
                    .into(),
        });
    }
    if let Some(op) = entry.operation_in_progress {
        return Err(GitError::InvalidInput {
            message: format!(
                "Submodule has a {op:?} operation in progress. Finish or abort it first."
            ),
        });
    }
    if entry.is_detached
        && let Some(actual) = entry.actual_head_oid.as_deref()
        && target_oid != Some(actual)
        && check_detached_unique_commit(runner, sub_dir, Some(actual), true).await
    {
        let short = &actual[..actual.len().min(7)];
        return Err(GitError::InvalidInput {
            message: format!(
                "Submodule HEAD ({short}) is a detached local commit not reachable from any branch, tag, or remote ref. Create a branch in the submodule first to avoid losing it."
            ),
        });
    }
    if require_no_unpushed
        && check_unpushed_local_commits(
            runner,
            sub_dir,
            entry.actual_head_oid.as_deref(),
            parent_head_gitlink,
        )
        .await
    {
        return Err(GitError::InvalidInput {
            message: "Submodule contains local commits not reachable from any remote-tracking branch. Push or back up those commits before removing the submodule.".into(),
        });
    }
    Ok(())
}

// Network fetches can take minutes. Recheck the parent and child before
// touching the checkout and preserve the branch if already at the target.
#[allow(clippy::too_many_arguments)]
async fn checkout_after_fetch(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    path: &str,
    sub_dir: &Path,
    target_oid: &str,
    live_snapshot: &SubmoduleSnapshot,
    parent_proxy_resolution: &ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'_>,
) -> Result<()> {
    let (fresh, snapshot, _, _) = compute_submodule_snapshot(
        runner,
        workdir,
        git_dir,
        path,
        parent_proxy_resolution,
        proxy_lookup,
    )
    .await?;
    verify_snapshot(&snapshot, live_snapshot)?;
    verify_submodule_clean_and_safe(
        runner,
        &fresh,
        sub_dir,
        false,
        fresh.head_oid.as_deref(),
        Some(target_oid),
    )
    .await?;
    if fresh.actual_head_oid.as_deref() != Some(target_oid) {
        runner
            .run_write(
                sub_dir,
                &[
                    "checkout",
                    "--no-recurse-submodules",
                    "--no-overwrite-ignore",
                    "--detach",
                    target_oid,
                ],
                None,
            )
            .await?;
    }
    Ok(())
}

/// Updates a single submodule either to the parent Index gitlink commit (`CheckoutRecorded`)
/// or to its configured remote tracking branch (`Remote`).
/// Never uses `--force`, never runs custom `submodule.<name>.update` commands,
/// and never auto-commits changes in the parent repository.
#[allow(clippy::too_many_arguments)]
pub async fn update_submodule(
    runner: &GitCommandRunner,
    repo_id: &str,
    workdir: &Path,
    git_dir: &Path,
    path: &str,
    mode: SubmoduleUpdateMode,
    init: bool,
    expected_snapshot: &SubmoduleSnapshot,
    parent_proxy_resolution: &ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'_>,
    timeout_duration: Duration,
    cancel: Option<watch::Receiver<bool>>,
    mut progress: impl FnMut(SubmoduleProgress) + Send,
) -> Result<SubmoduleActionResult> {
    let validated = validate_submodule_path(path)?;
    let _ = resolve_safe_submodule_dir(workdir, &validated)?;

    let (entry, current_snapshot, ctx, _sub_dir_opt) = compute_submodule_snapshot(
        runner,
        workdir,
        git_dir,
        &validated,
        parent_proxy_resolution,
        proxy_lookup,
    )
    .await?;
    verify_snapshot(&current_snapshot, expected_snapshot)?;

    let mut warnings = Vec::new();
    if let Some(cmd) = &entry.custom_update_command {
        warnings.push(format!(
            "Ignored custom submodule update command ({cmd}); used explicit checkout strategy."
        ));
    }

    if entry.has_invalid_utf8 {
        return Err(GitError::InvalidInput {
            message: "Submodule path or configuration contains invalid UTF-8 bytes.".into(),
        });
    }
    if entry.has_parent_gitlink_conflict {
        return Err(GitError::InvalidInput {
            message: "Resolve the parent repository gitlink conflict first.".into(),
        });
    }

    if !entry.is_initialized && !init {
        return Err(GitError::InvalidInput {
            message: "Submodule is not initialized. Use Init & Update instead.".into(),
        });
    }
    if !entry.has_index_gitlink {
        return Err(GitError::InvalidInput {
            message:
                "Parent repository index does not contain a gitlink commit for this submodule."
                    .into(),
        });
    }
    if ctx.gitmodules_conflicted || ctx.parent_operation.is_some() {
        return Err(GitError::InvalidInput {
            message: "Finish the parent Git operation and resolve .gitmodules before updating."
                .into(),
        });
    }
    if let Some(reason) = &entry.unavailable_reason {
        return Err(GitError::InvalidInput {
            message: reason.clone(),
        });
    }

    let safe_path = safe_dot_relative_path(&validated);
    let sub_config_key = submodule_config_key(workdir, &validated);
    let sub_override = proxy_lookup(&sub_config_key);
    let resolved_proxy = resolve_submodule_proxy(&sub_override, parent_proxy_resolution);

    // Step 1: If not checked out yet, initialize (if requested) and clone via `git submodule update --checkout`.
    if !entry.is_checked_out {
        if !entry.is_initialized {
            if ctx.gitmodules_conflicted {
                return Err(GitError::InvalidInput {
                    message: "Resolve conflicts in .gitmodules first.".into(),
                });
            }
            if !entry.has_gitmodules_entry {
                return Err(GitError::InvalidInput {
                    message: "Missing .gitmodules entry for this submodule.".into(),
                });
            }
        }
        let raw_url = ctx
            .local_config
            .entries
            .get(&entry.name)
            .and_then(|e| e.url.clone())
            .or_else(|| {
                ctx.gitmodules
                    .entries
                    .get(&entry.name)
                    .and_then(|e| e.url.clone())
            })
            .ok_or_else(|| GitError::InvalidInput {
                message: "No URL is configured for this submodule.".into(),
            })?;
        let effective_url = resolve_effective_transport_url(
            runner,
            workdir,
            &raw_url,
            ctx.parent_default_remote_url.as_deref(),
        )
        .await?;
        let is_http = classify_remote_transport(&effective_url).is_http();
        let proxy_spec =
            build_submodule_proxy_command_spec(&resolved_proxy, "origin", &effective_url, is_http)?;

        let mut args = Vec::new();
        if is_safe_config_submodule_name(&entry.name) {
            args.push("-c".into());
            args.push(format!("submodule.{}.update=checkout", entry.name));
        }
        args.push("submodule".into());
        args.push("update".into());
        if init && !entry.is_initialized {
            args.push("--init".into());
        }
        args.push("--checkout".into());
        args.push("--progress".into());
        args.push("--".into());
        args.push(safe_path.clone());

        progress(SubmoduleProgress {
            repo_id: repo_id.to_string(),
            path: Some(validated.clone()),
            stage: "clone".into(),
            message: format!("Cloning and checking out {validated}…"),
            percent: None,
            completed: 0,
            total: 1,
        });

        let res = run_network_git_with_progress(
            runner,
            workdir,
            &proxy_spec,
            &args,
            timeout_duration,
            cancel.clone(),
            |msg, percent| {
                progress(SubmoduleProgress {
                    repo_id: repo_id.to_string(),
                    path: Some(validated.clone()),
                    stage: "clone".into(),
                    message: msg,
                    percent,
                    completed: 0,
                    total: 1,
                });
            },
        )
        .await?;

        if let Err((_kind, code, message, command, stderr)) = res {
            if code == ErrorCode::Cancelled {
                return Err(GitError::Cancelled);
            }
            return Err(GitError::CommandFailed {
                code,
                message,
                command,
                exit_code: None,
                stderr,
                retryable: true,
            });
        }

        if mode == SubmoduleUpdateMode::CheckoutRecorded {
            let (after, _, _, _) = compute_submodule_snapshot(
                runner,
                workdir,
                git_dir,
                &validated,
                parent_proxy_resolution,
                proxy_lookup,
            )
            .await?;
            if !after.has_valid_git_repo
                || after.index_oid.is_none()
                || after.index_oid != after.actual_head_oid
            {
                return Err(GitError::InvalidInput { message: "Git did not check out the recorded submodule commit. Refresh and inspect the submodule.".into() });
            }
            return Ok(SubmoduleActionResult {
                path: validated,
                name: Some(after.name),
                message: "Submodule initialized and checked out to recorded commit.".into(),
                warnings,
                parent_gitlink_changed: after.index_oid != after.actual_head_oid,
                new_actual_head_oid: after.actual_head_oid,
                new_index_oid: after.index_oid,
            });
        }
    }

    // Re-read after potential clone (or directly when already checked out).
    let (live_entry, live_snapshot, live_ctx, live_sub_dir) = compute_submodule_snapshot(
        runner,
        workdir,
        git_dir,
        &validated,
        parent_proxy_resolution,
        proxy_lookup,
    )
    .await?;
    if entry.is_checked_out {
        verify_snapshot(&live_snapshot, expected_snapshot)?;
    }
    let sub_dir = live_sub_dir.ok_or_else(|| GitError::InvalidInput {
        message: "Submodule working directory is unavailable.".into(),
    })?;
    if !live_entry.has_valid_git_repo {
        return Err(GitError::InvalidInput {
            message: live_entry
                .unavailable_reason
                .unwrap_or_else(|| "Submodule repository is not valid.".into()),
        });
    }

    let remote_name =
        resolve_submodule_default_remote(runner, &sub_dir, live_entry.current_branch.as_deref())
            .await
            .unwrap_or_else(|| "origin".to_string());

    match mode {
        SubmoduleUpdateMode::CheckoutRecorded => {
            let target_oid =
                live_entry
                    .index_oid
                    .clone()
                    .ok_or_else(|| GitError::InvalidInput {
                        message: "Parent index has no gitlink commit for this submodule.".into(),
                    })?;
            verify_submodule_clean_and_safe(
                runner,
                &live_entry,
                &sub_dir,
                false,
                live_entry.head_oid.as_deref(),
                Some(&target_oid),
            )
            .await?;

            if !commit_exists_locally(runner, &sub_dir, &target_oid).await {
                let effective_url =
                    get_submodule_remote_url(runner, &sub_dir, &remote_name).await?;
                let is_http = classify_remote_transport(&effective_url).is_http();
                let proxy_spec = build_submodule_proxy_command_spec(
                    &resolved_proxy,
                    &remote_name,
                    &effective_url,
                    is_http,
                )?;
                let fetch_args = vec![
                    "fetch".into(),
                    "--progress".into(),
                    "--".into(),
                    remote_name.clone(),
                ];
                progress(SubmoduleProgress {
                    repo_id: repo_id.to_string(),
                    path: Some(validated.clone()),
                    stage: "fetch".into(),
                    message: format!("Fetching {validated} from {remote_name}…"),
                    percent: None,
                    completed: 0,
                    total: 1,
                });
                let fetch_res = run_network_git_with_progress(
                    runner,
                    &sub_dir,
                    &proxy_spec,
                    &fetch_args,
                    timeout_duration,
                    cancel.clone(),
                    |msg, percent| {
                        progress(SubmoduleProgress {
                            repo_id: repo_id.to_string(),
                            path: Some(validated.clone()),
                            stage: "fetch".into(),
                            message: msg,
                            percent,
                            completed: 0,
                            total: 1,
                        });
                    },
                )
                .await?;
                if let Err((_kind, code, message, command, stderr)) = fetch_res {
                    if code == ErrorCode::Cancelled {
                        return Err(GitError::Cancelled);
                    }
                    return Err(GitError::CommandFailed {
                        code,
                        message,
                        command,
                        exit_code: None,
                        stderr,
                        retryable: true,
                    });
                }
                if !commit_exists_locally(runner, &sub_dir, &target_oid).await {
                    // Retry fetching the exact SHA (supported by servers with allowReachableSHA1InWant).
                    let sha_fetch = vec![
                        "fetch".into(),
                        "--progress".into(),
                        "--".into(),
                        remote_name.clone(),
                        target_oid.clone(),
                    ];
                    let sha_res = run_network_git_with_progress(
                        runner,
                        &sub_dir,
                        &proxy_spec,
                        &sha_fetch,
                        timeout_duration,
                        cancel.clone(),
                        |msg, percent| {
                            progress(SubmoduleProgress {
                                repo_id: repo_id.to_string(),
                                path: Some(validated.clone()),
                                stage: "fetch".into(),
                                message: msg,
                                percent,
                                completed: 0,
                                total: 1,
                            });
                        },
                    )
                    .await?;
                    if let Err((_kind, code, message, command, stderr)) = sha_res {
                        if code == ErrorCode::Cancelled {
                            return Err(GitError::Cancelled);
                        }
                        return Err(GitError::CommandFailed {
                            code,
                            message,
                            command,
                            exit_code: None,
                            stderr,
                            retryable: false,
                        });
                    }
                }
            }

            checkout_after_fetch(
                runner,
                workdir,
                git_dir,
                &validated,
                &sub_dir,
                &target_oid,
                &live_snapshot,
                parent_proxy_resolution,
                proxy_lookup,
            )
            .await?;
            let short = &target_oid[..target_oid.len().min(7)];
            Ok(SubmoduleActionResult {
                path: validated,
                name: Some(live_entry.name),
                message: format!("Checked out recorded commit {short}."),
                warnings,
                parent_gitlink_changed: false,
                new_actual_head_oid: Some(target_oid),
                new_index_oid: live_entry.index_oid,
            })
        }
        SubmoduleUpdateMode::Remote => {
            verify_submodule_clean_and_safe(
                runner,
                &live_entry,
                &sub_dir,
                false,
                live_entry.head_oid.as_deref(),
                None,
            )
            .await?;

            // Resolve branch semantics (explicit branch, `.` -> parent branch, or remote HEAD).
            let resolved_branch = match live_entry.configured_branch.as_deref() {
                Some(".") => {
                    let parent_branch = live_ctx.parent_head_branch.clone().ok_or_else(|| {
                        GitError::InvalidInput {
                            message: "Submodule uses branch = '.' which requires the parent repository to be on a named branch (not detached or unborn HEAD).".into(),
                        }
                    })?;
                    Some(parent_branch)
                }
                Some(b) => Some(validate_submodule_branch(b, false)?),
                None => None,
            };

            let effective_url = get_submodule_remote_url(runner, &sub_dir, &remote_name).await?;
            let is_http = classify_remote_transport(&effective_url).is_http();
            let proxy_spec = build_submodule_proxy_command_spec(
                &resolved_proxy,
                &remote_name,
                &effective_url,
                is_http,
            )?;

            progress(SubmoduleProgress {
                repo_id: repo_id.to_string(),
                path: Some(validated.clone()),
                stage: "fetch".into(),
                message: format!("Fetching latest commits for {validated} from {remote_name}…"),
                percent: None,
                completed: 0,
                total: 1,
            });
            let fetch_args = vec![
                "fetch".into(),
                "--progress".into(),
                "--".into(),
                remote_name.clone(),
            ];
            let fetch_res = run_network_git_with_progress(
                runner,
                &sub_dir,
                &proxy_spec,
                &fetch_args,
                timeout_duration,
                cancel,
                |msg, percent| {
                    progress(SubmoduleProgress {
                        repo_id: repo_id.to_string(),
                        path: Some(validated.clone()),
                        stage: "fetch".into(),
                        message: msg,
                        percent,
                        completed: 0,
                        total: 1,
                    });
                },
            )
            .await?;
            if let Err((_kind, code, message, command, stderr)) = fetch_res {
                if code == ErrorCode::Cancelled {
                    return Err(GitError::Cancelled);
                }
                return Err(GitError::CommandFailed {
                    code,
                    message,
                    command,
                    exit_code: None,
                    stderr,
                    retryable: true,
                });
            }

            let target_ref = match &resolved_branch {
                Some(branch) => format!("refs/remotes/{remote_name}/{branch}"),
                None => {
                    let sym = runner
                        .run_read(
                            &sub_dir,
                            &[
                                "symbolic-ref",
                                "--quiet",
                                &format!("refs/remotes/{remote_name}/HEAD"),
                            ],
                        )
                        .await;
                    match sym {
                        Ok(out) => String::from_utf8_lossy(&out.stdout).trim().to_string(),
                        Err(_) => {
                            return Err(GitError::InvalidInput {
                                message: format!(
                                    "No tracking branch is configured for '{validated}', and refs/remotes/{remote_name}/HEAD is not set. Configure a branch in .gitmodules or local config first."
                                ),
                            });
                        }
                    }
                }
            };

            let target_oid_out = runner
                .run_read(&sub_dir, &["rev-parse", "--verify", &target_ref])
                .await
                .map_err(|_| GitError::InvalidInput {
                    message: format!(
                        "Remote branch '{target_ref}' does not exist in submodule '{validated}'."
                    ),
                })?;
            let target_oid = String::from_utf8_lossy(&target_oid_out.stdout)
                .trim()
                .to_string();
            if target_oid.is_empty() {
                return Err(GitError::InvalidInput {
                    message: format!("Could not resolve commit for '{target_ref}'."),
                });
            }

            // Re-verify detached-commit reachability against the actual target OID.
            verify_submodule_clean_and_safe(
                runner,
                &live_entry,
                &sub_dir,
                false,
                live_entry.head_oid.as_deref(),
                Some(&target_oid),
            )
            .await?;

            let previous_head = live_entry.actual_head_oid.clone();
            checkout_after_fetch(
                runner,
                workdir,
                git_dir,
                &validated,
                &sub_dir,
                &target_oid,
                &live_snapshot,
                parent_proxy_resolution,
                proxy_lookup,
            )
            .await?;
            let short = &target_oid[..target_oid.len().min(7)];
            let ref_label = resolved_branch
                .as_deref()
                .map(|b| format!("{remote_name}/{b}"))
                .unwrap_or(target_ref);
            let parent_gitlink_changed =
                live_entry.index_oid.as_deref() != Some(target_oid.as_str());
            if parent_gitlink_changed && previous_head.as_deref() != Some(target_oid.as_str()) {
                warnings.push(
                    "Parent repository now shows an unstaged gitlink change. Review and stage/commit it manually if desired."
                        .into(),
                );
            }
            Ok(SubmoduleActionResult {
                path: validated,
                name: Some(live_entry.name),
                message: format!("Updated submodule to {ref_label} ({short})."),
                warnings,
                parent_gitlink_changed,
                new_actual_head_oid: Some(target_oid),
                new_index_oid: live_entry.index_oid,
            })
        }
    }
}

/// Synchronizes URLs from `.gitmodules` into `.git/config` (and optionally recursively).
/// Never writes proxy configuration or unrelated repository settings.
pub async fn sync_submodules(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    target_path: Option<&str>,
    recursive: bool,
) -> Result<SubmoduleBatchResult> {
    let mut visited = HashSet::new();
    let mut items = Vec::new();
    sync_recursive_inner(
        runner,
        workdir,
        git_dir,
        target_path,
        recursive,
        0,
        &mut visited,
        &mut items,
    )
    .await?;
    Ok(SubmoduleBatchResult::from_items("sync", items))
}

#[allow(clippy::too_many_arguments)]
fn sync_recursive_inner<'a>(
    runner: &'a GitCommandRunner,
    workdir: &'a Path,
    git_dir: &'a Path,
    target_path: Option<&'a str>,
    recursive: bool,
    depth: usize,
    visited: &'a mut HashSet<PathBuf>,
    items: &'a mut Vec<SubmoduleBatchItemResult>,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<()>> + Send + 'a>> {
    Box::pin(async move {
        if depth > MAX_SUBMODULE_DEPTH || items.len() >= MAX_SUBMODULE_BATCH_COUNT {
            return Ok(());
        }
        let canonical_git = fs::canonicalize(git_dir).unwrap_or_else(|_| git_dir.to_path_buf());
        if !visited.insert(canonical_git) {
            return Ok(());
        }
        let ctx = load_repo_submodule_context(runner, workdir, git_dir).await?;
        if ctx.gitmodules_conflicted {
            items.push(SubmoduleBatchItemResult {
                path: target_path.unwrap_or(".gitmodules").to_string(),
                name: None,
                depth,
                status: SubmoduleBatchStatus::Failed,
                message: "Cannot sync URLs while .gitmodules has unresolved conflicts.".into(),
                warnings: Vec::new(),
                error: None,
            });
            return Ok(());
        }

        let mut target_paths: Vec<(String, String)> = Vec::new();
        for gm in ctx.gitmodules.entries.values() {
            let Some(path) = gm.path.as_deref() else {
                continue;
            };
            if let Some(only) = target_path
                && path != only
            {
                continue;
            }
            target_paths.push((gm.name.clone(), path.to_string()));
        }
        if let Some(only) = target_path
            && target_paths.is_empty()
        {
            return Err(GitError::InvalidInput {
                message: format!("Submodule '{only}' is not declared in .gitmodules."),
            });
        }

        for (name, path) in target_paths {
            if items.len() >= MAX_SUBMODULE_BATCH_COUNT {
                break;
            }
            let validated = match validate_submodule_path(&path) {
                Ok(v) => v,
                Err(err) => {
                    items.push(SubmoduleBatchItemResult {
                        path,
                        name: Some(name),
                        depth,
                        status: SubmoduleBatchStatus::Skipped,
                        message: err.to_string(),
                        warnings: Vec::new(),
                        error: None,
                    });
                    continue;
                }
            };
            resolve_safe_submodule_dir(workdir, &validated)?;
            if !ctx.index_gitlinks.contains_key(&validated)
                || ctx.conflicted_paths.contains(&validated)
            {
                items.push(SubmoduleBatchItemResult {
                    path: validated,
                    name: Some(name),
                    depth,
                    status: SubmoduleBatchStatus::Skipped,
                    message: "Missing or conflicted gitlink.".into(),
                    warnings: Vec::new(),
                    error: None,
                });
                continue;
            }
            let gm = &ctx.gitmodules.entries[&name];
            if gm.has_invalid_utf8
                || gm
                    .url
                    .as_deref()
                    .is_none_or(super::path::is_disallowed_remote_helper)
            {
                items.push(SubmoduleBatchItemResult {
                    path: validated,
                    name: Some(name),
                    depth,
                    status: SubmoduleBatchStatus::Skipped,
                    message: "Unsupported submodule URL or configuration.".into(),
                    warnings: Vec::new(),
                    error: None,
                });
                continue;
            }
            let safe_path = safe_dot_relative_path(&validated);
            match runner
                .run_write(
                    workdir,
                    &["--literal-pathspecs", "submodule", "sync", "--", &safe_path],
                    None,
                )
                .await
            {
                Ok(_) => {
                    items.push(SubmoduleBatchItemResult {
                        path: validated.clone(),
                        name: Some(name),
                        depth,
                        status: SubmoduleBatchStatus::Succeeded,
                        message: "URL synchronized from .gitmodules.".into(),
                        warnings: Vec::new(),
                        error: None,
                    });
                }
                Err(err) => {
                    items.push(SubmoduleBatchItemResult {
                        path: validated.clone(),
                        name: Some(name),
                        depth,
                        status: SubmoduleBatchStatus::Failed,
                        message: redact_text(&err.to_serializable().message),
                        warnings: Vec::new(),
                        error: Some(err.to_serializable()),
                    });
                    continue;
                }
            }

            if recursive
                && let Ok(sub_dir) = resolve_safe_submodule_dir(workdir, &validated)
                && sub_dir.join(".git").exists()
            {
                let sub_common = canonical_common_dir(git_dir);
                if let Ok(sub_handle) = GixRepoHandle::discover(&sub_dir) {
                    let sub_git = sub_handle.git_dir().to_path_buf();
                    let can_sub = fs::canonicalize(&sub_git).unwrap_or_else(|_| sub_git.clone());
                    let can_parent =
                        fs::canonicalize(git_dir).unwrap_or_else(|_| git_dir.to_path_buf());
                    if can_sub != can_parent && can_sub != sub_common {
                        sync_recursive_inner(
                            runner,
                            &sub_dir,
                            &sub_git,
                            None,
                            true,
                            depth + 1,
                            visited,
                            items,
                        )
                        .await?;
                    }
                }
            }
        }
        Ok(())
    })
}

/// Runs controlled per-module initialization and/or update across a repository's submodules
/// (and optionally nested submodules). Never uses an uncontrolled `--recursive` Git command so
/// every module receives its own safety checks and proxy isolation.
#[allow(clippy::too_many_arguments)]
pub async fn batch_update_submodules(
    runner: &GitCommandRunner,
    repo_id: &str,
    root_workdir: &Path,
    root_git_dir: &Path,
    mode: SubmoduleUpdateMode,
    init: bool,
    recursive: bool,
    parent_proxy_resolution: &ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'_>,
    timeout_duration: Duration,
    cancel: Option<watch::Receiver<bool>>,
    mut progress: impl FnMut(SubmoduleProgress) + Send,
) -> Result<SubmoduleBatchResult> {
    let mut visited = HashSet::new();
    let mut items = Vec::new();
    batch_update_inner(
        runner,
        repo_id,
        root_workdir,
        root_workdir,
        root_git_dir,
        mode,
        init,
        recursive,
        0,
        parent_proxy_resolution,
        proxy_lookup,
        timeout_duration,
        &cancel,
        &mut visited,
        &mut items,
        &mut progress,
    )
    .await?;
    Ok(SubmoduleBatchResult::from_items(
        if mode == SubmoduleUpdateMode::Remote {
            "updateRemote"
        } else if init {
            "initAndUpdate"
        } else {
            "update"
        },
        items,
    ))
}

#[allow(clippy::too_many_arguments)]
fn batch_update_inner<'a>(
    runner: &'a GitCommandRunner,
    repo_id: &'a str,
    root_workdir: &'a Path,
    workdir: &'a Path,
    git_dir: &'a Path,
    mode: SubmoduleUpdateMode,
    init: bool,
    recursive: bool,
    depth: usize,
    parent_proxy_resolution: &'a ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'a>,
    timeout_duration: Duration,
    cancel: &'a Option<watch::Receiver<bool>>,
    visited: &'a mut HashSet<PathBuf>,
    items: &'a mut Vec<SubmoduleBatchItemResult>,
    progress: &'a mut (impl FnMut(SubmoduleProgress) + Send),
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<()>> + Send + 'a>> {
    Box::pin(async move {
        if depth > MAX_SUBMODULE_DEPTH || items.len() >= MAX_SUBMODULE_BATCH_COUNT {
            return Ok(());
        }
        let can_git = fs::canonicalize(git_dir).unwrap_or_else(|_| git_dir.to_path_buf());
        if !visited.insert(can_git) {
            return Ok(());
        }
        let entries = super::discover::list_submodules_in_dir(
            runner,
            workdir,
            git_dir,
            Vec::new(),
            parent_proxy_resolution,
            proxy_lookup,
        )
        .await?;
        let total = entries.len();
        let mut cancelled_flag = cancel.as_ref().is_some_and(|rx| *rx.borrow());

        for (idx, entry) in entries.into_iter().enumerate() {
            if items.len() >= MAX_SUBMODULE_BATCH_COUNT {
                break;
            }
            if cancelled_flag || cancel.as_ref().is_some_and(|rx| *rx.borrow()) {
                cancelled_flag = true;
                items.push(SubmoduleBatchItemResult {
                    path: entry.path,
                    name: Some(entry.name),
                    depth,
                    status: SubmoduleBatchStatus::Cancelled,
                    message: "Skipped because the batch operation was cancelled.".into(),
                    warnings: Vec::new(),
                    error: None,
                });
                continue;
            }

            let availability = match mode {
                SubmoduleUpdateMode::Remote => &entry.actions.update_to_remote,
                SubmoduleUpdateMode::CheckoutRecorded if init => &entry.actions.init_and_update,
                SubmoduleUpdateMode::CheckoutRecorded => &entry.actions.update,
            };
            if !availability.enabled {
                items.push(SubmoduleBatchItemResult {
                    path: entry.path,
                    name: Some(entry.name),
                    depth,
                    status: SubmoduleBatchStatus::Skipped,
                    message: availability
                        .reason
                        .clone()
                        .unwrap_or_else(|| "Skipped.".into()),
                    warnings: Vec::new(),
                    error: None,
                });
                continue;
            }

            let (_e, snap, _, _) = match compute_submodule_snapshot(
                runner,
                workdir,
                git_dir,
                &entry.path,
                parent_proxy_resolution,
                proxy_lookup,
            )
            .await
            {
                Ok(data) => data,
                Err(err) => {
                    items.push(SubmoduleBatchItemResult {
                        path: entry.path,
                        name: Some(entry.name),
                        depth,
                        status: SubmoduleBatchStatus::Failed,
                        message: redact_text(&err.to_serializable().message),
                        warnings: Vec::new(),
                        error: Some(err.to_serializable()),
                    });
                    continue;
                }
            };

            let display_path = if depth == 0 {
                entry.path.clone()
            } else {
                let rel = workdir
                    .strip_prefix(root_workdir)
                    .ok()
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_default();
                if rel.is_empty() {
                    entry.path.clone()
                } else {
                    format!("{rel}/{}", entry.path)
                }
            };

            let mut local_progress = |mut evt: SubmoduleProgress| {
                evt.repo_id = repo_id.to_string();
                evt.path = Some(display_path.clone());
                evt.completed = idx;
                evt.total = total;
                progress(evt);
            };

            match update_submodule(
                runner,
                repo_id,
                workdir,
                git_dir,
                &entry.path,
                mode,
                init,
                &snap,
                parent_proxy_resolution,
                proxy_lookup,
                timeout_duration,
                cancel.clone(),
                &mut local_progress,
            )
            .await
            {
                Ok(res) => {
                    items.push(SubmoduleBatchItemResult {
                        path: display_path,
                        name: res.name,
                        depth,
                        status: SubmoduleBatchStatus::Succeeded,
                        message: res.message,
                        warnings: res.warnings,
                        error: None,
                    });
                    if recursive
                        && let Ok(sub_dir) = resolve_safe_submodule_dir(workdir, &entry.path)
                        && sub_dir.join(".git").exists()
                        && let Ok(sub_handle) = GixRepoHandle::discover(&sub_dir)
                    {
                        let sub_git = sub_handle.git_dir().to_path_buf();
                        let sub_key = submodule_config_key(root_workdir, &entry.path);
                        let resolved_sub = resolve_submodule_proxy(
                            &proxy_lookup(&sub_key),
                            parent_proxy_resolution,
                        );
                        let next_parent = match resolved_sub.effective {
                            Ok(cfg) => ProxyConfigResolution::Valid(cfg),
                            Err(reason) => ProxyConfigResolution::Invalid { reason },
                        };
                        batch_update_inner(
                            runner,
                            repo_id,
                            root_workdir,
                            &sub_dir,
                            &sub_git,
                            mode,
                            init,
                            true,
                            depth + 1,
                            &next_parent,
                            proxy_lookup,
                            timeout_duration,
                            cancel,
                            visited,
                            items,
                            progress,
                        )
                        .await?;
                    }
                }
                Err(GitError::Cancelled) => {
                    cancelled_flag = true;
                    items.push(SubmoduleBatchItemResult {
                        path: display_path,
                        name: Some(entry.name),
                        depth,
                        status: SubmoduleBatchStatus::Cancelled,
                        message: "Operation cancelled.".into(),
                        warnings: Vec::new(),
                        error: None,
                    });
                }
                Err(err) => {
                    let ser = err.to_serializable();
                    items.push(SubmoduleBatchItemResult {
                        path: display_path,
                        name: Some(entry.name),
                        depth,
                        status: SubmoduleBatchStatus::Failed,
                        message: redact_text(&ser.message),
                        warnings: Vec::new(),
                        error: Some(ser),
                    });
                }
            }
        }
        Ok(())
    })
}

/// Adds a new submodule via `git submodule add`, keeping Git's native staging semantics
/// (`.gitmodules` + gitlink staged, NO auto-commit). Never deletes existing user files on failure.
#[allow(clippy::too_many_arguments)]
pub async fn add_submodule(
    runner: &GitCommandRunner,
    repo_id: &str,
    workdir: &Path,
    git_dir: &Path,
    request: &SubmoduleAddRequest,
    parent_proxy_resolution: &ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'_>,
    timeout_duration: Duration,
    cancel: Option<watch::Receiver<bool>>,
    mut progress: impl FnMut(SubmoduleProgress) + Send,
) -> Result<SubmoduleAddOutcome> {
    let url = validate_submodule_add_url(request.url.trim())?;
    let path = validate_submodule_path(request.path.trim())?;
    if path.starts_with('-') {
        return Err(GitError::InvalidInput {
            message: "Submodule paths starting with '-' at the repository root are not supported by `git submodule add` (Git parses the leading '-' as a flag). Place it inside a subdirectory such as 'libs/-name'.".into(),
        });
    }
    let name = match request
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => validate_submodule_name(raw)?,
        None => validate_submodule_name(&path)?,
    };
    let branch = match request
        .branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(validate_submodule_branch(raw, false)?),
        None => None,
    };

    let target_dir = resolve_safe_submodule_dir(workdir, &path)?;
    if target_dir.exists() {
        if target_dir.is_file() {
            return Err(GitError::InvalidInput {
                message: format!("A file already exists at '{path}'."),
            });
        }
        let non_empty = fs::read_dir(&target_dir)
            .map(|mut it| it.next().is_some())
            .unwrap_or(true);
        if non_empty {
            return Err(GitError::InvalidInput {
                message: format!(
                    "Directory '{path}' already exists and is not empty. Refusing to overwrite or adopt existing files."
                ),
            });
        }
    }

    let ctx = load_repo_submodule_context(runner, workdir, git_dir).await?;
    if ctx.gitmodules_conflicted {
        return Err(GitError::InvalidInput {
            message: "Resolve conflicts in .gitmodules before adding a submodule.".into(),
        });
    }
    if ctx.gitmodules_error.is_some() || check_gitmodules_unstaged(runner, workdir).await?.0 {
        return Err(GitError::InvalidInput {
            message: "Fix or stage existing .gitmodules edits before adding a submodule.".into(),
        });
    }
    if ctx
        .index_gitlinks
        .keys()
        .any(|tracked| Path::new(&path).starts_with(tracked))
        || ctx.head_gitlinks.contains_key(&path)
    {
        return Err(GitError::InvalidInput {
            message: format!("A submodule gitlink already exists at '{path}'."),
        });
    }
    if ctx.gitmodules.entries.contains_key(&name)
        || ctx
            .gitmodules
            .entries
            .values()
            .any(|e| e.path.as_deref() == Some(path.as_str()))
    {
        return Err(GitError::InvalidInput {
            message: format!(
                "A submodule with name '{name}' or path '{path}' is already declared in .gitmodules."
            ),
        });
    }

    // Check tracked regular files at exact path or ancestor.
    let safe_path = safe_dot_relative_path(&path);
    let tracked = runner
        .run_read(
            workdir,
            &["--literal-pathspecs", "ls-files", "-z", "--", &safe_path],
        )
        .await?;
    if !tracked.stdout.is_empty() {
        return Err(GitError::InvalidInput {
            message: format!("Path '{path}' is already tracked in this repository."),
        });
    }

    let effective_url = resolve_effective_transport_url(
        runner,
        workdir,
        &url,
        ctx.parent_default_remote_url.as_deref(),
    )
    .await?;
    let is_http = classify_remote_transport(&effective_url).is_http();
    let sub_config_key = submodule_config_key(workdir, &path);
    let resolved_proxy =
        resolve_submodule_proxy(&proxy_lookup(&sub_config_key), parent_proxy_resolution);
    let proxy_spec =
        build_submodule_proxy_command_spec(&resolved_proxy, "origin", &effective_url, is_http)?;

    let mut args = vec!["submodule".to_string(), "add".to_string()];
    if request
        .name
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty())
    {
        args.push("--name".into());
        args.push(name.clone());
    }
    if let Some(b) = &branch {
        args.push("-b".into());
        args.push(b.clone());
    }
    args.push("--".into());
    args.push(url.clone());
    args.push(safe_path.clone());

    let redacted_target = display_submodule_url(&url);
    progress(SubmoduleProgress {
        repo_id: repo_id.to_string(),
        path: Some(path.clone()),
        stage: "add".into(),
        message: format!("Adding submodule {path} from {redacted_target}…"),
        percent: None,
        completed: 0,
        total: 1,
    });

    let res = run_network_git_with_progress(
        runner,
        workdir,
        &proxy_spec,
        &args,
        timeout_duration,
        cancel,
        |msg, percent| {
            progress(SubmoduleProgress {
                repo_id: repo_id.to_string(),
                path: Some(path.clone()),
                stage: "add".into(),
                message: msg,
                percent,
                completed: 0,
                total: 1,
            });
        },
    )
    .await?;

    match res {
        Ok(()) => Ok(SubmoduleAddOutcome {
            ok: true,
            path,
            name,
            message: "Submodule added. .gitmodules and the new gitlink are staged (not committed)."
                .into(),
            recovery_hints: Vec::new(),
            error_kind: None,
            error: None,
        }),
        Err((kind, code, message, command, stderr)) => {
            let mut recovery_hints = Vec::new();
            let dir_leftover = target_dir.exists();
            let module_dir = canonical_common_dir(git_dir).join("modules").join(&name);
            let gm_after = load_repo_submodule_context(runner, workdir, git_dir)
                .await
                .ok();
            let gm_has_entry = gm_after
                .as_ref()
                .is_some_and(|c| c.gitmodules.entries.contains_key(&name));
            if dir_leftover {
                recovery_hints.push(format!(
                    "Directory '{path}' exists on disk and was NOT deleted automatically. Inspect it before retrying."
                ));
            }
            if module_dir.exists() {
                recovery_hints.push(format!(
                    "Git module metadata exists at '.git/modules/{name}' and was preserved."
                ));
            }
            if gm_has_entry {
                recovery_hints.push(format!(
                    ".gitmodules contains an entry for '{name}'. Review `git status` and `.gitmodules` before retrying."
                ));
            }
            if recovery_hints.is_empty() {
                recovery_hints.push(
                    "Check the URL, network proxy settings, and credentials, then retry.".into(),
                );
            }
            let err = if code == ErrorCode::Cancelled {
                GitError::Cancelled
            } else {
                GitError::CommandFailed {
                    code,
                    message: redact_text(&message),
                    command,
                    exit_code: None,
                    stderr,
                    retryable: true,
                }
            };
            Ok(SubmoduleAddOutcome {
                ok: false,
                path,
                name,
                message: redact_text(&message),
                recovery_hints,
                error_kind: Some(kind),
                error: Some(err.to_serializable()),
            })
        }
    }
}

/// Safely deinitializes a submodule (`git submodule deinit -- <path>`, NEVER `--force`).
/// Keeps `.gitmodules` and the parent gitlink intact.
pub async fn deinit_submodule(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    path: &str,
    expected_snapshot: &SubmoduleSnapshot,
    parent_proxy_resolution: &ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'_>,
) -> Result<SubmoduleActionResult> {
    let validated = validate_submodule_path(path)?;
    let _ = resolve_safe_submodule_dir(workdir, &validated)?;
    let (entry, current_snapshot, ctx, sub_dir_opt) = compute_submodule_snapshot(
        runner,
        workdir,
        git_dir,
        &validated,
        parent_proxy_resolution,
        proxy_lookup,
    )
    .await?;
    verify_snapshot(&current_snapshot, expected_snapshot)?;
    if let Some(reason) = &entry.unavailable_reason {
        return Err(GitError::InvalidInput {
            message: reason.clone(),
        });
    }
    if ctx.gitmodules_conflicted || ctx.gitmodules_error.is_some() || ctx.parent_operation.is_some()
    {
        return Err(GitError::InvalidInput {
            message: "Resolve parent operations and .gitmodules errors before removing a worktree."
                .into(),
        });
    }
    if entry.has_valid_git_repo
        && let Some(dir) = &sub_dir_opt
    {
        super::discover::verify_removal_contents(runner, dir).await?;
    }

    if !entry.is_initialized && !entry.is_checked_out {
        return Err(GitError::InvalidInput {
            message: "Submodule is already uninitialized.".into(),
        });
    }
    if let Some(sub_dir) = &sub_dir_opt
        && entry.has_valid_git_repo
    {
        verify_submodule_clean_and_safe(
            runner,
            &entry,
            sub_dir,
            false,
            entry.head_oid.as_deref(),
            None,
        )
        .await?;
    } else if !entry.actions.deinit.enabled {
        return Err(GitError::InvalidInput {
            message: entry
                .actions
                .deinit
                .reason
                .unwrap_or_else(|| "Submodule cannot be deinitialized safely.".into()),
        });
    }

    let safe_path = safe_dot_relative_path(&validated);
    runner
        .run_write(
            workdir,
            &[
                "--literal-pathspecs",
                "submodule",
                "deinit",
                "--",
                &safe_path,
            ],
            None,
        )
        .await?;
    Ok(SubmoduleActionResult {
        path: validated,
        name: Some(entry.name),
        message:
            "Submodule deinitialized. Its .gitmodules declaration and parent gitlink remain intact."
                .into(),
        warnings: vec![
            "Repository data inside .git/modules was preserved so you can re-initialize later."
                .into(),
        ],
        parent_gitlink_changed: false,
        new_actual_head_oid: None,
        new_index_oid: entry.index_oid,
    })
}

/// Safely removes a submodule from the parent repository without `--force`,
/// without auto-committing, without deleting `.git/modules/<name>`, and while
/// protecting dirty worktrees, local unique commits, and unrelated `.gitmodules` edits.
pub async fn remove_submodule(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    path: &str,
    expected_snapshot: &SubmoduleSnapshot,
    parent_proxy_resolution: &ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'_>,
) -> Result<SubmoduleActionResult> {
    let validated = validate_submodule_path(path)?;
    let _ = resolve_safe_submodule_dir(workdir, &validated)?;
    let (entry, current_snapshot, ctx, sub_dir_opt) = compute_submodule_snapshot(
        runner,
        workdir,
        git_dir,
        &validated,
        parent_proxy_resolution,
        proxy_lookup,
    )
    .await?;
    verify_snapshot(&current_snapshot, expected_snapshot)?;
    if let Some(reason) = &entry.unavailable_reason {
        return Err(GitError::InvalidInput {
            message: reason.clone(),
        });
    }
    if ctx.gitmodules_conflicted || ctx.gitmodules_error.is_some() || ctx.parent_operation.is_some()
    {
        return Err(GitError::InvalidInput {
            message: "Resolve parent operations and .gitmodules errors before removing a worktree."
                .into(),
        });
    }
    if entry.has_valid_git_repo
        && let Some(dir) = &sub_dir_opt
    {
        super::discover::verify_removal_contents(runner, dir).await?;
    }

    let (gm_unstaged, gm_conflict) = check_gitmodules_unstaged(runner, workdir).await?;
    if gm_conflict {
        return Err(GitError::InvalidInput {
            message: "Resolve conflicts in .gitmodules before removing a submodule.".into(),
        });
    }
    if gm_unstaged && entry.has_gitmodules_entry {
        return Err(GitError::InvalidInput {
            message: "Stage or stash existing uncommitted edits to .gitmodules before removing a submodule so your edits are preserved."
                .into(),
        });
    }
    if entry.has_valid_git_repo
        && let Some(sub_dir) = &sub_dir_opt
    {
        verify_submodule_clean_and_safe(
            runner,
            &entry,
            sub_dir,
            true,
            entry.head_oid.as_deref(),
            None,
        )
        .await?;
    } else if entry.has_parent_gitlink_conflict {
        return Err(GitError::InvalidInput {
            message:
                "Resolve the parent repository gitlink conflict before removing this submodule."
                    .into(),
        });
    }

    let safe_path = safe_dot_relative_path(&validated);
    if entry.has_index_gitlink {
        runner
            .run_write(
                workdir,
                &["--literal-pathspecs", "rm", "--", &safe_path],
                None,
            )
            .await?;
    } else if entry.has_gitmodules_entry {
        if !is_safe_config_submodule_name(&entry.name) {
            return Err(GitError::InvalidInput {
                message: "Submodule name cannot be safely passed to git config --remove-section."
                    .into(),
            });
        }
        let section = format!("submodule.{}", entry.name);
        runner
            .run_write(
                workdir,
                &[
                    "config",
                    "--file",
                    ".gitmodules",
                    "--remove-section",
                    &section,
                ],
                None,
            )
            .await?;
        runner
            .run_write(
                workdir,
                &["--literal-pathspecs", "add", "--", ".gitmodules"],
                None,
            )
            .await?;
    } else {
        return Err(GitError::InvalidInput {
            message: "Nothing to remove for this submodule.".into(),
        });
    }

    Ok(SubmoduleActionResult {
        path: validated,
        name: Some(entry.name),
        message: "Submodule removed from index and .gitmodules (not committed).".into(),
        warnings: vec![
            "Existing repository data under .git/modules was NOT deleted automatically.".into(),
        ],
        parent_gitlink_changed: true,
        new_actual_head_oid: None,
        new_index_oid: None,
    })
}
