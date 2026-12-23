use serde::{Deserialize, Serialize};

use crate::cli::network::NetworkErrorKind;
use crate::cli::proxy::{ProxyConfig, ProxyMode};
use crate::error::SerializableError;
use crate::rebase::types::RepoOperationKind;

/// Maximum recursion depth allowed for nested submodule traversal or batch operations.
pub const MAX_SUBMODULE_DEPTH: usize = 8;

/// Maximum number of submodules processed in a single recursive scan or batch request.
pub const MAX_SUBMODULE_BATCH_COUNT: usize = 128;

/// Individual combinable status flags for a Git submodule.
/// Multiple flags may be true simultaneously (for example, `commit_changed` and `modified`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleStateFlags {
    pub uninitialized: bool,
    pub initialized: bool,
    pub clean: bool,
    pub commit_changed: bool,
    pub modified: bool,
    pub untracked: bool,
    pub conflicted: bool,
    pub missing: bool,
    pub invalid_configuration: bool,
    pub unavailable: bool,
}

/// Origin of the effective HTTP/HTTPS proxy policy used for a submodule operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SubmoduleProxySource {
    SubmoduleOverride,
    InheritedParent,
    FollowSystem,
}

/// Redacted summary of the proxy configuration that will apply to a submodule.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleProxyInfo {
    pub mode: ProxyMode,
    pub url_display: Option<String>,
    pub source: SubmoduleProxySource,
    pub invalid_reason: Option<String>,
}

/// Summary of whether a specific submodule action is currently safe to invoke.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleActionAvailability {
    pub enabled: bool,
    pub reason: Option<String>,
}

impl SubmoduleActionAvailability {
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

/// Per-action availability matrix exposed in submodule details.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleActionCapabilities {
    pub init: SubmoduleActionAvailability,
    pub init_and_update: SubmoduleActionAvailability,
    pub update: SubmoduleActionAvailability,
    pub update_to_remote: SubmoduleActionAvailability,
    pub sync: SubmoduleActionAvailability,
    pub deinit: SubmoduleActionAvailability,
    pub remove: SubmoduleActionAvailability,
    pub open_in_tab: SubmoduleActionAvailability,
}

/// Snapshot digest used to reject stale write requests if the repository changed
/// between preview/confirmation and execution.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleSnapshot {
    pub repo_identity: String,
    pub path: String,
    pub name: Option<String>,
    pub parent_head_oid: Option<String>,
    pub parent_head_branch: Option<String>,
    pub head_gitlink_oid: Option<String>,
    pub index_gitlink_oid: Option<String>,
    pub actual_head_oid: Option<String>,
    pub declared_url_digest: Option<String>,
    pub configured_url_digest: Option<String>,
    pub configured_branch: Option<String>,
    pub gitmodules_digest: Option<String>,
    pub is_initialized: bool,
    pub is_checked_out: bool,
    pub has_staged: bool,
    pub has_unstaged: bool,
    pub has_untracked: bool,
    pub has_conflict: bool,
    pub operation_kind: Option<RepoOperationKind>,
    pub snapshot_id: String,
}

/// Concise submodule entry returned in level-1 and lazily-expanded nested listings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleEntry {
    pub name: String,
    pub path: String,
    /// Relative path inside the top-level opened parent repository when expanded from nested views.
    pub parent_chain: Vec<String>,
    pub declared_url: Option<String>,
    pub effective_url: Option<String>,
    pub configured_branch: Option<String>,
    pub is_initialized: bool,
    pub is_checked_out: bool,
    pub has_valid_git_repo: bool,
    pub is_git_file: bool,
    pub has_gitmodules_entry: bool,
    pub has_head_gitlink: bool,
    pub has_index_gitlink: bool,
    pub head_oid: Option<String>,
    pub index_oid: Option<String>,
    pub actual_head_oid: Option<String>,
    pub current_branch: Option<String>,
    pub is_detached: bool,
    pub has_commit_drift: bool,
    pub has_staged_changes: bool,
    pub has_unstaged_changes: bool,
    pub has_untracked_files: bool,
    pub has_conflicts: bool,
    pub has_parent_gitlink_conflict: bool,
    pub has_nested_submodules: bool,
    pub custom_update_command: Option<String>,
    pub operation_in_progress: Option<RepoOperationKind>,
    pub flags: SubmoduleStateFlags,
    pub unavailable_reason: Option<String>,
    pub has_invalid_utf8: bool,
    pub absolute_path: Option<String>,
    pub proxy: SubmoduleProxyInfo,
    pub actions: SubmoduleActionCapabilities,
}

/// Detailed submodule inspection view including local commit safety and snapshot data.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleDetail {
    pub entry: SubmoduleEntry,
    pub resolved_target_url: Option<String>,
    pub resolved_remote_name: Option<String>,
    pub resolved_remote_branch: Option<String>,
    pub remote_target_note: Option<String>,
    pub gitmodules_conflicted: bool,
    pub gitmodules_dirty: bool,
    pub gitmodules_error: Option<String>,
    pub has_detached_unique_commit: bool,
    pub has_unpushed_local_commits: bool,
    pub safety_warnings: Vec<String>,
    pub snapshot: SubmoduleSnapshot,
    pub workdir_parent_path: String,
    pub staged_count: usize,
    pub unstaged_count: usize,
    pub untracked_count: usize,
    pub conflict_count: usize,
}

/// Preview entry returned before executing `git submodule sync`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleSyncPreviewItem {
    pub snapshot_id: String,
    pub name: String,
    pub path: String,
    pub current_url_display: Option<String>,
    pub target_url_display: Option<String>,
    pub will_change: bool,
    pub blocked_reason: Option<String>,
    pub depth: usize,
}

/// Result of a single-submodule mutation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleActionResult {
    pub path: String,
    pub name: Option<String>,
    pub message: String,
    pub warnings: Vec<String>,
    pub parent_gitlink_changed: bool,
    pub new_actual_head_oid: Option<String>,
    pub new_index_oid: Option<String>,
}

/// Per-module outcome for batch/recursive operations.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SubmoduleBatchStatus {
    Succeeded,
    Failed,
    Skipped,
    Cancelled,
}

/// Outcome record for a single module inside a batch or recursive operation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleBatchItemResult {
    pub path: String,
    pub name: Option<String>,
    pub depth: usize,
    pub status: SubmoduleBatchStatus,
    pub message: String,
    pub warnings: Vec<String>,
    pub error: Option<SerializableError>,
}

/// Aggregated result of a batch or recursive submodule command.
/// Never reports `all_succeeded = true` when any item failed or was cancelled.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleBatchResult {
    pub operation: String,
    pub succeeded: usize,
    pub failed: usize,
    pub skipped: usize,
    pub cancelled: usize,
    pub all_succeeded: bool,
    pub items: Vec<SubmoduleBatchItemResult>,
    pub summary: String,
}

impl SubmoduleBatchResult {
    pub fn from_items(operation: impl Into<String>, items: Vec<SubmoduleBatchItemResult>) -> Self {
        let operation = operation.into();
        let mut succeeded = 0usize;
        let mut failed = 0usize;
        let mut skipped = 0usize;
        let mut cancelled = 0usize;
        for item in &items {
            match item.status {
                SubmoduleBatchStatus::Succeeded => succeeded += 1,
                SubmoduleBatchStatus::Failed => failed += 1,
                SubmoduleBatchStatus::Skipped => skipped += 1,
                SubmoduleBatchStatus::Cancelled => cancelled += 1,
            }
        }
        let all_succeeded = failed == 0 && cancelled == 0;
        let summary = if items.is_empty() {
            "No submodules matched the operation.".to_string()
        } else {
            format!(
                "{succeeded} succeeded, {failed} failed, {skipped} skipped, {cancelled} cancelled"
            )
        };
        Self {
            operation,
            succeeded,
            failed,
            skipped,
            cancelled,
            all_succeeded,
            items,
            summary,
        }
    }
}

/// Request payload for `git submodule add`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleAddRequest {
    pub url: String,
    pub path: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
}

/// Request payload for updating one submodule.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SubmoduleUpdateMode {
    CheckoutRecorded,
    Remote,
}

/// Progress event streamed over Tauri Channel for submodule network operations.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleProgress {
    pub repo_id: String,
    pub path: Option<String>,
    pub stage: String,
    pub message: String,
    pub percent: Option<u8>,
    pub completed: usize,
    pub total: usize,
}

/// Optional recovery details attached to a failed or cancelled `add` operation.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleAddOutcome {
    pub ok: bool,
    pub path: String,
    pub name: String,
    pub message: String,
    pub recovery_hints: Vec<String>,
    pub error_kind: Option<NetworkErrorKind>,
    pub error: Option<SerializableError>,
}

/// Resolved proxy configuration together with its source label and canonical key.
#[derive(Debug, Clone)]
pub struct ResolvedSubmoduleProxy {
    pub info: SubmoduleProxyInfo,
    pub effective: Result<ProxyConfig, String>,
}
