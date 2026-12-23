use serde::{Deserialize, Serialize};

use crate::rebase::types::RepoOperationKind;

/// Maximum length for user-provided worktree paths, branch names, or lock reasons.
pub const MAX_WORKTREE_FIELD_LEN: usize = 2048;

/// Maximum concurrent read-only per-worktree status probes during listing.
pub const MAX_CONCURRENT_WORKTREE_PROBES: usize = 4;

/// Default timeout for worktree creation (supports large checkouts cleanly).
pub const WORKTREE_CREATE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);

/// Git identity paths distinguishing worktree root, per-worktree git dir, and shared common dir.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeIdentityInfo {
    /// Working tree root (`None` for bare repositories).
    pub worktree_path: Option<String>,
    /// Canonical working tree root or git dir for bare repositories.
    pub root_path: String,
    /// Worktree-specific Git directory (`.git` for main, `.git/worktrees/<name>` for linked).
    pub git_dir: String,
    /// Repository-wide shared Git common directory (objects, refs, stash, worktree registry).
    pub common_dir: String,
    pub is_main: bool,
    pub is_bare: bool,
    pub is_linked: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeStateFlags {
    pub main: bool,
    pub current: bool,
    pub bare: bool,
    pub linked: bool,
    pub detached: bool,
    pub unborn: bool,
    pub locked: bool,
    pub prunable: bool,
    pub missing: bool,
    pub inaccessible: bool,
    pub corrupt: bool,
    pub dirty: bool,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
    pub conflicted: bool,
    pub operation_in_progress: bool,
    pub unavailable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeActionAvailability {
    pub enabled: bool,
    pub reason: Option<String>,
}

impl WorktreeActionAvailability {
    pub fn allow() -> Self {
        Self {
            enabled: true,
            reason: None,
        }
    }

    pub fn deny(reason: impl Into<String>) -> Self {
        Self {
            enabled: false,
            reason: Some(reason.into()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeActionCapabilities {
    pub open_in_tab: WorktreeActionAvailability,
    pub lock: WorktreeActionAvailability,
    pub unlock: WorktreeActionAvailability,
    pub move_worktree: WorktreeActionAvailability,
    pub remove: WorktreeActionAvailability,
    pub prune: WorktreeActionAvailability,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeEntry {
    pub path: String,
    pub raw_path: String,
    pub canonical_path: Option<String>,
    pub git_dir: Option<String>,
    pub common_dir: String,
    pub is_main: bool,
    pub is_current: bool,
    pub is_bare: bool,
    pub is_linked: bool,
    pub is_open_in_tine: bool,
    pub head_oid: Option<String>,
    pub short_oid: Option<String>,
    pub head_branch: Option<String>,
    pub branch_ref: Option<String>,
    pub is_detached: bool,
    pub is_unborn: bool,
    pub is_locked: bool,
    pub lock_reason: Option<String>,
    pub is_prunable: bool,
    pub prune_reason: Option<String>,
    pub is_missing: bool,
    pub is_inaccessible: bool,
    pub is_corrupt: bool,
    pub has_staged: bool,
    pub has_unstaged: bool,
    pub has_untracked: bool,
    pub has_conflicts: bool,
    pub is_dirty: bool,
    pub staged_count: usize,
    pub unstaged_count: usize,
    pub untracked_count: usize,
    pub conflict_count: usize,
    pub operation_in_progress: Option<RepoOperationKind>,
    pub unavailable_reason: Option<String>,
    pub has_invalid_utf8: bool,
    pub unknown_fields: Vec<String>,
    pub flags: WorktreeStateFlags,
    pub actions: WorktreeActionCapabilities,
}

/// Snapshot capturing a worktree's identity and mutable state between preview and confirmation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeSnapshot {
    pub repo_identity: String,
    pub worktree_path: String,
    pub canonical_path: Option<String>,
    pub git_dir: Option<String>,
    pub common_dir: String,
    pub is_main: bool,
    pub is_bare: bool,
    pub head_oid: Option<String>,
    pub head_branch: Option<String>,
    pub is_detached: bool,
    pub is_unborn: bool,
    pub is_locked: bool,
    pub lock_reason: Option<String>,
    pub is_prunable: bool,
    pub prune_reason: Option<String>,
    pub is_missing: bool,
    pub is_inaccessible: bool,
    pub is_corrupt: bool,
    pub staged_count: usize,
    pub unstaged_count: usize,
    pub untracked_count: usize,
    pub ignored_count: usize,
    pub conflict_count: usize,
    pub operation_kind: Option<RepoOperationKind>,
    pub has_detached_unique_commit: bool,
    pub initialized_submodules: Vec<String>,
    pub snapshot_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeDetail {
    pub entry: WorktreeEntry,
    pub head_subject: Option<String>,
    pub ignored_count: usize,
    pub has_ignored_files: bool,
    pub has_detached_unique_commit: bool,
    pub has_initialized_submodules: bool,
    pub initialized_submodule_paths: Vec<String>,
    pub removal_blockers: Vec<String>,
    pub move_blockers: Vec<String>,
    pub safety_warnings: Vec<String>,
    pub snapshot: WorktreeSnapshot,
    pub common_dir_matches_repo: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WorktreeCreateMode {
    ExistingBranch,
    NewBranch,
    TrackRemoteBranch,
    Detached,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeCreateRequest {
    pub mode: WorktreeCreateMode,
    pub target_path: String,
    pub branch_name: Option<String>,
    pub start_point: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeCreatePreview {
    pub target_path: String,
    pub resolved_path: String,
    pub mode: WorktreeCreateMode,
    pub branch_name: Option<String>,
    pub resolved_start_oid: Option<String>,
    pub resolved_start_short_oid: Option<String>,
    pub resolved_start_subject: Option<String>,
    pub resolved_upstream: Option<String>,
    pub occupied_by_path: Option<String>,
    pub valid: bool,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeActionResult {
    pub path: String,
    pub new_path: Option<String>,
    pub branch: Option<String>,
    pub head_oid: Option<String>,
    pub message: String,
    pub warnings: Vec<String>,
    #[serde(default)]
    pub config_migration_failed: bool,
    #[serde(default)]
    pub config_migration_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreePruneCandidate {
    pub worktree_path: Option<String>,
    pub admin_dir: Option<String>,
    pub reason: String,
    pub is_locked: bool,
    pub lock_reason: Option<String>,
    pub is_missing: bool,
    pub is_inaccessible: bool,
    pub is_corrupt: bool,
    pub is_prunable: bool,
    pub raw_line: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreePrunePreview {
    pub common_dir: String,
    pub expire: Option<String>,
    pub effective_expire_label: String,
    pub candidates: Vec<WorktreePruneCandidate>,
    pub protected_entries: Vec<WorktreePruneCandidate>,
    pub snapshot_id: String,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreePruneResult {
    pub removed_count: usize,
    pub removed_paths: Vec<String>,
    pub stdout: String,
    pub stderr: String,
    pub message: String,
    pub warnings: Vec<String>,
}
