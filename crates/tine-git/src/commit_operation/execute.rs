use std::path::Path;

use crate::cli::status::get_status;
use crate::cli::{GitCommandRunner, classify_stderr, format_command_for_log, redact_text};
use crate::error::{GitError, Result};
use crate::read::GixRepoHandle;
use crate::rebase::{
    OperationPauseReason, RepoOperationKind, RepoOperationState, inspect_repo_operation,
};
use crate::types::StatusSummary;

use super::preview::{
    operation_in_progress_label, repo_blockers, repo_identity, repo_state_in_progress_label,
    short_oid, validate_full_commit_oid,
};
use super::types::*;

fn status_is_clean(status: &StatusSummary) -> bool {
    status.conflicted.is_empty()
        && status.staged.is_empty()
        && status.unstaged.is_empty()
        && status.untracked.is_empty()
}

fn status_has_no_tracked_changes(status: &StatusSummary) -> bool {
    status.conflicted.is_empty() && status.staged.is_empty() && status.unstaged.is_empty()
}

fn status_changed_message(status: &StatusSummary) -> String {
    if !status.conflicted.is_empty() {
        return format!(
            "unresolved conflicts are present in {} file{}",
            status.conflicted.len(),
            if status.conflicted.len() == 1 {
                ""
            } else {
                "s"
            }
        );
    }
    if !status.staged.is_empty() {
        return "staged changes are present".into();
    }
    if !status.unstaged.is_empty() {
        return "unstaged changes are present".into();
    }
    if !status.untracked.is_empty() {
        return "untracked files are present".into();
    }
    "the working tree changed".into()
}

fn operation_kind_matches(kind: CommitOperationKind, operation: &RepoOperationState) -> bool {
    matches!(
        (kind, operation.kind),
        (
            CommitOperationKind::CherryPick,
            RepoOperationKind::CherryPick
        ) | (CommitOperationKind::Revert, RepoOperationKind::Revert)
    )
}

fn has_empty_marker(output: &crate::cli::CommandOutput) -> bool {
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        output.stderr
    )
    .to_ascii_lowercase();
    combined.contains("previous cherry-pick is now empty")
        || combined.contains("cherry-pick is now empty")
        || combined.contains("previous revert is now empty")
        || combined.contains("revert is now empty")
        || combined.contains("nothing to commit")
        || combined.contains("no changes added to commit")
        || combined.contains("empty commit")
}

fn empty_result_message(
    kind: CommitOperationKind,
    operation: Option<&RepoOperationState>,
) -> String {
    let base = match kind {
        CommitOperationKind::CherryPick => {
            "Cherry-pick produced no changes (the commit may already be applied). No commit was created."
        }
        CommitOperationKind::Revert => {
            "Revert produced no changes (the commit may already be reverted). No commit was created."
        }
    };
    if operation.is_some() {
        format!("{base} Use Skip to discard this step or Abort to cancel the operation.")
    } else {
        base.to_string()
    }
}

fn conflict_result_message(kind: CommitOperationKind, conflict_count: usize) -> String {
    format!(
        "{} paused with {} conflicted file{}. Resolve them in Local Changes, then Continue or Abort from the operation banner.",
        kind.label(),
        conflict_count,
        if conflict_count == 1 { "" } else { "s" }
    )
}

fn command_failed_error(
    runner: &GitCommandRunner,
    args: &[&str],
    output: &crate::cli::CommandOutput,
    stderr: &str,
) -> GitError {
    let display = format_command_for_log(runner.executable(), args);
    let message = stderr
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("git command exited with non-zero status")
        .trim()
        .to_string();
    let (code, retryable) = classify_stderr(stderr);
    GitError::CommandFailed {
        code,
        message,
        command: display,
        exit_code: Some(output.exit_code),
        stderr: stderr.to_string(),
        retryable,
    }
}

async fn read_head_oid(runner: &GitCommandRunner, workdir: &Path) -> Result<String> {
    let output = runner
        .run_read(workdir, &["rev-parse", "--verify", "HEAD"])
        .await?;
    let oid = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if oid.is_empty() {
        return Err(GitError::Internal(
            "Git did not report a HEAD commit after the operation.".into(),
        ));
    }
    Ok(oid)
}

fn validate_mainline(parents: &[String], requested: Option<u32>) -> Result<Option<u32>> {
    if parents.len() > 1 {
        let Some(parent) = requested else {
            return Err(GitError::InvalidInput {
                message: "Select a mainline parent before applying this merge commit.".into(),
            });
        };
        if parent == 0 || parent as usize > parents.len() {
            return Err(GitError::InvalidInput {
                message: format!(
                    "Mainline parent must be between 1 and {} for this merge commit.",
                    parents.len()
                ),
            });
        }
        Ok(Some(parent))
    } else {
        if requested.is_some() {
            return Err(GitError::InvalidInput {
                message: "A mainline parent is only valid for merge commits.".into(),
            });
        }
        Ok(None)
    }
}

pub async fn execute_commit_operation(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    workdir: &Path,
    git_dir: &Path,
    request: &CommitOperationRequest,
    session_active: bool,
) -> Result<CommitOperationResult> {
    validate_full_commit_oid(&request.source_oid)?;
    if request.kind == CommitOperationKind::Revert && request.record_source {
        return Err(GitError::InvalidInput {
            message: "The cherry-pick source record option (-x) is only available for cherry-pick."
                .into(),
        });
    }

    let current_identity = repo_identity(git_dir);
    if current_identity != request.expected_repo_identity {
        return Err(GitError::StaleSnapshot {
            message: "The repository changed since the preview. Review the operation again.".into(),
        });
    }

    let info = handle.repo_info()?;
    let static_blockers = repo_blockers(&info);
    if !static_blockers.is_empty() {
        return Err(GitError::InvalidInput {
            message: static_blockers
                .into_iter()
                .map(|blocker| blocker.message)
                .collect::<Vec<_>>()
                .join(" "),
        });
    }
    let Some(head_branch) = info.head_branch.clone() else {
        return Err(GitError::InvalidInput {
            message: "Detached HEAD is not supported. Check out a local branch first.".into(),
        });
    };
    let Some(head_before) = info.head_oid.clone() else {
        return Err(GitError::InvalidInput {
            message: "The repository has no commits on the checked-out branch yet.".into(),
        });
    };

    if head_before != request.expected_head_oid {
        return Err(GitError::StaleSnapshot {
            message: format!(
                "HEAD changed from {} to {} since the preview. Review the operation and confirm again.",
                short_oid(&request.expected_head_oid),
                short_oid(&head_before)
            ),
        });
    }
    if head_branch != request.expected_branch {
        return Err(GitError::StaleSnapshot {
            message: format!(
                "The checked-out branch changed from '{}' to '{}' since the preview. Review the operation and confirm again.",
                request.expected_branch, head_branch
            ),
        });
    }

    let metadata = handle
        .read_commit_metadata(&request.source_oid)
        .map_err(|_| GitError::InvalidInput {
            message: "The selected commit no longer exists or is not a commit.".into(),
        })?;
    let mainline = validate_mainline(&metadata.parents, request.mainline_parent)?;

    if session_active {
        return Err(GitError::InvalidInput {
            message: "An interactive rebase editor session is active. Finish or cancel it first."
                .into(),
        });
    }

    if let Some(operation) = inspect_repo_operation(runner, workdir, git_dir, Some(handle)).await? {
        let label = operation_in_progress_label(&operation);
        return Err(GitError::StaleSnapshot {
            message: format!(
                "The Git operation state changed since the preview: a {label} operation is in progress."
            ),
        });
    }
    if let Some(label) = repo_state_in_progress_label(info.state) {
        return Err(GitError::StaleSnapshot {
            message: format!(
                "The Git operation state changed since the preview: a {label} operation is in progress."
            ),
        });
    }

    let status_before = get_status(runner, workdir).await?;
    if !status_is_clean(&status_before) {
        return Err(GitError::StaleSnapshot {
            message: format!(
                "The working tree state changed since the preview: {}. Commit or stash your changes and confirm again.",
                status_changed_message(&status_before)
            ),
        });
    }

    let owned_args: Vec<String> = match request.kind {
        CommitOperationKind::CherryPick => {
            let mut args = vec!["cherry-pick".to_string()];
            if request.record_source {
                args.push("-x".into());
            }
            if let Some(parent) = mainline {
                args.push("-m".into());
                args.push(parent.to_string());
            }
            args.push(metadata.oid.clone());
            args
        }
        CommitOperationKind::Revert => {
            let mut args = vec!["revert".to_string(), "--no-edit".to_string()];
            if let Some(parent) = mainline {
                args.push("-m".into());
                args.push(parent.to_string());
            }
            args.push(metadata.oid.clone());
            args
        }
    };
    if owned_args.is_empty() {
        return Err(GitError::Internal(
            "commit operation produced no Git arguments".into(),
        ));
    }
    let arg_refs: Vec<&str> = owned_args.iter().map(String::as_str).collect();
    let envs = [
        ("GIT_EDITOR", ":"),
        ("GIT_SEQUENCE_EDITOR", ":"),
        ("GIT_MERGE_AUTOEDIT", "no"),
    ];
    let output = runner.run_write_capture(workdir, &arg_refs, &envs).await?;
    let stderr = redact_text(&output.stderr);
    let output_for_marker = crate::cli::CommandOutput {
        stdout: output.stdout.clone(),
        stderr: stderr.clone(),
        exit_code: output.exit_code,
    };

    let head_after = read_head_oid(runner, workdir).await?;
    let after_operation = inspect_repo_operation(runner, workdir, git_dir, Some(handle)).await?;
    let status_after = get_status(runner, workdir).await?;

    if output.exit_code == 0 {
        if let Some(operation) = after_operation
            .as_ref()
            .filter(|operation| operation_kind_matches(request.kind, operation))
        {
            if operation.conflict_count > 0 {
                return Ok(CommitOperationResult {
                    kind: request.kind,
                    outcome: CommitOperationOutcomeKind::PausedConflict,
                    message: conflict_result_message(request.kind, operation.conflict_count),
                    head_oid: Some(head_after),
                    new_commit_oid: None,
                    new_commit_short_oid: None,
                    new_commit_subject: None,
                    operation: Some(operation.clone()),
                    conflict_count: operation.conflict_count,
                });
            }
            if operation.pause_reason == Some(OperationPauseReason::Empty) {
                let message = empty_result_message(request.kind, Some(operation));
                return Ok(CommitOperationResult {
                    kind: request.kind,
                    outcome: CommitOperationOutcomeKind::Empty,
                    message,
                    head_oid: Some(head_after),
                    new_commit_oid: None,
                    new_commit_short_oid: None,
                    new_commit_subject: None,
                    operation: Some(operation.clone()),
                    conflict_count: 0,
                });
            }
        }
        if head_after == head_before {
            return Err(command_failed_error(
                runner,
                &arg_refs,
                &output_for_marker,
                &stderr,
            ));
        }
        let new_metadata = handle.read_commit_metadata(&head_after).ok();
        let new_short = new_metadata
            .as_ref()
            .map(|meta| meta.short_oid.clone())
            .unwrap_or_else(|| short_oid(&head_after));
        let new_subject = new_metadata.as_ref().map(|meta| meta.subject.clone());
        let message = match request.kind {
            CommitOperationKind::CherryPick => {
                format!("Cherry-pick completed as new commit {new_short}.")
            }
            CommitOperationKind::Revert => format!("Revert completed as new commit {new_short}."),
        };
        return Ok(CommitOperationResult {
            kind: request.kind,
            outcome: CommitOperationOutcomeKind::Completed,
            message,
            head_oid: Some(head_after.clone()),
            new_commit_oid: Some(head_after),
            new_commit_short_oid: Some(new_short),
            new_commit_subject: new_subject,
            operation: None,
            conflict_count: 0,
        });
    }

    if let Some(operation) = after_operation
        .as_ref()
        .filter(|operation| operation_kind_matches(request.kind, operation))
    {
        let conflict_count = operation.conflict_count.max(status_after.conflicted.len());
        if conflict_count > 0 {
            let mut paused = operation.clone();
            paused.conflict_count = conflict_count;
            return Ok(CommitOperationResult {
                kind: request.kind,
                outcome: CommitOperationOutcomeKind::PausedConflict,
                message: conflict_result_message(request.kind, conflict_count),
                head_oid: Some(head_after),
                new_commit_oid: None,
                new_commit_short_oid: None,
                new_commit_subject: None,
                operation: Some(paused),
                conflict_count,
            });
        }
        if operation.pause_reason == Some(OperationPauseReason::Empty)
            || (status_has_no_tracked_changes(&status_after) && head_after == head_before)
        {
            let message = empty_result_message(request.kind, Some(operation));
            return Ok(CommitOperationResult {
                kind: request.kind,
                outcome: CommitOperationOutcomeKind::Empty,
                message,
                head_oid: Some(head_after),
                new_commit_oid: None,
                new_commit_short_oid: None,
                new_commit_subject: None,
                operation: Some(operation.clone()),
                conflict_count: 0,
            });
        }
    }

    if after_operation.is_none()
        && head_after == head_before
        && status_has_no_tracked_changes(&status_after)
        && has_empty_marker(&output_for_marker)
    {
        let message = empty_result_message(request.kind, None);
        return Ok(CommitOperationResult {
            kind: request.kind,
            outcome: CommitOperationOutcomeKind::Empty,
            message,
            head_oid: Some(head_after),
            new_commit_oid: None,
            new_commit_short_oid: None,
            new_commit_subject: None,
            operation: None,
            conflict_count: 0,
        });
    }

    Err(command_failed_error(
        runner,
        &arg_refs,
        &output_for_marker,
        &stderr,
    ))
}
