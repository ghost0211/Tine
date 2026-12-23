use std::path::Path;

use crate::cli::GitCommandRunner;
use crate::cli::status::get_status;
use crate::error::{GitError, Result};
use crate::read::GixRepoHandle;

use super::todo::parse_todo;
use super::types::{
    OperationAction, OperationPauseReason, RebaseTodoAction, RepoOperationKind, RepoOperationState,
};

fn read_trimmed(path: &Path) -> Option<String> {
    std::fs::read_to_string(path)
        .ok()
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

fn read_u32(path: &Path) -> Option<u32> {
    read_trimmed(path).and_then(|value| value.parse::<u32>().ok())
}

fn first_line(path: &Path) -> Option<String> {
    read_trimmed(path).and_then(|value| value.lines().next().map(str::to_string))
}

fn current_branch_from_head_file(git_dir: &Path) -> Option<String> {
    let head = std::fs::read_to_string(git_dir.join("HEAD")).ok()?;
    let head = head.trim();
    head.strip_prefix("ref: refs/heads/").map(str::to_string)
}

fn normalize_rebase_head_name(value: &str) -> Option<String> {
    if let Some(branch) = value.strip_prefix("refs/heads/") {
        Some(branch.to_string())
    } else if !value.is_empty() && value != "detached HEAD" {
        Some(value.to_string())
    } else {
        None
    }
}

fn lenient_todo_lines(path: &Path) -> Vec<String> {
    std::fs::read_to_string(path)
        .map(|text| {
            text.lines()
                .map(str::trim)
                .filter(|line| !line.is_empty() && !line.starts_with('#'))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn commit_summary(handle: Option<&GixRepoHandle>, oid: &str) -> (Option<String>, Option<String>) {
    let short = Some(oid.chars().take(7).collect::<String>()).filter(|value| !value.is_empty());
    let Some(handle) = handle else {
        return (short, None);
    };
    match handle.read_commit_metadata(oid) {
        Ok(metadata) => (Some(metadata.short_oid), Some(metadata.subject)),
        Err(_) => (short, None),
    }
}

fn apply_commit_identity(
    state: &mut RepoOperationState,
    handle: Option<&GixRepoHandle>,
    oid: Option<String>,
    fallback_subject: Option<String>,
) {
    let Some(oid) = oid else {
        return;
    };
    let (short, subject) = commit_summary(handle, &oid);
    state.stopped_short_oid = short;
    state.stopped_subject = subject.or(fallback_subject);
    state.stopped_oid = Some(oid);
}

async fn inspect_rebase(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    handle: Option<&GixRepoHandle>,
) -> Result<RepoOperationState> {
    let status = get_status(runner, workdir).await?;
    let conflict_count = status.conflicted.len();
    let rebase_merge = git_dir.join("rebase-merge");
    let rebase_apply = git_dir.join("rebase-apply");
    let interactive = rebase_merge.is_dir();

    let mut progress_current = None;
    let mut progress_total = None;
    let mut head_branch = None;
    let mut stopped_oid = None;
    let mut last_done_action = None;
    let mut last_done_subject = None;
    let mut is_edit_pause = false;

    if interactive {
        head_branch = read_trimmed(&rebase_merge.join("head-name"))
            .and_then(|value| normalize_rebase_head_name(&value));
        let done = std::fs::read_to_string(rebase_merge.join("done")).unwrap_or_default();
        let done_entries = parse_todo(&done)
            .map(|todo| todo.entries)
            .unwrap_or_default();
        let done_lines = lenient_todo_lines(&rebase_merge.join("done"));
        let remaining_lines = lenient_todo_lines(&rebase_merge.join("git-rebase-todo"));
        let current = read_u32(&rebase_merge.join("msgnum"))
            .or_else(|| Some(done_entries.len() as u32).filter(|size| *size > 0));
        let total = read_u32(&rebase_merge.join("end")).or_else(|| {
            let computed = done_lines.len() + remaining_lines.len();
            (computed > 0).then_some(computed as u32)
        });
        progress_total = total;
        progress_current = match (current, total) {
            (Some(current), Some(total)) => Some(current.min(total)),
            (current, total) => current.or(total),
        };
        if let Some(last) = done_entries.last() {
            last_done_action = Some(last.action);
            if !last.subject.is_empty() {
                last_done_subject = Some(last.subject.clone());
            }
        }
        if let Some(stopped) = read_trimmed(&rebase_merge.join("stopped-sha")) {
            stopped_oid = Some(stopped);
        } else if let Some(rebase_head) = first_line(&git_dir.join("REBASE_HEAD")) {
            stopped_oid = Some(rebase_head);
        }
        is_edit_pause = rebase_merge.join("amend").exists()
            || (stopped_oid.is_some() && last_done_action == Some(RebaseTodoAction::Edit));
    } else if rebase_apply.is_dir() {
        head_branch = read_trimmed(&rebase_apply.join("head-name"))
            .and_then(|value| normalize_rebase_head_name(&value))
            .or_else(|| current_branch_from_head_file(git_dir));
        let next = read_u32(&rebase_apply.join("next"));
        let last = read_u32(&rebase_apply.join("last"));
        if let (Some(next), Some(last)) = (next, last) {
            progress_current = Some(next.min(last));
            progress_total = Some(last);
        }
        stopped_oid = first_line(&git_dir.join("REBASE_HEAD"));
    }

    let pause_reason = if conflict_count > 0 {
        Some(OperationPauseReason::Conflict)
    } else if interactive && stopped_oid.is_some() {
        if is_edit_pause {
            Some(OperationPauseReason::Edit)
        } else {
            Some(OperationPauseReason::Stopped)
        }
    } else if stopped_oid.is_some() {
        Some(OperationPauseReason::Stopped)
    } else {
        None
    };

    let mut state = RepoOperationState {
        kind: RepoOperationKind::Rebase,
        interactive,
        pause_reason,
        progress_current,
        progress_total,
        stopped_oid: None,
        stopped_short_oid: None,
        stopped_subject: None,
        head_branch,
        can_continue: true,
        can_skip: true,
        can_abort: true,
        conflict_count,
    };
    apply_commit_identity(&mut state, handle, stopped_oid, last_done_subject);
    Ok(state)
}

async fn inspect_other_operation(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    handle: Option<&GixRepoHandle>,
    kind: RepoOperationKind,
    head_oid_file: &Path,
) -> Result<RepoOperationState> {
    let status = get_status(runner, workdir).await?;
    let conflict_count = status.conflicted.len();
    let no_tracked_changes =
        status.staged.is_empty() && status.unstaged.is_empty() && status.conflicted.is_empty();
    // A sequencer without a current commit can be waiting to start the next step.
    let empty_pause = head_oid_file.is_file()
        && no_tracked_changes
        && matches!(
            kind,
            RepoOperationKind::CherryPick | RepoOperationKind::Revert
        );
    let pause_reason = if conflict_count > 0 {
        Some(OperationPauseReason::Conflict)
    } else if empty_pause {
        Some(OperationPauseReason::Empty)
    } else {
        Some(OperationPauseReason::Stopped)
    };
    let mut state = RepoOperationState {
        kind,
        interactive: false,
        pause_reason,
        progress_current: None,
        progress_total: None,
        stopped_oid: None,
        stopped_short_oid: None,
        stopped_subject: None,
        head_branch: current_branch_from_head_file(git_dir),
        can_continue: !empty_pause,
        can_skip: matches!(
            kind,
            RepoOperationKind::CherryPick | RepoOperationKind::Revert
        ),
        can_abort: true,
        conflict_count,
    };
    let stopped_oid = first_line(head_oid_file);
    apply_commit_identity(&mut state, handle, stopped_oid, None);
    Ok(state)
}

/// Inspects on-disk Git metadata so operations survive application restarts.
pub async fn inspect_repo_operation(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    handle: Option<&GixRepoHandle>,
) -> Result<Option<RepoOperationState>> {
    if git_dir.join("rebase-merge").is_dir() || git_dir.join("rebase-apply").is_dir() {
        return inspect_rebase(runner, workdir, git_dir, handle)
            .await
            .map(Some);
    }
    let merge_head = git_dir.join("MERGE_HEAD");
    if merge_head.is_file() {
        return inspect_other_operation(
            runner,
            workdir,
            git_dir,
            handle,
            RepoOperationKind::Merge,
            &merge_head,
        )
        .await
        .map(Some);
    }
    let cherry_head = git_dir.join("CHERRY_PICK_HEAD");
    if cherry_head.is_file() {
        return inspect_other_operation(
            runner,
            workdir,
            git_dir,
            handle,
            RepoOperationKind::CherryPick,
            &cherry_head,
        )
        .await
        .map(Some);
    }
    let revert_head = git_dir.join("REVERT_HEAD");
    if revert_head.is_file() {
        return inspect_other_operation(
            runner,
            workdir,
            git_dir,
            handle,
            RepoOperationKind::Revert,
            &revert_head,
        )
        .await
        .map(Some);
    }
    let sequencer_todo = git_dir.join("sequencer/todo");
    if sequencer_todo.is_file() {
        let kind = lenient_todo_lines(&sequencer_todo)
            .first()
            .and_then(|line| line.split_whitespace().next().map(str::to_string))
            .map(|command| {
                if command == "revert" {
                    RepoOperationKind::Revert
                } else {
                    RepoOperationKind::CherryPick
                }
            })
            .unwrap_or(RepoOperationKind::CherryPick);
        let probe = match kind {
            RepoOperationKind::Revert => revert_head,
            _ => cherry_head,
        };
        return inspect_other_operation(runner, workdir, git_dir, handle, kind, &probe)
            .await
            .map(Some);
    }
    Ok(None)
}

/// Applies Continue/Skip/Abort to merge, cherry-pick, or revert operations.
pub async fn apply_operation_action(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    handle: Option<&GixRepoHandle>,
    action: OperationAction,
) -> Result<Option<RepoOperationState>> {
    apply_checked_operation_action(runner, workdir, git_dir, handle, action, None).await
}

/// A banner can outlive the operation it describes if another Git client intervenes.
/// Continue can follow staging in another client, but destructive actions
/// need fresh confirmation after conflict resolution or a change of step.
pub fn validate_operation_snapshot(
    op: &RepoOperationState,
    state: &RepoOperationState,
    action: OperationAction,
) -> Result<()> {
    if op.kind != state.kind
        || op.stopped_oid != state.stopped_oid
        || op.head_branch != state.head_branch
        || op.interactive != state.interactive
        || op.progress_current != state.progress_current
        || op.progress_total != state.progress_total
        || (action != OperationAction::Continue
            && (op.conflict_count != state.conflict_count || op.pause_reason != state.pause_reason))
    {
        return Err(GitError::StaleSnapshot {
            message: "The Git operation changed. Review the updated banner before continuing."
                .into(),
        });
    }
    Ok(())
}

pub async fn apply_checked_operation_action(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    handle: Option<&GixRepoHandle>,
    action: OperationAction,
    expected: Option<&RepoOperationState>,
) -> Result<Option<RepoOperationState>> {
    let Some(state) = inspect_repo_operation(runner, workdir, git_dir, handle).await? else {
        return Err(GitError::InvalidInput {
            message: "No Git operation is in progress.".into(),
        });
    };
    if let Some(expected) = expected {
        validate_operation_snapshot(expected, &state, action)?;
    }
    if state.kind == RepoOperationKind::Rebase {
        return Err(GitError::InvalidInput {
            message: "Use the Rebase controls to continue, skip, or abort this rebase.".into(),
        });
    }
    if action == OperationAction::Continue && state.conflict_count > 0 {
        return Err(GitError::InvalidInput {
            message: "Resolve all conflicts and stage the files before continuing.".into(),
        });
    }
    if action == OperationAction::Continue
        && state.pause_reason == Some(OperationPauseReason::Empty)
    {
        return Err(GitError::InvalidInput {
            message: match state.kind {
                RepoOperationKind::CherryPick => {
                    "This cherry-pick produced no changes. Use Skip to discard it or Abort to cancel the operation."
                }
                RepoOperationKind::Revert => {
                    "This revert produced no changes. Use Skip to discard it or Abort to cancel the operation."
                }
                _ => "This operation produced no changes. Use Skip or Abort instead.",
            }
            .into(),
        });
    }
    if action == OperationAction::Skip && !state.can_skip {
        return Err(GitError::InvalidInput {
            message: "This operation does not support skipping.".into(),
        });
    }

    let (program, flag) = match (state.kind, action) {
        (RepoOperationKind::Merge, OperationAction::Continue) => ("merge", "--continue"),
        (RepoOperationKind::Merge, OperationAction::Abort) => ("merge", "--abort"),
        (RepoOperationKind::CherryPick, OperationAction::Continue) => ("cherry-pick", "--continue"),
        (RepoOperationKind::CherryPick, OperationAction::Skip) => ("cherry-pick", "--skip"),
        (RepoOperationKind::CherryPick, OperationAction::Abort) => ("cherry-pick", "--abort"),
        (RepoOperationKind::Revert, OperationAction::Continue) => ("revert", "--continue"),
        (RepoOperationKind::Revert, OperationAction::Skip) => ("revert", "--skip"),
        (RepoOperationKind::Revert, OperationAction::Abort) => ("revert", "--abort"),
        (RepoOperationKind::Merge, OperationAction::Skip) => {
            return Err(GitError::InvalidInput {
                message: "This operation does not support skipping.".into(),
            });
        }
        (RepoOperationKind::Rebase, _) => unreachable!("rebase was rejected above"),
    };

    let result = runner
        .run_write_with_env(
            workdir,
            &[program, flag],
            None,
            &[("GIT_EDITOR", ":"), ("GIT_SEQUENCE_EDITOR", ":")],
        )
        .await;

    let after = inspect_repo_operation(runner, workdir, git_dir, handle).await?;
    match result {
        Ok(_) => Ok(after),
        Err(err) => {
            if matches!(
                err,
                GitError::CommandFailed {
                    exit_code: Some(1),
                    ..
                }
            ) && action != OperationAction::Abort
                && after.as_ref().is_some_and(|op| {
                    op.kind == state.kind
                        && (action == OperationAction::Continue
                            || op.stopped_oid != state.stopped_oid)
                        && matches!(
                            op.pause_reason,
                            Some(OperationPauseReason::Conflict | OperationPauseReason::Empty)
                        )
                })
            {
                Ok(after)
            } else {
                Err(err)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_rebase_head_names() {
        assert_eq!(
            normalize_rebase_head_name("refs/heads/feature/demo"),
            Some("feature/demo".to_string())
        );
        assert_eq!(normalize_rebase_head_name("detached HEAD"), None);
    }
}
