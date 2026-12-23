use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use process_wrap::tokio::{CommandWrap, KillOnDrop};
use tokio::io::AsyncReadExt;
use tokio::sync::watch;

use crate::cli::proxy::redact_text;
use crate::cli::{
    GitCommandRunner, format_command_for_log, validate_non_flag_arg, wait_for_cancel,
};
use crate::error::{ErrorCode, GitError, Result};
use crate::submodule::path::simplify_path_key;

use super::discover::{
    detect_worktree_identity, find_branch_worktree, get_worktree_detail, list_worktree_records_raw,
    preview_prune, validate_prune_expire, validate_worktree_destination,
};
use super::parse::{parse_worktree_prune_verbose, short_branch_name};
use super::path::validate_lock_reason;
use super::types::{
    WorktreeActionResult, WorktreeCreateMode, WorktreeCreatePreview, WorktreeCreateRequest,
    WorktreePruneResult, WorktreeSnapshot,
};

const MAX_CREATE_STDERR_BYTES: usize = 512 * 1024;

async fn check_branch_name_valid(
    runner: &GitCommandRunner,
    repo_path: &Path,
    branch: &str,
) -> Result<()> {
    let trimmed = branch.trim();
    validate_non_flag_arg(trimmed, "branch name")?;
    if trimmed != branch {
        return Err(GitError::InvalidInput {
            message: "Branch name cannot have leading or trailing whitespace.".into(),
        });
    }
    if trimmed == "HEAD" || trimmed.ends_with("/HEAD") || trimmed.chars().any(char::is_control) {
        return Err(GitError::InvalidInput {
            message: "Invalid or reserved branch name.".into(),
        });
    }
    let full = format!("refs/heads/{trimmed}");
    runner
        .run_read(repo_path, &["check-ref-format", &full])
        .await
        .map_err(|err| match err {
            GitError::CommandFailed {
                exit_code: Some(1), ..
            } => GitError::InvalidInput {
                message: format!("Invalid Git branch name: '{trimmed}'."),
            },
            other => other,
        })?;
    Ok(())
}

async fn local_branch_exists(
    runner: &GitCommandRunner,
    repo_path: &Path,
    branch: &str,
) -> Result<Option<String>> {
    let full = format!("refs/heads/{branch}");
    match runner
        .run_read(repo_path, &["show-ref", "--verify", "--hash", &full])
        .await
    {
        Ok(out) => {
            let oid = String::from_utf8_lossy(&out.stdout).trim().to_string();
            Ok(if oid.is_empty() { None } else { Some(oid) })
        }
        Err(GitError::CommandFailed {
            exit_code: Some(1), ..
        })
        | Err(GitError::CommandFailed {
            exit_code: Some(128),
            ..
        }) => Ok(None),
        Err(err) => Err(err),
    }
}

async fn remote_branch_exists(
    runner: &GitCommandRunner,
    repo_path: &Path,
    upstream: &str,
) -> Result<Option<String>> {
    validate_non_flag_arg(upstream, "remote branch")?;
    if upstream.chars().any(char::is_control) || upstream.ends_with("/HEAD") {
        return Err(GitError::InvalidInput {
            message: "Invalid remote tracking branch name.".into(),
        });
    }
    let full = format!("refs/remotes/{upstream}");
    runner
        .run_read(repo_path, &["check-ref-format", &full])
        .await
        .map_err(|err| match err {
            GitError::CommandFailed {
                exit_code: Some(1), ..
            } => GitError::InvalidInput {
                message: format!("Invalid remote branch name: '{upstream}'."),
            },
            other => other,
        })?;
    match runner
        .run_read(repo_path, &["show-ref", "--verify", "--hash", &full])
        .await
    {
        Ok(out) => {
            let oid = String::from_utf8_lossy(&out.stdout).trim().to_string();
            Ok(if oid.is_empty() { None } else { Some(oid) })
        }
        Err(GitError::CommandFailed {
            exit_code: Some(1), ..
        })
        | Err(GitError::CommandFailed {
            exit_code: Some(128),
            ..
        }) => Ok(None),
        Err(err) => Err(err),
    }
}

async fn resolve_commit_oid(
    runner: &GitCommandRunner,
    repo_path: &Path,
    start_point: &str,
) -> Result<(String, Option<String>)> {
    let trimmed = start_point.trim();
    if trimmed.is_empty() || trimmed.contains('\0') || trimmed.chars().any(char::is_control) {
        return Err(GitError::InvalidInput {
            message: "Start point cannot be empty or contain control characters.".into(),
        });
    }
    if trimmed.starts_with('-') {
        return Err(GitError::InvalidInput {
            message: "Start point cannot start with '-'.".into(),
        });
    }
    let spec = format!("{trimmed}^{{commit}}");
    let out = runner
        .run_read(
            repo_path,
            &["rev-parse", "--verify", "--end-of-options", &spec],
        )
        .await
        .map_err(|_| GitError::InvalidInput {
            message: format!(
                "Cannot resolve '{trimmed}' to a valid commit. If this is a new repository, create an initial commit first."
            ),
        })?;
    let oid = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if oid.is_empty()
        || !matches!(oid.len(), 40 | 64)
        || !oid.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(GitError::InvalidInput {
            message: format!("'{trimmed}' did not resolve to a valid commit ID."),
        });
    }
    let subject = runner
        .run_read(repo_path, &["show", "-s", "--format=%s", &oid])
        .await
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty());
    Ok((oid, subject))
}

struct PreparedCreate {
    preview: WorktreeCreatePreview,
    args: Vec<String>,
}

async fn prepare_create(
    runner: &GitCommandRunner,
    repo_path: &Path,
    request: &WorktreeCreateRequest,
) -> Result<PreparedCreate> {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    let mut resolved_path_str = request.target_path.trim().to_string();
    let mut resolved_start_oid = None;
    let mut resolved_start_subject = None;
    let mut resolved_upstream = None;
    let mut occupied_by_path = None;
    let mut branch_name = request
        .branch_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let mut args = vec!["worktree".to_string(), "add".to_string()];

    // Validate destination path.
    let target_ok = match validate_worktree_destination(
        runner,
        repo_path,
        &request.target_path,
        true,
    )
    .await
    {
        Ok((resolved, _identity)) => {
            resolved_path_str = simplify_path_key(&resolved);
            // Warn if nesting inside another existing worktree working tree.
            if let Ok(records) = list_worktree_records_raw(runner, repo_path).await {
                for rec in records {
                    if rec.is_bare || rec.path.is_empty() {
                        continue;
                    }
                    let existing = std::fs::canonicalize(&rec.path)
                        .unwrap_or_else(|_| std::path::PathBuf::from(&rec.path));
                    if resolved.starts_with(&existing) && resolved != existing {
                        warnings.push(format!(
                            "Target path is inside existing worktree '{}'. It may appear as untracked files unless ignored.",
                            simplify_path_key(&existing)
                        ));
                    }
                }
            }
            Some(resolved_path_str.clone())
        }
        Err(err) => {
            errors.push(err.to_serializable().message);
            None
        }
    };

    match request.mode {
        WorktreeCreateMode::ExistingBranch => {
            let Some(ref branch) = branch_name else {
                errors.push("Select an existing local branch.".into());
                return finish_prepare(
                    request,
                    resolved_path_str,
                    branch_name,
                    resolved_start_oid,
                    resolved_start_subject,
                    resolved_upstream,
                    occupied_by_path,
                    errors,
                    warnings,
                    args,
                );
            };
            if let Err(err) = check_branch_name_valid(runner, repo_path, branch).await {
                errors.push(err.to_serializable().message);
            } else {
                match local_branch_exists(runner, repo_path, branch).await {
                    Ok(Some(oid)) => {
                        resolved_start_oid = Some(oid.clone());
                        resolved_start_subject = runner
                            .run_read(repo_path, &["show", "-s", "--format=%s", &oid])
                            .await
                            .ok()
                            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                            .filter(|s| !s.is_empty());
                    }
                    Ok(None) => {
                        errors.push(format!("Local branch '{branch}' does not exist."));
                    }
                    Err(err) => errors.push(err.to_serializable().message),
                }
                if let Ok(Some(occ)) = find_branch_worktree(runner, repo_path, branch, None).await {
                    occupied_by_path = Some(occ.clone());
                    errors.push(format!(
                        "Branch '{branch}' is already checked out at '{occ}'. Open that worktree or create a new branch instead."
                    ));
                }
            }
            if let Some(ref target) = target_ok {
                args.push("--".into());
                args.push(target.clone());
                args.push(format!("refs/heads/{branch}"));
                // Note: `git worktree add <path> refs/heads/<branch>` detaches HEAD in Git!
                // Pass the bare local branch name after validating `refs/heads/<branch>` exists.
                args.pop();
                args.push(branch.clone());
            }
        }
        WorktreeCreateMode::NewBranch => {
            let start_raw = request
                .start_point
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("HEAD");
            match branch_name {
                None => {
                    errors.push("Enter a name for the new branch.".into());
                }
                Some(ref branch) => {
                    if let Err(err) = check_branch_name_valid(runner, repo_path, branch).await {
                        errors.push(err.to_serializable().message);
                    } else {
                        match local_branch_exists(runner, repo_path, branch).await {
                            Ok(Some(_)) => {
                                errors.push(format!(
                                    "Local branch '{branch}' already exists. Choose a different branch name or switch to Existing Branch mode."
                                ));
                            }
                            Ok(None) => {}
                            Err(err) => errors.push(err.to_serializable().message),
                        }
                        if let Ok(Some(occ)) =
                            find_branch_worktree(runner, repo_path, branch, None).await
                        {
                            occupied_by_path = Some(occ.clone());
                            errors.push(format!(
                                "Branch '{branch}' is already checked out at '{occ}'."
                            ));
                        }
                    }
                }
            }
            match resolve_commit_oid(runner, repo_path, start_raw).await {
                Ok((oid, subject)) => {
                    resolved_start_oid = Some(oid);
                    resolved_start_subject = subject;
                }
                Err(err) => errors.push(err.to_serializable().message),
            }
            if let (Some(target), Some(branch), Some(oid)) =
                (&target_ok, &branch_name, &resolved_start_oid)
            {
                // Always pass --no-track and explicit resolved commit OID so Git never
                // creates an unintended tracking branch or overwrites an existing branch.
                args.push("--no-track".into());
                args.push("-b".into());
                args.push(branch.clone());
                args.push("--".into());
                args.push(target.clone());
                args.push(oid.clone());
            }
        }
        WorktreeCreateMode::TrackRemoteBranch => {
            let Some(upstream) = request
                .start_point
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                errors.push("Select a remote tracking branch.".into());
                return finish_prepare(
                    request,
                    resolved_path_str,
                    branch_name,
                    resolved_start_oid,
                    resolved_start_subject,
                    resolved_upstream,
                    occupied_by_path,
                    errors,
                    warnings,
                    args,
                );
            };
            resolved_upstream = Some(upstream.to_string());
            match remote_branch_exists(runner, repo_path, upstream).await {
                Ok(Some(oid)) => {
                    resolved_start_oid = Some(oid.clone());
                    resolved_start_subject = runner
                        .run_read(repo_path, &["show", "-s", "--format=%s", &oid])
                        .await
                        .ok()
                        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                        .filter(|s| !s.is_empty());
                }
                Ok(None) => {
                    errors.push(format!(
                        "Remote tracking branch '{upstream}' does not exist locally."
                    ));
                }
                Err(err) => errors.push(err.to_serializable().message),
            }
            if branch_name.is_none()
                && let Some((_, rest)) = upstream.split_once('/')
                && !rest.is_empty()
            {
                branch_name = Some(rest.to_string());
            }
            match branch_name {
                None => {
                    errors.push("Enter a local branch name to track the remote branch.".into());
                }
                Some(ref branch) => {
                    if let Err(err) = check_branch_name_valid(runner, repo_path, branch).await {
                        errors.push(err.to_serializable().message);
                    } else if let Ok(Some(_)) = local_branch_exists(runner, repo_path, branch).await
                    {
                        errors.push(format!(
                            "Local branch '{branch}' already exists. Choose a different local branch name."
                        ));
                    } else if let Ok(Some(occ)) =
                        find_branch_worktree(runner, repo_path, branch, None).await
                    {
                        occupied_by_path = Some(occ.clone());
                        errors.push(format!(
                            "Branch '{branch}' is already checked out at '{occ}'."
                        ));
                    }
                }
            }
            if let (Some(target), Some(branch)) = (&target_ok, &branch_name) {
                let upstream_ref = format!("refs/remotes/{upstream}");
                args.push("--track".into());
                args.push("-b".into());
                args.push(branch.clone());
                args.push("--".into());
                args.push(target.clone());
                args.push(upstream_ref);
            }
        }
        WorktreeCreateMode::Detached => {
            branch_name = None;
            let start_raw = request
                .start_point
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("HEAD");
            match resolve_commit_oid(runner, repo_path, start_raw).await {
                Ok((oid, subject)) => {
                    resolved_start_oid = Some(oid);
                    resolved_start_subject = subject;
                }
                Err(err) => errors.push(err.to_serializable().message),
            }
            if let (Some(target), Some(oid)) = (&target_ok, &resolved_start_oid) {
                args.push("--detach".into());
                args.push("--".into());
                args.push(target.clone());
                args.push(oid.clone());
            }
            warnings.push(
                "Detached HEAD worktrees are not attached to a branch. Create a branch before removing if you add new commits."
                    .into(),
            );
        }
    }

    finish_prepare(
        request,
        resolved_path_str,
        branch_name,
        resolved_start_oid,
        resolved_start_subject,
        resolved_upstream,
        occupied_by_path,
        errors,
        warnings,
        args,
    )
}

#[allow(clippy::too_many_arguments)]
fn finish_prepare(
    request: &WorktreeCreateRequest,
    resolved_path: String,
    branch_name: Option<String>,
    resolved_start_oid: Option<String>,
    resolved_start_subject: Option<String>,
    resolved_upstream: Option<String>,
    occupied_by_path: Option<String>,
    errors: Vec<String>,
    warnings: Vec<String>,
    args: Vec<String>,
) -> Result<PreparedCreate> {
    let resolved_start_short_oid = resolved_start_oid
        .as_deref()
        .map(|o| o[..o.len().min(7)].to_string());
    Ok(PreparedCreate {
        preview: WorktreeCreatePreview {
            target_path: request.target_path.trim().to_string(),
            resolved_path,
            mode: request.mode,
            branch_name,
            resolved_start_oid,
            resolved_start_short_oid,
            resolved_start_subject,
            resolved_upstream,
            occupied_by_path,
            valid: errors.is_empty(),
            errors,
            warnings,
        },
        args,
    })
}

/// Computes an authoritative preview and validation result for creating a new worktree.
pub async fn preview_create_worktree(
    runner: &GitCommandRunner,
    repo_path: &Path,
    request: &WorktreeCreateRequest,
) -> Result<WorktreeCreatePreview> {
    Ok(prepare_create(runner, repo_path, request).await?.preview)
}

/// Executes a cancellable, bounded-timeout `git worktree add` process using process groups / JobObject.
async fn run_cancellable_write(
    runner: &GitCommandRunner,
    repo_path: &Path,
    args: &[String],
    cmd_timeout: Duration,
    mut cancel: Option<watch::Receiver<bool>>,
) -> Result<(Vec<u8>, String)> {
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let display_cmd = format_command_for_log(runner.executable(), &arg_refs);
    let started = Instant::now();

    let mut cmd = CommandWrap::with_new(runner.executable(), |cmd| {
        cmd.current_dir(repo_path)
            .arg("-c")
            .arg("core.quotepath=false")
            .args(args)
            .env("LC_ALL", "C")
            .env("LANG", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
    });
    cmd.wrap(KillOnDrop);
    #[cfg(unix)]
    cmd.wrap(process_wrap::tokio::ProcessGroup::leader());
    #[cfg(windows)]
    cmd.wrap(process_wrap::tokio::CreationFlags(0x0800_0000))
        .wrap(process_wrap::tokio::JobObject);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            let msg = err.to_string();
            runner.log_store().record(
                Some(repo_path),
                display_cmd,
                None,
                started.elapsed(),
                &msg,
                false,
            );
            if err.kind() == std::io::ErrorKind::NotFound {
                return Err(GitError::GitNotFound { detail: msg });
            }
            return Err(GitError::Io(err));
        }
    };

    let mut stdout_pipe = child
        .stdout()
        .take()
        .ok_or_else(|| GitError::Internal("failed to capture git stdout".into()))?;
    let mut stderr_pipe = child
        .stderr()
        .take()
        .ok_or_else(|| GitError::Internal("failed to capture git stderr".into()))?;

    let stdout_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        let _ = stdout_pipe.read_to_end(&mut buf).await;
        buf
    });
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 8192];
        loop {
            match stderr_pipe.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if buf.len() < MAX_CREATE_STDERR_BYTES {
                        let rem = MAX_CREATE_STDERR_BYTES - buf.len();
                        buf.extend_from_slice(&chunk[..n.min(rem)]);
                    }
                }
            }
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let deadline = tokio::time::Instant::from_std(Instant::now() + cmd_timeout);
    enum Outcome {
        Exited(std::io::Result<std::process::ExitStatus>),
        Timeout,
        Cancelled,
    }

    let outcome = tokio::select! {
        status = child.wait() => Outcome::Exited(status),
        _ = tokio::time::sleep_until(deadline) => Outcome::Timeout,
        _ = wait_for_cancel(&mut cancel) => Outcome::Cancelled,
    };

    match outcome {
        Outcome::Exited(Ok(status)) => {
            let stdout = stdout_task.await.unwrap_or_default();
            let stderr = redact_text(&stderr_task.await.unwrap_or_default());
            let code = status.code();
            let succeeded = status.success();
            runner.log_store().record(
                Some(repo_path),
                display_cmd.clone(),
                code,
                started.elapsed(),
                &stderr,
                succeeded,
            );
            if succeeded {
                Ok((stdout, stderr))
            } else {
                let first = stderr
                    .lines()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or("git worktree command failed")
                    .trim()
                    .to_string();
                let (err_code, retryable) = crate::cli::classify_stderr(&stderr);
                Err(GitError::CommandFailed {
                    code: err_code,
                    message: first,
                    command: display_cmd,
                    exit_code: code,
                    stderr,
                    retryable,
                })
            }
        }
        Outcome::Exited(Err(err)) => {
            let _ = stdout_task.await;
            let _ = stderr_task.await;
            Err(GitError::Io(err))
        }
        Outcome::Timeout => {
            let _ = Box::into_pin(child.kill()).await;
            let _ = stdout_task.await;
            let stderr = redact_text(&stderr_task.await.unwrap_or_default());
            let msg = format!(
                "Command timed out after {}s. Any partially created directory or branch was NOT deleted automatically; inspect before retrying.",
                cmd_timeout.as_secs()
            );
            runner.log_store().record(
                Some(repo_path),
                display_cmd.clone(),
                None,
                started.elapsed(),
                &format!("{stderr}\n{msg}"),
                false,
            );
            Err(GitError::CommandFailed {
                code: ErrorCode::CommandFailed,
                message: msg,
                command: display_cmd,
                exit_code: None,
                stderr,
                retryable: true,
            })
        }
        Outcome::Cancelled => {
            let _ = Box::into_pin(child.kill()).await;
            let _ = stdout_task.await;
            let stderr = redact_text(&stderr_task.await.unwrap_or_default());
            runner.log_store().record(
                Some(repo_path),
                display_cmd,
                None,
                started.elapsed(),
                &format!("{stderr}\nOperation was cancelled"),
                false,
            );
            Err(GitError::Cancelled)
        }
    }
}

/// Creates a new linked worktree safely without `--force` or `-B`.
/// Never deletes directories, branches, or Git metadata if creation fails or is cancelled.
pub async fn create_worktree(
    runner: &GitCommandRunner,
    repo_path: &Path,
    request: &WorktreeCreateRequest,
    cmd_timeout: Duration,
    cancel: Option<watch::Receiver<bool>>,
) -> Result<WorktreeActionResult> {
    create_worktree_checked(runner, repo_path, request, None, cmd_timeout, cancel).await
}

/// Confirm both the resolved destination and the starting commit under the write lease.
pub async fn create_worktree_checked(
    runner: &GitCommandRunner,
    repo_path: &Path,
    request: &WorktreeCreateRequest,
    expected: Option<&WorktreeCreatePreview>,
    cmd_timeout: Duration,
    cancel: Option<watch::Receiver<bool>>,
) -> Result<WorktreeActionResult> {
    let prepared = prepare_create(runner, repo_path, request).await?;
    if expected.is_some_and(|preview| preview != &prepared.preview) {
        return Err(GitError::StaleSnapshot {
            message: "The start point, path or branch changed. Refresh the preview and try again."
                .into(),
        });
    }
    if !prepared.preview.valid {
        return Err(GitError::InvalidInput {
            message: prepared.preview.errors.join(" "),
        });
    }
    if cancel.as_ref().is_some_and(|rx| *rx.borrow()) {
        return Err(GitError::Cancelled);
    }

    run_cancellable_write(runner, repo_path, &prepared.args, cmd_timeout, cancel)
        .await
        .map_err(|err| match err {
            GitError::CommandFailed {
                code,
                message,
                command,
                exit_code,
                stderr,
                retryable,
            } => GitError::CommandFailed {
                code,
                message: format!(
                    "{message} (Tine did not delete any directory, branch, or Git metadata.)"
                ),
                command,
                exit_code,
                stderr,
                retryable,
            },
            other => other,
        })?;

    let created_path = prepared.preview.resolved_path.clone();
    let created_branch = prepared.preview.branch_name.clone();
    let mut message = match &created_branch {
        Some(branch) => format!("Created worktree for branch '{branch}' at '{created_path}'."),
        None => format!("Created detached worktree at '{created_path}'."),
    };
    if let Some(ref upstream) = prepared.preview.resolved_upstream {
        message = format!(
            "Created worktree for tracking branch '{}' (tracking '{upstream}') at '{created_path}'.",
            created_branch.as_deref().unwrap_or("")
        );
    }

    Ok(WorktreeActionResult {
        path: created_path,
        new_path: None,
        branch: created_branch,
        head_oid: prepared.preview.resolved_start_oid,
        message,
        warnings: prepared.preview.warnings,
        config_migration_failed: false,
        config_migration_error: None,
    })
}

fn ensure_snapshot_matches(actual: &WorktreeSnapshot, expected: &WorktreeSnapshot) -> Result<()> {
    if actual.snapshot_id != expected.snapshot_id {
        return Err(GitError::StaleSnapshot {
            message: "Worktree state changed since you opened the preview (HEAD, branch, lock, files, or metadata changed). Refresh and try again.".into(),
        });
    }
    Ok(())
}

/// Locks a linked worktree with an optional reason after re-verifying its snapshot.
pub async fn lock_worktree(
    runner: &GitCommandRunner,
    repo_path: &Path,
    expected_snapshot: &WorktreeSnapshot,
    reason: Option<&str>,
) -> Result<WorktreeActionResult> {
    let clean_reason = validate_lock_reason(reason)?;
    let detail = get_worktree_detail(runner, repo_path, &expected_snapshot.worktree_path).await?;
    ensure_snapshot_matches(&detail.snapshot, expected_snapshot)?;

    if detail.entry.is_bare {
        return Err(GitError::InvalidInput {
            message: "Cannot lock a bare repository.".into(),
        });
    }
    if detail.entry.is_main {
        return Err(GitError::InvalidInput {
            message: "Git does not allow locking the main worktree.".into(),
        });
    }
    if detail.entry.is_locked {
        return Err(GitError::InvalidInput {
            message: "Worktree is already locked.".into(),
        });
    }
    if detail.entry.is_corrupt || detail.entry.has_invalid_utf8 {
        return Err(GitError::InvalidInput {
            message: "Cannot lock a worktree with corrupt metadata or invalid UTF-8 path.".into(),
        });
    }

    let mut args = vec!["worktree".to_string(), "lock".to_string()];
    if let Some(ref r) = clean_reason {
        // Use `--reason=<value>` so reasons starting with `-` are never parsed as flags.
        args.push(format!("--reason={r}"));
    }
    args.push("--".into());
    args.push(detail.entry.raw_path.clone());
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    runner.run_write(repo_path, &arg_refs, None).await?;

    let message = match clean_reason {
        Some(r) => format!("Locked worktree '{}' ({r}).", detail.entry.path),
        None => format!("Locked worktree '{}'.", detail.entry.path),
    };
    Ok(WorktreeActionResult {
        path: detail.entry.path,
        new_path: None,
        branch: detail.entry.head_branch,
        head_oid: detail.entry.head_oid,
        message,
        warnings: Vec::new(),
        config_migration_failed: false,
        config_migration_error: None,
    })
}

/// Unlocks a locked linked worktree after re-verifying its snapshot.
pub async fn unlock_worktree(
    runner: &GitCommandRunner,
    repo_path: &Path,
    expected_snapshot: &WorktreeSnapshot,
) -> Result<WorktreeActionResult> {
    let detail = get_worktree_detail(runner, repo_path, &expected_snapshot.worktree_path).await?;
    ensure_snapshot_matches(&detail.snapshot, expected_snapshot)?;

    if detail.entry.is_main || detail.entry.is_bare {
        return Err(GitError::InvalidInput {
            message: "Only linked worktrees can be unlocked.".into(),
        });
    }
    if !detail.entry.is_locked {
        return Err(GitError::InvalidInput {
            message: "Worktree is not currently locked.".into(),
        });
    }

    let args = ["worktree", "unlock", "--", detail.entry.raw_path.as_str()];
    runner.run_write(repo_path, &args, None).await?;

    Ok(WorktreeActionResult {
        path: detail.entry.path.clone(),
        new_path: None,
        branch: detail.entry.head_branch,
        head_oid: detail.entry.head_oid,
        message: format!("Unlocked worktree '{}'.", detail.entry.path),
        warnings: Vec::new(),
        config_migration_failed: false,
        config_migration_error: None,
    })
}

/// Moves a linked worktree using official `git worktree move` (no copy+delete fallback, no `--force`).
pub async fn move_worktree(
    runner: &GitCommandRunner,
    repo_path: &Path,
    expected_snapshot: &WorktreeSnapshot,
    target_path: &str,
) -> Result<WorktreeActionResult> {
    let detail = get_worktree_detail(runner, repo_path, &expected_snapshot.worktree_path).await?;
    ensure_snapshot_matches(&detail.snapshot, expected_snapshot)?;

    if detail.entry.is_bare || detail.entry.is_main {
        return Err(GitError::InvalidInput {
            message: "Cannot move the main worktree or a bare repository.".into(),
        });
    }
    if detail.entry.is_locked {
        return Err(GitError::InvalidInput {
            message: "Unlock this worktree before moving it.".into(),
        });
    }
    if detail.entry.is_missing || detail.entry.is_inaccessible || detail.entry.is_corrupt {
        return Err(GitError::InvalidInput {
            message: detail
                .entry
                .unavailable_reason
                .unwrap_or_else(|| "Worktree cannot be moved in its current state.".into()),
        });
    }
    if !detail.move_blockers.is_empty() {
        // Ignore the `is_current` blocker only if caller verified open state; here `tine-git`
        // uses `is_current` relative to `repo_path`, so enforce all blockers.
        return Err(GitError::InvalidInput {
            message: detail.move_blockers.join(" "),
        });
    }

    let (resolved_target, _identity) =
        validate_worktree_destination(runner, repo_path, target_path, false).await?;
    let target_str = simplify_path_key(&resolved_target);

    let args = [
        "worktree",
        "move",
        "--",
        detail.entry.raw_path.as_str(),
        target_str.as_str(),
    ];
    runner.run_write(repo_path, &args, None).await?;

    let mut warnings = Vec::new();
    if detail.entry.is_dirty {
        warnings.push(
            "Uncommitted changes were moved with the worktree. Review Local Changes after reopening."
                .into(),
        );
    }

    Ok(WorktreeActionResult {
        path: detail.entry.path,
        new_path: Some(target_str.clone()),
        branch: detail.entry.head_branch,
        head_oid: detail.entry.head_oid,
        message: format!("Moved worktree to '{target_str}'."),
        warnings,
        config_migration_failed: false,
        config_migration_error: None,
    })
}

/// Safely removes a clean linked worktree using `git worktree remove` (never `--force`,
/// never `remove_dir_all`, never deletes the associated branch).
pub async fn remove_worktree(
    runner: &GitCommandRunner,
    repo_path: &Path,
    expected_snapshot: &WorktreeSnapshot,
) -> Result<WorktreeActionResult> {
    let detail = get_worktree_detail(runner, repo_path, &expected_snapshot.worktree_path).await?;
    ensure_snapshot_matches(&detail.snapshot, expected_snapshot)?;

    if !detail.removal_blockers.is_empty() {
        return Err(GitError::InvalidInput {
            message: detail.removal_blockers.join(" "),
        });
    }

    let args = ["worktree", "remove", "--", detail.entry.raw_path.as_str()];
    runner.run_write(repo_path, &args, None).await?;

    let branch_note = detail
        .entry
        .head_branch
        .as_deref()
        .map(|b| format!(" Local branch '{b}' was preserved."))
        .unwrap_or_default();

    Ok(WorktreeActionResult {
        path: detail.entry.path.clone(),
        new_path: None,
        branch: detail.entry.head_branch,
        head_oid: detail.entry.head_oid,
        message: format!("Removed worktree '{}'.{branch_note}", detail.entry.path),
        warnings: Vec::new(),
        config_migration_failed: false,
        config_migration_error: None,
    })
}

/// Executes `git worktree prune --verbose` after verifying the preview snapshot still matches.
pub async fn prune_worktrees(
    runner: &GitCommandRunner,
    repo_path: &Path,
    expected_snapshot_id: &str,
    expire: Option<&str>,
) -> Result<WorktreePruneResult> {
    let expire_arg = validate_prune_expire(expire)?;
    let preview = preview_prune(runner, repo_path, expire_arg).await?;
    if preview.snapshot_id != expected_snapshot_id {
        return Err(GitError::StaleSnapshot {
            message:
                "Prunable worktree records changed since the preview. Refresh and confirm again."
                    .into(),
        });
    }
    if preview.candidates.is_empty() {
        return Ok(WorktreePruneResult {
            removed_count: 0,
            removed_paths: Vec::new(),
            stdout: String::new(),
            stderr: String::new(),
            message: "No stale worktree records needed pruning.".into(),
            warnings: Vec::new(),
        });
    }

    let policy = preview
        .expire
        .as_deref()
        .ok_or_else(|| GitError::Internal("Missing prune expiry".into()))?;
    let expiry = format!("--expire={policy}");
    let args = ["worktree", "prune", "--verbose", &expiry];
    let out = runner.run_write(repo_path, &args, None).await?;
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    let stderr = out.stderr;
    let combined = if stdout.trim().is_empty() {
        stderr.clone()
    } else if stderr.trim().is_empty() {
        stdout.clone()
    } else {
        format!("{stdout}\n{stderr}")
    };
    let parsed = parse_worktree_prune_verbose(&combined);
    let removed_paths: Vec<String> = parsed
        .iter()
        .filter_map(|line| {
            let key = line.admin_dir.as_deref()?;
            let candidate = preview
                .candidates
                .iter()
                .find(|c| c.admin_dir.as_deref() == Some(key));
            Some(
                candidate
                    .and_then(|c| c.worktree_path.clone())
                    .unwrap_or_else(|| key.to_string()),
            )
        })
        .collect();
    let removed_count = removed_paths.len();

    Ok(WorktreePruneResult {
        removed_count,
        removed_paths,
        stdout,
        stderr,
        message: format!("Pruned {removed_count} stale worktree metadata record(s)."),
        warnings: Vec::new(),
    })
}

/// Checks if a branch name is valid via Git's `check-ref-format`.
pub async fn verify_branch_name(
    runner: &GitCommandRunner,
    repo_path: &Path,
    branch: &str,
) -> Result<()> {
    check_branch_name_valid(runner, repo_path, branch).await
}

/// Resolves the short branch name of a `refs/heads/*` reference.
pub fn extract_short_branch_name(branch_ref: &str) -> Option<String> {
    short_branch_name(branch_ref)
}

/// Verifies that `target_path` is a valid, accessible worktree belonging to `repo_path`'s
/// shared Git common directory before opening it as a repository tab.
/// Uses lightweight porcelain + identity probing (no ignored-file scan).
pub async fn verify_worktree_open_path(
    runner: &GitCommandRunner,
    repo_path: &Path,
    target_path: &str,
) -> Result<String> {
    let trimmed = target_path.trim();
    if trimmed.is_empty() {
        return Err(GitError::InvalidInput {
            message: "Worktree path cannot be empty.".into(),
        });
    }
    let repo_identity = detect_worktree_identity(runner, repo_path).await?;
    let records = list_worktree_records_raw(runner, repo_path).await?;
    let target_canon =
        std::fs::canonicalize(trimmed).unwrap_or_else(|_| std::path::PathBuf::from(trimmed));
    let matched = records
        .into_iter()
        .find(|rec| {
            if rec.path.is_empty() {
                return false;
            }
            let rec_canon = std::fs::canonicalize(&rec.path)
                .unwrap_or_else(|_| std::path::PathBuf::from(&rec.path));
            super::path::paths_equal_platform(&rec_canon, &target_canon)
                || super::path::paths_equal_platform(Path::new(&rec.path), Path::new(trimmed))
        })
        .ok_or_else(|| GitError::StaleSnapshot {
            message: format!(
                "Worktree '{trimmed}' is no longer registered in this repository. Refresh the worktree list."
            ),
        })?;
    if matched.has_invalid_utf8 {
        return Err(GitError::InvalidInput {
            message: "Worktree path contains invalid UTF-8 bytes.".into(),
        });
    }
    if matched.is_corrupt {
        return Err(GitError::InvalidInput {
            message: "Worktree metadata is corrupt and cannot be opened safely.".into(),
        });
    }
    let path = Path::new(&matched.path);
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => {
            return Err(GitError::InvalidInput {
                message: "Worktree path exists but is not a directory.".into(),
            });
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(GitError::InvalidInput {
                message: "Worktree directory does not exist.".into(),
            });
        }
        Err(err) => {
            return Err(GitError::InvalidInput {
                message: format!("Worktree directory is inaccessible: {err}"),
            });
        }
    }
    if !matched.is_bare {
        match std::fs::symlink_metadata(path.join(".git")) {
            Ok(meta) if meta.is_dir() || meta.is_file() => {}
            _ => {
                return Err(GitError::InvalidInput {
                    message: "Worktree is missing a valid .git entry.".into(),
                });
            }
        }
    }
    let target_identity = detect_worktree_identity(runner, path).await?;
    if !super::path::paths_equal_platform(
        Path::new(&target_identity.common_dir),
        Path::new(&repo_identity.common_dir),
    ) {
        return Err(GitError::InvalidInput {
            message: "Worktree identity changed and no longer matches this repository.".into(),
        });
    }
    Ok(target_identity.root_path)
}
