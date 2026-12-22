use std::path::Path;

use crate::cli::GitCommandRunner;
use crate::cli::diff::get_commit_detail;
use crate::cli::status::get_status;
use crate::error::{GitError, Result};
use crate::read::GixRepoHandle;
use crate::rebase::{RepoOperationKind, RepoOperationState, inspect_repo_operation};
use crate::types::{CommitFileChange, RefInfo, RepoInfo, RepoState};

use super::types::*;

pub(crate) fn validate_full_commit_oid(oid: &str) -> Result<()> {
    if (oid.len() != 40 && oid.len() != 64) || !oid.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(GitError::InvalidInput {
            message: "Select a full commit SHA from the commit history.".into(),
        });
    }
    Ok(())
}

pub(crate) fn repo_identity(git_dir: &Path) -> String {
    std::fs::canonicalize(git_dir)
        .unwrap_or_else(|_| git_dir.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

pub(crate) fn short_oid(oid: &str) -> String {
    oid[..oid.len().min(7)].to_string()
}

pub(crate) fn operation_in_progress_label(state: &RepoOperationState) -> &'static str {
    match state.kind {
        RepoOperationKind::Rebase => "rebase",
        RepoOperationKind::Merge => "merge",
        RepoOperationKind::CherryPick => "cherry-pick",
        RepoOperationKind::Revert => "revert",
    }
}

pub(crate) fn repo_state_in_progress_label(state: RepoState) -> Option<&'static str> {
    match state {
        RepoState::Clean => None,
        RepoState::Merging => Some("merge"),
        RepoState::Rebasing | RepoState::RebasingInteractive => Some("rebase"),
        RepoState::CherryPicking => Some("cherry-pick"),
        RepoState::Reverting => Some("revert"),
        RepoState::Bisecting => Some("bisect"),
        RepoState::ApplyMailbox => Some("apply-mailbox"),
    }
}

pub(crate) fn repo_blockers(info: &RepoInfo) -> Vec<CommitOperationBlocker> {
    let mut blockers = Vec::new();
    if info.is_bare {
        blockers.push(CommitOperationBlocker::new(
            CommitOperationBlockerCode::BareRepository,
            "Bare repositories do not have a working tree for this operation.",
        ));
        return blockers;
    }
    match (&info.head_oid, info.is_detached, &info.head_branch) {
        (None, _, _) => blockers.push(CommitOperationBlocker::new(
            CommitOperationBlockerCode::UnbornHead,
            "The repository has no commits on the checked-out branch yet.",
        )),
        (Some(_), true, _) | (Some(_), _, None) => blockers.push(CommitOperationBlocker::new(
            CommitOperationBlockerCode::DetachedHead,
            "Detached HEAD is not supported. Check out a local branch first.",
        )),
        _ => {}
    }
    blockers
}

fn load_parents(
    handle: &GixRepoHandle,
    parent_oids: &[String],
    refs: &[RefInfo],
) -> Vec<MainlineParent> {
    let mut parents = Vec::with_capacity(parent_oids.len());
    for (index, oid) in parent_oids.iter().enumerate() {
        let metadata = handle.read_commit_metadata(oid).ok();
        let parent_refs = refs
            .iter()
            .filter(|reference| reference.target_oid == *oid)
            .cloned()
            .collect();
        let (parent_oid, parent_short, subject) = match metadata {
            Some(meta) => (meta.oid, meta.short_oid, meta.subject),
            None => (
                oid.clone(),
                short_oid(oid),
                "(parent commit unavailable)".into(),
            ),
        };
        parents.push(MainlineParent {
            number: (index + 1) as u32,
            oid: parent_oid,
            short_oid: parent_short,
            subject,
            refs: parent_refs,
        });
    }
    parents
}

pub async fn preview_commit_operation(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    workdir: Option<&Path>,
    git_dir: &Path,
    request: &CommitOperationPreviewRequest,
    session_active: bool,
) -> Result<CommitOperationPreview> {
    validate_full_commit_oid(&request.source_oid)?;
    let metadata = handle
        .read_commit_metadata(&request.source_oid)
        .map_err(|_| GitError::InvalidInput {
            message: "The selected commit no longer exists in this repository.".into(),
        })?;
    let info = handle.repo_info()?;
    let refs = handle.list_refs().unwrap_or_default();

    let parents = load_parents(handle, &metadata.parents, &refs);
    let is_merge = metadata.parents.len() > 1;
    let is_root = metadata.parents.is_empty();

    let mut blockers = repo_blockers(&info);
    if session_active {
        blockers.push(CommitOperationBlocker::new(
            CommitOperationBlockerCode::ActiveSession,
            "An interactive rebase editor session is active. Finish or cancel it first.",
        ));
    }

    if let Some(workdir) = workdir {
        if let Some(operation) =
            inspect_repo_operation(runner, workdir, git_dir, Some(handle)).await?
        {
            let label = operation_in_progress_label(&operation);
            blockers.push(CommitOperationBlocker::new(
                CommitOperationBlockerCode::OperationInProgress,
                format!(
                    "A Git {label} operation is already in progress. Finish or abort it first."
                ),
            ));
        } else if let Some(label) = repo_state_in_progress_label(info.state) {
            blockers.push(CommitOperationBlocker::new(
                CommitOperationBlockerCode::OperationInProgress,
                format!(
                    "A Git {label} operation is already in progress. Finish or abort it first."
                ),
            ));
        }

        let status = get_status(runner, workdir).await?;
        if !status.conflicted.is_empty() {
            blockers.push(CommitOperationBlocker::new(
                CommitOperationBlockerCode::UnresolvedConflicts,
                format!(
                    "{} unresolved conflict{} in the working tree. Resolve and stage them first.",
                    status.conflicted.len(),
                    if status.conflicted.len() == 1 {
                        ""
                    } else {
                        "s"
                    }
                ),
            ));
        }
        if !status.staged.is_empty() {
            blockers.push(CommitOperationBlocker::new(
                CommitOperationBlockerCode::StagedChanges,
                "Staged changes are present. Commit or stash them before this operation.",
            ));
        }
        if !status.unstaged.is_empty() {
            blockers.push(CommitOperationBlocker::new(
                CommitOperationBlockerCode::UnstagedChanges,
                "Unstaged changes are present. Commit or stash them before this operation.",
            ));
        }
        if !status.untracked.is_empty() {
            blockers.push(CommitOperationBlocker::new(
                CommitOperationBlockerCode::UntrackedFiles,
                "Untracked files are present. Move, commit, or stash them before this operation.",
            ));
        }
    } else if let Some(label) = repo_state_in_progress_label(info.state) {
        blockers.push(CommitOperationBlocker::new(
            CommitOperationBlockerCode::OperationInProgress,
            format!("A Git {label} operation is already in progress. Finish or abort it first."),
        ));
    }

    if is_merge {
        blockers.push(CommitOperationBlocker::new(
            CommitOperationBlockerCode::MainlineRequired,
            "Select a mainline parent before applying this merge commit.",
        ));
    }

    let diff_repo_path = workdir.unwrap_or(git_dir);
    let detail = get_commit_detail(handle, runner, diff_repo_path, &metadata.oid).await?;
    let changed_files: Vec<CommitFileChange> = detail.files;
    let additions = changed_files
        .iter()
        .filter_map(|file| file.additions)
        .sum::<u32>();
    let deletions = changed_files
        .iter()
        .filter_map(|file| file.deletions)
        .sum::<u32>();
    let target_head_short_oid = info.head_oid.as_deref().map(short_oid);

    let can_execute = blockers.is_empty();
    Ok(CommitOperationPreview {
        repo_identity: repo_identity(git_dir),
        kind: request.kind,
        source_oid: metadata.oid,
        source_short_oid: metadata.short_oid,
        source_subject: metadata.subject,
        source_body: metadata.body,
        source_author_name: metadata.author_name,
        source_author_email: metadata.author_email,
        source_author_time: metadata.author_time,
        source_commit_time: metadata.commit_time,
        target_branch: info.head_branch,
        target_head_oid: info.head_oid,
        target_head_short_oid,
        is_bare: info.is_bare,
        is_root,
        is_merge,
        requires_mainline_parent: is_merge,
        parents,
        changed_files,
        additions,
        deletions,
        blockers,
        can_execute,
        supports_record_source: request.kind == CommitOperationKind::CherryPick,
    })
}
