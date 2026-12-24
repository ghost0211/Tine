use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use std::time::Duration;

use sha2::{Digest, Sha256};
use tokio::sync::watch;

use crate::cli::network::resolve_fetch_url;
use crate::cli::proxy::ProxyConfigResolution;
use crate::cli::{GitCommandRunner, validate_non_flag_arg};
use crate::error::{GitError, Result};
use crate::lfs::attributes::{inspect_root_gitattributes, validate_safe_repo_file};
use crate::lfs::capability::{LfsVersionProbe, inspect_lfs_env, run_git_lfs_raw};
use crate::lfs::discover::list_lfs_files;
use crate::lfs::network::{
    build_lfs_proxy_command_spec, classify_lfs_error, describe_lfs_proxy_info, ensure_lfs_remote,
    resolve_lfs_endpoint, run_lfs_transfer_command,
};
use crate::lfs::pointer::{inspect_pointer_file, local_object_cache_size};
use crate::lfs::types::{
    LfsCheckoutMode, LfsEnvironment, LfsErrorKind, LfsFileStatus, LfsFileTransferError,
    LfsHookState, LfsInitPreview, LfsInitResult, LfsPointerStatus, LfsProgress, LfsPullPreview,
    LfsTransferOutcome, LfsTransferStage,
};
use crate::read::GixRepoHandle;

const MANUAL_HOOK_INSTRUCTIONS: &str = "\
Add the following lines to your pre-push hook (or run `git lfs install --manual` in a terminal):\n\
command -v git-lfs >/dev/null 2>&1 || { echo >&2 \"This repository is configured for Git LFS but 'git-lfs' was not found on your path.\"; exit 2; }\n\
git lfs pre-push \"$@\"";

/// Escapes a literal repository-relative path for gitignore(5) pattern matching
/// used by `git lfs checkout` and `git lfs fetch -I`.
///
/// Always prepends `/` so root-level paths (e.g. `a.bin`) and nested paths
/// (e.g. `sub/a.bin`) are anchored to the repository root and cannot match
/// same-named files deeper in subdirectories.
pub fn escape_lfs_glob_pattern(path: &str) -> String {
    let trimmed = path.strip_prefix('/').unwrap_or(path);
    let mut out = String::with_capacity(trimmed.len() + 9);
    out.push('/');
    for ch in trimmed.chars() {
        match ch {
            '\\' | '*' | '?' | '[' | ']' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

/// Builds a preview of repository-local Git LFS initialization without mutating anything.
pub fn preview_init_local(
    common_dir: &Path,
    env: &LfsEnvironment,
    skip_hooks: bool,
) -> LfsInitPreview {
    let config_file_path = Some(common_dir.join("config").to_string_lossy().into_owned());
    let mut existing_filter_summary = Vec::new();
    if let Some(c) = &env.filter_clean {
        existing_filter_summary.push(format!("filter.lfs.clean = {c}"));
    }
    if let Some(s) = &env.filter_smudge {
        existing_filter_summary.push(format!("filter.lfs.smudge = {s}"));
    }
    if let Some(p) = &env.filter_process {
        existing_filter_summary.push(format!("filter.lfs.process = {p}"));
    }
    if let Some(r) = env.filter_required {
        existing_filter_summary.push(format!("filter.lfs.required = {r}"));
    }

    let mut warnings = Vec::new();
    if env.is_linked_worktree {
        warnings.push(
            "This is a linked worktree; local Git config and hooks are shared with the main repository and sibling worktrees."
                .into(),
        );
    }
    if env.hooks_path_is_shared && !skip_hooks {
        warnings.push(
            "core.hooksPath points outside this repository and may be shared across multiple repositories."
                .into(),
        );
    }
    if skip_hooks {
        warnings.push(
            "Hooks will be skipped (--skip-repo). Configure the pre-push hook manually before pushing LFS objects."
                .into(),
        );
    }

    let (allowed, block_reason) = if skip_hooks {
        if env.can_init_config_only {
            (true, None)
        } else if !env.installed {
            (false, Some("Git LFS is not installed.".into()))
        } else if !env.supported {
            (
                false,
                Some("Installed Git LFS version is unsupported.".into()),
            )
        } else if env.is_read_only_config {
            (
                false,
                Some("Repository Git configuration is read-only.".into()),
            )
        } else {
            (
                false,
                Some("Config-only initialization is unavailable.".into()),
            )
        }
    } else {
        (env.can_auto_init_local, env.auto_init_block_reason.clone())
    };

    let manual_instructions = if skip_hooks
        || (!allowed
            && matches!(
                env.hook_state,
                LfsHookState::CustomHook | LfsHookState::SharedHooksDir | LfsHookState::Unreadable
            )) {
        Some(MANUAL_HOOK_INSTRUCTIONS.to_string())
    } else {
        None
    };

    let command_preview = if skip_hooks {
        "git lfs install --local --skip-repo".into()
    } else {
        "git lfs install --local".into()
    };

    LfsInitPreview {
        skip_hooks,
        config_scope_description: if env.is_linked_worktree {
            "Shared repository local config (.git/config)".into()
        } else {
            "Repository local config (.git/config)".into()
        },
        config_file_path,
        existing_filter_summary,
        effective_hooks_dir: env.effective_hooks_dir.clone(),
        pre_push_hook_path: env.pre_push_hook_path.clone(),
        hook_state: env.hook_state,
        affects_shared_worktrees: env.is_linked_worktree,
        shared_hooks_dir: env.hooks_path_is_shared,
        allowed,
        block_reason,
        warnings,
        manual_instructions,
        command_preview,
    }
}

/// Safely initializes Git LFS in the repository local configuration only.
/// Never passes `--force`, never modifies global config, and never overwrites custom hooks.
#[allow(clippy::too_many_arguments)]
pub async fn init_lfs_local(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    repo_path: &Path,
    git_dir: &Path,
    common_dir: &Path,
    is_bare: bool,
    is_unborn: bool,
    is_linked_worktree: bool,
    version_probe: LfsVersionProbe,
    skip_hooks: bool,
    expected_hook_state: LfsHookState,
) -> Result<LfsInitResult> {
    let before = inspect_lfs_env(
        runner,
        handle,
        repo_path,
        git_dir,
        common_dir,
        is_bare,
        is_unborn,
        is_linked_worktree,
        version_probe.clone(),
    )
    .await?;
    if before.hook_state != expected_hook_state {
        return Err(GitError::StaleSnapshot {
            message: "The repository pre-push hook state changed since the preview was opened. Refresh and review initialization again.".into(),
        });
    }
    let preview = preview_init_local(common_dir, &before, skip_hooks);
    if !preview.allowed {
        return Err(GitError::InvalidInput {
            message: preview.block_reason.unwrap_or_else(|| {
                "Git LFS cannot be initialized automatically in this repository.".into()
            }),
        });
    }

    let args: Vec<&str> = if skip_hooks {
        vec!["install", "--local", "--skip-repo"]
    } else {
        vec!["install", "--local"]
    };
    let exec_result = run_git_lfs_raw(runner, repo_path, &args, Duration::from_secs(20)).await;
    let after = inspect_lfs_env(
        runner,
        handle,
        repo_path,
        git_dir,
        common_dir,
        is_bare,
        is_unborn,
        is_linked_worktree,
        version_probe,
    )
    .await?;

    match exec_result {
        Ok((Some(0), _stdout, stderr)) => {
            let mut warnings = preview.warnings;
            if !stderr.trim().is_empty() {
                warnings.push(stderr.trim().to_string());
            }
            Ok(LfsInitResult {
                ok: true,
                partial_config_written: false,
                hook_skipped: skip_hooks,
                message: if skip_hooks {
                    "Configured Git LFS filters locally (hooks skipped).".into()
                } else {
                    "Git LFS initialized locally for this repository.".into()
                },
                manual_instructions: if skip_hooks {
                    Some(MANUAL_HOOK_INSTRUCTIONS.to_string())
                } else {
                    None
                },
                warnings,
                environment: after,
            })
        }
        Ok((code, _stdout, stderr)) => {
            let partial = after.filter_configured && !before.filter_configured;
            let mut msg = format!(
                "Git LFS initialization exited with {code:?}: {}",
                stderr.trim()
            );
            if partial {
                msg.push_str(
                    " Local filter settings were written to .git/config, but hook installation did not complete.",
                );
            }
            Ok(LfsInitResult {
                ok: false,
                partial_config_written: partial,
                hook_skipped: skip_hooks,
                message: msg,
                manual_instructions: Some(MANUAL_HOOK_INSTRUCTIONS.to_string()),
                warnings: preview.warnings,
                environment: after,
            })
        }
        Err(err) => Ok(LfsInitResult {
            ok: false,
            partial_config_written: after.filter_configured && !before.filter_configured,
            hook_skipped: skip_hooks,
            message: format!("Failed to invoke `git lfs install`: {err}"),
            manual_instructions: Some(MANUAL_HOOK_INSTRUCTIONS.to_string()),
            warnings: preview.warnings,
            environment: after,
        }),
    }
}

fn detect_in_progress_operation(git_dir: &Path) -> Option<String> {
    if git_dir.join("rebase-merge").is_dir() || git_dir.join("rebase-apply").is_dir() {
        Some("rebase".into())
    } else if git_dir.join("MERGE_HEAD").is_file() {
        Some("merge".into())
    } else if git_dir.join("CHERRY_PICK_HEAD").is_file() {
        Some("cherry-pick".into())
    } else if git_dir.join("REVERT_HEAD").is_file() {
        Some("revert".into())
    } else if git_dir.join("sequencer").join("todo").is_file() {
        Some("sequencer operation".into())
    } else {
        None
    }
}

#[allow(clippy::too_many_arguments)]
fn compute_pull_or_checkout_snapshot_id(
    common_dir: &Path,
    git_dir: &Path,
    head_oid: Option<&str>,
    head_branch: Option<&str>,
    root_attrs_hash: Option<&str>,
    operation: Option<&str>,
    mode: &str,
    eligible: &[String],
    protected_modified: &[String],
    protected_deleted: &[String],
    file_states: &[(String, String, u64, Option<String>, bool)],
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"lfs-action-v1\0");
    hasher.update(mode.as_bytes());
    hasher.update(b"\0");
    hasher.update(common_dir.to_string_lossy().as_bytes());
    hasher.update(b"\0");
    hasher.update(git_dir.to_string_lossy().as_bytes());
    hasher.update(b"\0");
    hasher.update(head_oid.unwrap_or("unborn").as_bytes());
    hasher.update(b"\0");
    hasher.update(head_branch.unwrap_or("detached").as_bytes());
    hasher.update(b"\0");
    hasher.update(root_attrs_hash.unwrap_or("none").as_bytes());
    hasher.update(b"\0");
    hasher.update(operation.unwrap_or("none").as_bytes());
    hasher.update(b"\0");
    for list in [eligible, protected_modified, protected_deleted] {
        for p in list {
            hasher.update(p.as_bytes());
            hasher.update(b"\x1f");
        }
        hasher.update(b"\0");
    }
    for (p, kind, size, ptr_oid, cached) in file_states {
        hasher.update(p.as_bytes());
        hasher.update(b":");
        hasher.update(kind.as_bytes());
        hasher.update(b":");
        hasher.update(size.to_string().as_bytes());
        hasher.update(b":");
        hasher.update(ptr_oid.as_deref().unwrap_or("").as_bytes());
        hasher.update(if *cached { b":1\n" } else { b":0\n" });
    }
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn validate_lfs_reference(reference: &str) -> Result<()> {
    validate_non_flag_arg(reference, "ref")?;
    if reference.chars().any(char::is_control) {
        return Err(GitError::InvalidInput {
            message: "Reference contains disallowed control characters.".into(),
        });
    }
    if reference == "--all" || reference.starts_with('-') {
        return Err(GitError::InvalidInput {
            message: "Disallowed option passed as reference.".into(),
        });
    }
    Ok(())
}

/// Validates and builds `-I` include argument for selective `git lfs fetch`.
/// Rejects paths containing commas because Git LFS `-I` splits patterns on `,`.
fn build_fetch_include_arg(paths: &[String]) -> Result<Option<String>> {
    if paths.is_empty() {
        return Ok(None);
    }
    let mut escaped = Vec::with_capacity(paths.len());
    for p in paths {
        if p.contains(',') {
            return Err(GitError::InvalidInput {
                message: format!(
                    "Cannot selectively fetch '{p}' because Git LFS include patterns (-I) use ',' as a separator. Use Fetch for the full ref instead."
                ),
            });
        }
        crate::cli::diff::validate_repo_relative_path(p)?;
        escaped.push(escape_lfs_glob_pattern(p));
    }
    Ok(Some(escaped.join(",")))
}

/// Executes `git lfs fetch <remote> [<ref>]` without modifying the working tree.
#[allow(clippy::too_many_arguments)]
pub async fn lfs_fetch(
    runner: &GitCommandRunner,
    repo_path: &Path,
    env: &LfsEnvironment,
    proxy_resolution: &ProxyConfigResolution,
    remote: &str,
    reference: Option<&str>,
    include_paths: &[String],
    task_id: &str,
    stall_timeout: Duration,
    cancel: Option<watch::Receiver<bool>>,
    mut report: impl FnMut(LfsProgress) + Send,
) -> Result<LfsTransferOutcome> {
    if !env.installed {
        return Err(GitError::CommandFailed {
            code: crate::error::ErrorCode::GitLfsNotInstalled,
            message: "Git LFS is not installed.".into(),
            command: "git lfs fetch".into(),
            exit_code: None,
            stderr: String::new(),
            retryable: false,
        });
    }
    if !env.supported {
        return Err(GitError::CommandFailed {
            code: crate::error::ErrorCode::GitLfsUnsupportedVersion,
            message: format!(
                "Installed Git LFS version is older than {}.",
                env.min_supported
            ),
            command: "git lfs fetch".into(),
            exit_code: None,
            stderr: String::new(),
            retryable: false,
        });
    }
    ensure_lfs_remote(runner, repo_path, remote).await?;
    if let Some(r) = reference {
        validate_lfs_reference(r)?;
    }

    let include_csv = build_fetch_include_arg(include_paths)?;
    let git_url = resolve_fetch_url(runner, repo_path, remote).await.ok();
    let (lfs_url, _, _) = resolve_lfs_endpoint(runner, repo_path, remote).await;
    let (proxy_spec, _transport) = build_lfs_proxy_command_spec(
        proxy_resolution,
        remote,
        git_url.as_deref(),
        lfs_url.as_deref(),
    )?;

    let mut args = vec!["fetch".to_string()];
    if let Some(csv) = include_csv {
        args.push("-I".to_string());
        args.push(csv);
    }
    args.push("--".to_string());
    args.push(remote.to_string());
    if let Some(r) = reference {
        args.push(r.to_string());
    }

    let res = run_lfs_transfer_command(
        runner,
        repo_path,
        &proxy_spec,
        &args,
        None,
        task_id,
        LfsTransferStage::Fetching,
        stall_timeout,
        cancel,
        &mut report,
    )
    .await?;

    if res.cancelled {
        report(LfsProgress {
            task_id: task_id.to_string(),
            stage: LfsTransferStage::Cancelled,
            message: "Git LFS fetch cancelled. Any already completed objects remain cached.".into(),
            files_done: None,
            files_total: None,
            bytes_done: None,
            bytes_total: None,
            speed_bytes_per_sec: None,
            percent: None,
        });
        return Ok(LfsTransferOutcome {
            succeeded: false,
            partial: false,
            cancelled: true,
            files_requested: include_paths.len(),
            files_succeeded: 0,
            files_failed: 0,
            files_still_pointer: 0,
            files_skipped: 0,
            still_pointer_paths: Vec::new(),
            skipped_paths: Vec::new(),
            per_file_errors: Vec::new(),
            warnings: vec!["Completed objects remain intact in the local LFS cache.".into()],
            message: "Git LFS fetch cancelled.".into(),
            error_kind: Some(LfsErrorKind::TransferCancelled),
        });
    }

    if !res.success {
        let (kind, _code, msg) = classify_lfs_error(&res.stderr, res.timed_out, false);
        report(LfsProgress {
            task_id: task_id.to_string(),
            stage: LfsTransferStage::Failed,
            message: msg.clone(),
            files_done: None,
            files_total: None,
            bytes_done: None,
            bytes_total: None,
            speed_bytes_per_sec: None,
            percent: None,
        });
        return Ok(LfsTransferOutcome {
            succeeded: false,
            partial: false,
            cancelled: false,
            files_requested: include_paths.len(),
            files_succeeded: 0,
            files_failed: include_paths.len().max(1),
            files_still_pointer: 0,
            files_skipped: 0,
            still_pointer_paths: Vec::new(),
            skipped_paths: Vec::new(),
            per_file_errors: Vec::new(),
            warnings: Vec::new(),
            message: msg,
            error_kind: Some(kind),
        });
    }

    report(LfsProgress {
        task_id: task_id.to_string(),
        stage: LfsTransferStage::Completed,
        message: "Git LFS fetch completed.".into(),
        files_done: None,
        files_total: None,
        bytes_done: None,
        bytes_total: None,
        speed_bytes_per_sec: None,
        percent: Some(100),
    });
    Ok(LfsTransferOutcome {
        succeeded: true,
        partial: false,
        cancelled: false,
        files_requested: include_paths.len(),
        files_succeeded: include_paths.len(),
        files_failed: 0,
        files_still_pointer: 0,
        files_skipped: 0,
        still_pointer_paths: Vec::new(),
        skipped_paths: Vec::new(),
        per_file_errors: Vec::new(),
        warnings: Vec::new(),
        message: "Git LFS fetch completed without modifying the working tree.".into(),
        error_kind: None,
    })
}

/// Explicitly downloads a single historical commit's LFS object into the local cache
/// without touching the working tree.
#[allow(clippy::too_many_arguments)]
pub async fn fetch_historical_lfs_object(
    runner: &GitCommandRunner,
    repo_path: &Path,
    env: &LfsEnvironment,
    proxy_resolution: &ProxyConfigResolution,
    remote: &str,
    commit_oid: &str,
    path: &str,
    expected_oid: &str,
    task_id: &str,
    stall_timeout: Duration,
    cancel: Option<watch::Receiver<bool>>,
    report: impl FnMut(LfsProgress) + Send,
) -> Result<LfsTransferOutcome> {
    crate::cli::diff::validate_oid(commit_oid)?;
    crate::cli::diff::validate_repo_relative_path(path)?;
    let mut outcome = lfs_fetch(
        runner,
        repo_path,
        env,
        proxy_resolution,
        remote,
        Some(commit_oid),
        &[path.to_string()],
        task_id,
        stall_timeout,
        cancel,
        report,
    )
    .await?;
    if outcome.succeeded
        && let Some(media_dir) = env.local_media_dir.as_deref()
        && local_object_cache_size(Path::new(media_dir), "sha256", expected_oid).is_none()
    {
        outcome.succeeded = false;
        outcome.partial = true;
        outcome.files_succeeded = 0;
        outcome.files_failed = 1;
        outcome.error_kind = Some(LfsErrorKind::ObjectMissing);
        outcome.message =
            "Fetch completed, but the requested LFS object is still missing from the local cache."
                .into();
    }
    Ok(outcome)
}

/// Previews a safe Pull (or Checkout) operation and computes a stale-snapshot hash.
#[allow(clippy::too_many_arguments)]
pub async fn preview_lfs_pull_or_checkout(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    repo_path: &Path,
    workdir: Option<&Path>,
    git_dir: &Path,
    common_dir: &Path,
    env: &LfsEnvironment,
    proxy_resolution: &ProxyConfigResolution,
    remote: &str,
    reference: Option<&str>,
    selected_paths: Option<&[String]>,
    mode_label: &str,
) -> Result<LfsPullPreview> {
    let summary = list_lfs_files(runner, handle, repo_path, workdir, common_dir, env).await?;
    let selected_set: Option<BTreeSet<&str>> =
        selected_paths.map(|list| list.iter().map(String::as_str).collect());

    let mut eligible_paths = Vec::new();
    let mut protected_modified_paths = Vec::new();
    let mut protected_deleted_paths = Vec::new();
    let mut missing_cache_paths = Vec::new();
    let mut file_states = Vec::new();
    let mut has_conflicts = false;

    for file in &summary.files {
        if let Some(ref set) = selected_set
            && !set.contains(file.path.as_str())
        {
            continue;
        }
        if file.is_conflicted {
            has_conflicts = true;
        }
        if file.is_modified {
            protected_modified_paths.push(file.path.clone());
        } else if file.is_deleted {
            protected_deleted_paths.push(file.path.clone());
        } else if file.worktree_is_pointer && !file.has_invalid_pointer && !file.is_untracked {
            eligible_paths.push(file.path.clone());
            if file.downloaded != Some(true) {
                missing_cache_paths.push(file.path.clone());
            }
        }
        let kind = if file.is_deleted {
            "deleted"
        } else if file.is_modified {
            "modified"
        } else if file.worktree_is_pointer {
            "pointer"
        } else if file.worktree_exists {
            "file"
        } else {
            "missing"
        };
        file_states.push((
            file.path.clone(),
            kind.to_string(),
            file.worktree_size.unwrap_or(0),
            file.oid.clone(),
            file.downloaded == Some(true),
        ));
    }

    // Also detect any repository-wide conflict or in-progress operation.
    let operation_in_progress = detect_in_progress_operation(git_dir);
    if !has_conflicts
        && let Ok(out) = runner.run_read(repo_path, &["ls-files", "-u", "-z"]).await
        && !out.stdout.is_empty()
    {
        has_conflicts = true;
    }

    let (endpoint_raw, transport, _) = resolve_lfs_endpoint(runner, repo_path, remote).await;
    let proxy_info = describe_lfs_proxy_info(proxy_resolution, endpoint_raw.as_deref(), transport);

    let repo_info = handle.repo_info()?;
    let root_attrs_hash = if let Some(wd) = workdir {
        inspect_root_gitattributes(runner, wd)
            .await
            .ok()
            .and_then(|r| r.hash)
    } else {
        None
    };

    let snapshot_id = compute_pull_or_checkout_snapshot_id(
        common_dir,
        git_dir,
        repo_info.head_oid.as_deref(),
        repo_info.head_branch.as_deref(),
        root_attrs_hash.as_deref(),
        operation_in_progress.as_deref(),
        mode_label,
        &eligible_paths,
        &protected_modified_paths,
        &protected_deleted_paths,
        &file_states,
    );

    let mut warnings = Vec::new();
    if !protected_modified_paths.is_empty() {
        warnings.push(format!(
            "{} modified LFS file(s) will be skipped to protect local edits.",
            protected_modified_paths.len()
        ));
    }
    if !protected_deleted_paths.is_empty() {
        warnings.push(format!(
            "{} deleted LFS file(s) will not be restored.",
            protected_deleted_paths.len()
        ));
    }
    if let Some(lim) = &proxy_info.limitation {
        warnings.push(lim.clone());
    }

    let (allowed, block_reason) = if !env.installed {
        (false, Some("Git LFS is not installed.".into()))
    } else if !env.supported {
        (
            false,
            Some("Installed Git LFS version is unsupported.".into()),
        )
    } else if workdir.is_none() {
        (
            false,
            Some("Bare repositories have no working tree to check out.".into()),
        )
    } else if has_conflicts {
        (
            false,
            Some("Resolve merge conflicts before running LFS Pull or Checkout.".into()),
        )
    } else if let Some(ref op) = operation_in_progress {
        (
            false,
            Some(format!(
                "Cannot run LFS Pull/Checkout while a Git {op} is in progress."
            )),
        )
    } else if proxy_info.invalid_reason.is_some()
        && transport.is_http()
        && mode_label != "localOnly"
    {
        (false, proxy_info.invalid_reason.clone())
    } else if mode_label != "localOnly"
        && selected_paths.is_some()
        && let Some(comma_path) = missing_cache_paths.iter().find(|p| p.contains(','))
    {
        (
            false,
            Some(format!(
                "Cannot selectively fetch '{comma_path}' because Git LFS include patterns (-I) use ',' as a separator. Use Fetch for the full ref first, then Checkout Local."
            )),
        )
    } else {
        (true, None)
    };

    Ok(LfsPullPreview {
        remote: remote.to_string(),
        reference: reference.map(str::to_string),
        endpoint_display: proxy_info.endpoint_display.clone(),
        transport,
        proxy_info,
        eligible_paths,
        protected_modified_paths,
        protected_deleted_paths,
        missing_cache_paths,
        has_conflicts,
        operation_in_progress,
        allowed,
        block_reason,
        warnings,
        snapshot_id,
    })
}

/// Safely checks out selected (or all eligible pointer-only) LFS files, optionally fetching
/// missing objects first in a two-phase flow with post-fetch stale-snapshot re-verification
/// and post-checkout pointer verification.
#[allow(clippy::too_many_arguments)]
pub async fn execute_lfs_checkout_or_pull(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    repo_path: &Path,
    workdir: &Path,
    git_dir: &Path,
    common_dir: &Path,
    env: &LfsEnvironment,
    proxy_resolution: &ProxyConfigResolution,
    mode: LfsCheckoutMode,
    remote: Option<&str>,
    reference: Option<&str>,
    selected_paths: Option<&[String]>,
    expected_snapshot_id: &str,
    task_id: &str,
    stall_timeout: Duration,
    cancel: Option<watch::Receiver<bool>>,
    mut report: impl FnMut(LfsProgress) + Send,
) -> Result<LfsTransferOutcome> {
    if let Some(paths) = selected_paths {
        for p in paths {
            validate_safe_repo_file(workdir, p)?;
        }
    }
    let mode_label = match mode {
        LfsCheckoutMode::LocalOnly => "localOnly",
        LfsCheckoutMode::FetchAndCheckout => "fetchAndCheckout",
    };
    let remote_name = remote.unwrap_or("origin");

    // Phase 1: Verify snapshot before doing any work or network transfer.
    let pre = preview_lfs_pull_or_checkout(
        runner,
        handle,
        repo_path,
        Some(workdir),
        git_dir,
        common_dir,
        env,
        proxy_resolution,
        remote_name,
        reference,
        selected_paths,
        mode_label,
    )
    .await?;
    if pre.snapshot_id != expected_snapshot_id {
        return Err(GitError::StaleSnapshot {
            message: "Repository state or selected LFS files changed since preview. Refresh and try again.".into(),
        });
    }
    if !pre.allowed {
        return Err(GitError::InvalidInput {
            message: pre
                .block_reason
                .unwrap_or_else(|| "LFS operation cannot proceed safely.".into()),
        });
    }

    let mut warnings = pre.warnings.clone();
    let skipped_paths: Vec<String> = pre
        .protected_modified_paths
        .iter()
        .chain(&pre.protected_deleted_paths)
        .cloned()
        .collect();

    // Capture pre-fetch HEAD / branch / .gitattributes hash AND eligible file pointer states
    // so post-fetch checks detect any concurrent repository or pointer change even when
    // eligible path names stay identical.
    let pre_repo_info = handle.repo_info()?;
    let pre_attrs_hash = inspect_root_gitattributes(runner, workdir)
        .await
        .ok()
        .and_then(|r| r.hash);
    let pre_summary =
        list_lfs_files(runner, handle, repo_path, Some(workdir), common_dir, env).await?;
    let pre_eligible_fingerprints: Vec<(String, Option<String>, Option<u64>, bool)> = pre
        .eligible_paths
        .iter()
        .map(|path| {
            let entry = pre_summary.files.iter().find(|f| &f.path == path);
            (
                path.clone(),
                entry.and_then(|e| e.oid.clone()),
                entry.and_then(|e| e.worktree_size),
                entry.is_some_and(|e| e.worktree_is_pointer),
            )
        })
        .collect();

    // If FetchAndCheckout, fetch missing objects first (never touches working tree).
    if mode == LfsCheckoutMode::FetchAndCheckout && !pre.missing_cache_paths.is_empty() {
        let include_slice: Vec<String> = if selected_paths.is_some() {
            pre.missing_cache_paths.clone()
        } else {
            Vec::new()
        };
        let fetch_out = lfs_fetch(
            runner,
            repo_path,
            env,
            proxy_resolution,
            remote_name,
            reference,
            &include_slice,
            task_id,
            stall_timeout,
            cancel.clone(),
            &mut report,
        )
        .await?;
        if fetch_out.cancelled || !fetch_out.succeeded {
            return Ok(fetch_out);
        }
        warnings.extend(fetch_out.warnings);

        // Phase 2: Re-verify working tree & snapshot AFTER download completes
        // (ignoring cache presence changes caused by the fetch we just ran!).
        let post_info = handle.repo_info()?;
        let post_attrs_hash = inspect_root_gitattributes(runner, workdir)
            .await
            .ok()
            .and_then(|r| r.hash);
        let post_fetch = preview_lfs_pull_or_checkout(
            runner,
            handle,
            repo_path,
            Some(workdir),
            git_dir,
            common_dir,
            env,
            proxy_resolution,
            remote_name,
            reference,
            selected_paths,
            mode_label,
        )
        .await?;
        let post_summary =
            list_lfs_files(runner, handle, repo_path, Some(workdir), common_dir, env).await?;
        let post_eligible_fingerprints: Vec<(String, Option<String>, Option<u64>, bool)> =
            post_fetch
                .eligible_paths
                .iter()
                .map(|path| {
                    let entry = post_summary.files.iter().find(|f| &f.path == path);
                    (
                        path.clone(),
                        entry.and_then(|e| e.oid.clone()),
                        entry.and_then(|e| e.worktree_size),
                        entry.is_some_and(|e| e.worktree_is_pointer),
                    )
                })
                .collect();
        if !post_fetch.allowed
            || post_info.head_oid != pre_repo_info.head_oid
            || post_info.head_branch != pre_repo_info.head_branch
            || post_attrs_hash != pre_attrs_hash
            || post_fetch.eligible_paths != pre.eligible_paths
            || post_eligible_fingerprints != pre_eligible_fingerprints
            || post_fetch.protected_modified_paths != pre.protected_modified_paths
            || post_fetch.protected_deleted_paths != pre.protected_deleted_paths
        {
            return Err(GitError::StaleSnapshot {
                message: "Working tree files, HEAD, or .gitattributes changed while downloading LFS objects. Objects remain cached locally, but checkout was aborted to protect your changes.".into(),
            });
        }
    }

    if pre.eligible_paths.is_empty() {
        let msg = if !skipped_paths.is_empty() {
            format!(
                "No safe pointer files to check out ({} modified/deleted file(s) protected).",
                skipped_paths.len()
            )
        } else {
            "All selected LFS files are already checked out or no pointer files require checkout."
                .into()
        };
        return Ok(LfsTransferOutcome {
            succeeded: true,
            partial: false,
            cancelled: false,
            files_requested: selected_paths.map_or(0, |p| p.len()),
            files_succeeded: 0,
            files_failed: 0,
            files_still_pointer: 0,
            files_skipped: skipped_paths.len(),
            still_pointer_paths: Vec::new(),
            skipped_paths,
            per_file_errors: Vec::new(),
            warnings,
            message: msg,
            error_kind: None,
        });
    }

    // Check which eligible files actually have objects in local cache before running checkout.
    let media_dir = env.local_media_dir.as_deref().map(Path::new);
    let summary_now =
        list_lfs_files(runner, handle, repo_path, Some(workdir), common_dir, env).await?;
    let mut checkout_targets = Vec::new();
    let mut missing_before_checkout = Vec::new();
    for path in &pre.eligible_paths {
        let info = summary_now.files.iter().find(|f| &f.path == path);
        let cached = match (
            media_dir,
            info.and_then(|i| i.oid_type.as_deref()),
            info.and_then(|i| i.oid.as_deref()),
        ) {
            (Some(dir), Some(t), Some(oid)) => local_object_cache_size(dir, t, oid).is_some(),
            _ => info.is_some_and(|i| i.downloaded == Some(true)),
        };
        if cached {
            checkout_targets.push(path.clone());
        } else {
            missing_before_checkout.push(path.clone());
        }
    }

    let mut per_file_errors = Vec::new();
    let mut checkout_error_kind: Option<LfsErrorKind> = None;
    if !checkout_targets.is_empty() {
        // Double-check no symlink escape and file is still a valid pointer right before checkout.
        let mut verified_patterns = Vec::new();
        let mut verified_targets = Vec::new();
        for path in &checkout_targets {
            match validate_safe_repo_file(workdir, path) {
                Ok(full) => match inspect_pointer_file(&full) {
                    Ok((_, parsed)) if parsed.status == LfsPointerStatus::Valid => {
                        verified_patterns.push(escape_lfs_glob_pattern(path));
                        verified_targets.push(path.clone());
                    }
                    _ => {
                        per_file_errors.push(LfsFileTransferError {
                            path: path.clone(),
                            reason: "File changed or is no longer a valid pointer before checkout."
                                .into(),
                        });
                    }
                },
                Err(err) => {
                    per_file_errors.push(LfsFileTransferError {
                        path: path.clone(),
                        reason: err.to_string(),
                    });
                }
            }
        }
        checkout_targets = verified_targets;

        // Chunk checkout arguments so large repositories (1,000+ LFS files) never exceed
        // Windows' 32 KiB CreateProcess command-line limit.
        const MAX_CHECKOUT_BATCH_BYTES: usize = 12 * 1024;
        let mut batches: Vec<Vec<String>> = Vec::new();
        let mut cur_batch: Vec<String> = Vec::new();
        let mut cur_bytes = 0usize;
        for pat in verified_patterns {
            let pat_len = pat.len() + 3;
            if !cur_batch.is_empty() && cur_bytes + pat_len > MAX_CHECKOUT_BATCH_BYTES {
                batches.push(std::mem::take(&mut cur_batch));
                cur_bytes = 0;
            }
            cur_bytes += pat_len;
            cur_batch.push(pat);
        }
        if !cur_batch.is_empty() {
            batches.push(cur_batch);
        }

        let empty_proxy = crate::cli::proxy::ProxyCommandSpec::default();
        for batch in batches {
            let mut safe_args = Vec::with_capacity(batch.len() + 2);
            safe_args.push("checkout".to_string());
            safe_args.push("--".to_string());
            safe_args.extend(batch);
            let res = run_lfs_transfer_command(
                runner,
                workdir,
                &empty_proxy,
                &safe_args,
                None,
                task_id,
                LfsTransferStage::CheckingOut,
                stall_timeout,
                cancel.clone(),
                &mut report,
            )
            .await?;
            if res.cancelled {
                return Ok(LfsTransferOutcome {
                    succeeded: false,
                    partial: false,
                    cancelled: true,
                    files_requested: pre.eligible_paths.len(),
                    files_succeeded: 0,
                    files_failed: 0,
                    files_still_pointer: checkout_targets.len() + missing_before_checkout.len(),
                    files_skipped: skipped_paths.len(),
                    still_pointer_paths: missing_before_checkout,
                    skipped_paths,
                    per_file_errors,
                    warnings,
                    message: "Git LFS checkout cancelled.".into(),
                    error_kind: Some(LfsErrorKind::TransferCancelled),
                });
            }
            if !res.success {
                let (kind, _code, msg) = classify_lfs_error(&res.stderr, res.timed_out, false);
                warnings.push(msg);
                if checkout_error_kind.is_none() {
                    checkout_error_kind = Some(kind);
                }
                if res.timed_out {
                    break;
                }
            }
        }
    }

    // Phase 3: Independently verify every eligible target on disk — never trust exit 0 alone!
    report(LfsProgress {
        task_id: task_id.to_string(),
        stage: LfsTransferStage::Verifying,
        message: "Verifying checked-out LFS files…".into(),
        files_done: None,
        files_total: Some(pre.eligible_paths.len() as u64),
        bytes_done: None,
        bytes_total: None,
        speed_bytes_per_sec: None,
        percent: None,
    });

    let mut files_succeeded = 0usize;
    let mut still_pointer_paths = Vec::new();
    for path in &pre.eligible_paths {
        if missing_before_checkout.contains(path) {
            still_pointer_paths.push(path.clone());
            per_file_errors.push(LfsFileTransferError {
                path: path.clone(),
                reason: "Object is missing from the local LFS cache.".into(),
            });
            continue;
        }
        if per_file_errors.iter().any(|e| &e.path == path) {
            still_pointer_paths.push(path.clone());
            continue;
        }
        if let Ok(full) = validate_safe_repo_file(workdir, path)
            && let Ok((_, parsed)) = inspect_pointer_file(&full)
        {
            if parsed.status == LfsPointerStatus::Valid {
                still_pointer_paths.push(path.clone());
                per_file_errors.push(LfsFileTransferError {
                    path: path.clone(),
                    reason: "File remained an LFS pointer after checkout.".into(),
                });
            } else {
                files_succeeded += 1;
            }
        } else {
            still_pointer_paths.push(path.clone());
            per_file_errors.push(LfsFileTransferError {
                path: path.clone(),
                reason: "Could not verify file state after checkout.".into(),
            });
        }
    }

    let files_failed = per_file_errors.len();
    let files_still_pointer = still_pointer_paths.len();
    let succeeded = files_failed == 0;
    let partial = files_succeeded > 0 && files_failed > 0;
    let error_kind = if succeeded {
        None
    } else if let Some(kind) = checkout_error_kind {
        Some(kind)
    } else if !missing_before_checkout.is_empty() && files_succeeded == 0 {
        Some(LfsErrorKind::ObjectMissing)
    } else {
        Some(LfsErrorKind::CommandFailed)
    };
    let message = if succeeded {
        format!("Checked out {files_succeeded} LFS file(s).")
    } else if partial {
        format!(
            "Checked out {files_succeeded}/{} LFS file(s); {files_still_pointer} remained pointer(s) or failed.",
            pre.eligible_paths.len()
        )
    } else if !missing_before_checkout.is_empty() {
        format!(
            "Cannot check out {files_still_pointer} LFS file(s): object(s) missing from local cache. Fetch first."
        )
    } else {
        format!("Failed to check out {files_failed} LFS file(s).")
    };

    report(LfsProgress {
        task_id: task_id.to_string(),
        stage: if succeeded {
            LfsTransferStage::Completed
        } else {
            LfsTransferStage::Failed
        },
        message: message.clone(),
        files_done: Some(files_succeeded as u64),
        files_total: Some(pre.eligible_paths.len() as u64),
        bytes_done: None,
        bytes_total: None,
        speed_bytes_per_sec: None,
        percent: if succeeded { Some(100) } else { None },
    });

    Ok(LfsTransferOutcome {
        succeeded,
        partial,
        cancelled: false,
        files_requested: pre.eligible_paths.len(),
        files_succeeded,
        files_failed,
        files_still_pointer,
        files_skipped: skipped_paths.len(),
        still_pointer_paths,
        skipped_paths,
        per_file_errors,
        warnings,
        message,
        error_kind,
    })
}

fn file_mentions_lfs(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if meta.file_type().is_symlink() || !meta.file_type().is_file() || meta.len() > 2 * 1024 * 1024
    {
        return false;
    }
    fs::read_to_string(path)
        .map(|s| s.contains("lfs"))
        .unwrap_or(false)
}

/// Checks whether status entry paths are tracked by Git LFS via a single batch check-attr call
/// (used sparingly to enrich Local Changes only when the repository may use LFS via root
/// `.gitattributes`, subdirectory `.gitattributes`, or `info/attributes`).
pub async fn quick_enrich_status_with_lfs(
    runner: &GitCommandRunner,
    workdir: &Path,
    common_dir: Option<&Path>,
    status: &mut crate::types::StatusSummary,
) {
    let mut paths: Vec<String> = Vec::new();
    for entry in status
        .staged
        .iter()
        .chain(&status.unstaged)
        .chain(&status.untracked)
    {
        if !entry.is_submodule {
            paths.push(entry.path.clone());
        }
    }
    if paths.is_empty() {
        return;
    }

    // Fast skip for non-LFS repositories: check root .gitattributes, info/attributes,
    // and ancestor .gitattributes files of the changed paths without spawning Git.
    let mut maybe_lfs = file_mentions_lfs(&workdir.join(".gitattributes"));
    if !maybe_lfs && let Some(common) = common_dir {
        maybe_lfs = file_mentions_lfs(&common.join("info").join("attributes"));
    }
    if !maybe_lfs {
        let mut checked_dirs = BTreeSet::new();
        'outer: for rel in &paths {
            let mut cur = Path::new(rel).parent();
            while let Some(dir) = cur {
                if dir.as_os_str().is_empty() {
                    break;
                }
                if checked_dirs.insert(dir.to_path_buf())
                    && file_mentions_lfs(&workdir.join(dir).join(".gitattributes"))
                {
                    maybe_lfs = true;
                    break 'outer;
                }
                cur = dir.parent();
            }
        }
    }
    if !maybe_lfs {
        return;
    }
    let Ok(attrs) =
        crate::lfs::attributes::check_attrs_batch(runner, workdir, &paths, &["filter"]).await
    else {
        return;
    };
    for entry in status
        .staged
        .iter_mut()
        .chain(status.unstaged.iter_mut())
        .chain(status.untracked.iter_mut())
    {
        if entry.is_submodule {
            continue;
        }
        if attrs
            .get(&entry.path)
            .and_then(|m| m.get("filter"))
            .is_some_and(|v| v == "lfs")
        {
            entry.is_lfs = true;
            if let Ok(full) = validate_safe_repo_file(workdir, &entry.path)
                && let Ok((len, parsed)) = inspect_pointer_file(&full)
            {
                entry.lfs_worktree_size = Some(len);
                match parsed.status {
                    LfsPointerStatus::Valid => {
                        if let Some(ptr) = parsed.pointer {
                            entry.lfs_object_size = Some(ptr.size);
                            entry.lfs_status = Some(LfsFileStatus::PointerOnly);
                        }
                    }
                    LfsPointerStatus::CorruptOrNonStandard
                    | LfsPointerStatus::TooLargeToConfirm => {
                        entry.lfs_status = Some(LfsFileStatus::InvalidPointer);
                    }
                    LfsPointerStatus::NotAPointer => {
                        entry.lfs_object_size = Some(len);
                        entry.lfs_status = Some(LfsFileStatus::CheckedOut);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_glob_metacharacters_for_lfs_checkout() {
        assert_eq!(escape_lfs_glob_pattern("a.bin"), "/a.bin");
        assert_eq!(escape_lfs_glob_pattern("sub/a.bin"), "/sub/a.bin");
        assert_eq!(escape_lfs_glob_pattern("a [1],b.dat"), r"/a \[1\],b.dat");
        assert_eq!(
            escape_lfs_glob_pattern("dir/q?1*2.bin"),
            r"/dir/q\?1\*2.bin"
        );
        assert_eq!(escape_lfs_glob_pattern("#hash.bin"), "/#hash.bin");
        assert_eq!(escape_lfs_glob_pattern("!bang.bin"), "/!bang.bin");
        assert_eq!(escape_lfs_glob_pattern("中文 space.bin"), "/中文 space.bin");
    }

    #[test]
    fn rejects_comma_paths_for_selective_fetch_include() {
        assert!(build_fetch_include_arg(&["dir/a,b.bin".into()]).is_err());
        assert_eq!(
            build_fetch_include_arg(&["dir/a [1].bin".into()]).unwrap(),
            Some(r"/dir/a \[1\].bin".into())
        );
        assert_eq!(
            build_fetch_include_arg(&["a.bin".into()]).unwrap(),
            Some("/a.bin".into())
        );
    }
}
