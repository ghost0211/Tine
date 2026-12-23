use serde::{Deserialize, Serialize};

use crate::cli::proxy::{ProxyMode, RemoteTransport};

pub const MIN_LFS_MAJOR: u32 = 2;
pub const MIN_LFS_MINOR: u32 = 0;
pub const MIN_LFS_VERSION_STR: &str = "2.0.0";
pub const LFS_SPEC_V1: &str = "https://git-lfs.github.com/spec/v1";
pub const LFS_INSTALL_URL: &str = "https://git-lfs.com";
/// Official Git LFS pointer size upper bound (spec says pointers are < 1024 bytes).
pub const MAX_LFS_POINTER_BYTES: usize = 1024;
/// Bounded read cap used to detect slightly oversized or malformed pointer candidates
/// without ever reading large binary files into memory.
pub const MAX_LFS_POINTER_SNIFF_BYTES: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LfsErrorKind {
    GitLfsNotInstalled,
    GitLfsUnsupportedVersion,
    GitLfsNotConfigured,
    InvalidPointer,
    ObjectMissing,
    RemoteObjectNotFound,
    AuthenticationFailed,
    ProxyAuthFailed,
    ProxyConnectionFailed,
    NetworkTimeout,
    TransferCancelled,
    QuotaExceeded,
    DiskFull,
    LocalChangesWouldBeOverwritten,
    StaleSnapshot,
    LockBusy,
    CommandFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LfsCapabilityState {
    Available,
    NotInstalled,
    UnsupportedVersion,
    CheckFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LfsConfigScope {
    #[default]
    None,
    Local,
    Worktree,
    Global,
    System,
    Mixed,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LfsHookState {
    #[default]
    Missing,
    LfsManaged,
    CustomHook,
    SharedHooksDir,
    Unreadable,
    NotApplicable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsInstallGuidance {
    pub official_url: String,
    pub windows: String,
    pub linux: String,
    pub macos: String,
}

impl Default for LfsInstallGuidance {
    fn default() -> Self {
        Self {
            official_url: LFS_INSTALL_URL.to_string(),
            windows: "Install Git for Windows (includes Git LFS), or run: winget install GitHub.GitLFS".to_string(),
            linux: "Ubuntu/Debian: sudo apt install git-lfs · Fedora: sudo dnf install git-lfs · Arch: sudo pacman -S git-lfs".to_string(),
            macos: "Homebrew: brew install git-lfs".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsEndpointInfo {
    pub remote: Option<String>,
    pub endpoint_display: String,
    pub auth_mode: Option<String>,
    pub transport: RemoteTransport,
    pub source: String,
    pub proxy_supported: bool,
    pub limitation: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsCapabilities {
    pub supports_ls_files_json: bool,
    pub supports_status_json: bool,
    pub supports_track_filename: bool,
    pub supports_track_dry_run: bool,
    pub supports_install_local: bool,
    pub supports_install_skip_repo: bool,
    pub supports_checkout_conflict_to: bool,
    pub supports_fetch_include_exclude: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsEnvironment {
    pub installed: bool,
    pub state: LfsCapabilityState,
    pub version_raw: Option<String>,
    pub major: Option<u32>,
    pub minor: Option<u32>,
    pub patch: Option<u32>,
    pub min_supported: String,
    pub supported: bool,
    pub capabilities: LfsCapabilities,
    pub filter_configured: bool,
    pub filter_clean: Option<String>,
    pub filter_smudge: Option<String>,
    pub filter_process: Option<String>,
    pub filter_required: Option<bool>,
    pub filter_scope: LfsConfigScope,
    pub lfs_format_version: Option<String>,
    pub has_track_rules: bool,
    pub has_lfs_pointers: bool,
    pub repo_uses_lfs: bool,
    pub configured_ok: bool,
    pub hook_state: LfsHookState,
    pub effective_hooks_dir: Option<String>,
    pub pre_push_hook_path: Option<String>,
    pub hooks_path_configured: bool,
    pub hooks_path_is_shared: bool,
    pub hook_warning: Option<String>,
    pub local_working_dir: Option<String>,
    pub local_git_dir: Option<String>,
    pub local_git_storage_dir: Option<String>,
    pub local_media_dir: Option<String>,
    pub lfs_storage_dir: Option<String>,
    pub temp_dir: Option<String>,
    pub custom_storage_configured: bool,
    pub default_endpoint: Option<LfsEndpointInfo>,
    pub remote_endpoints: Vec<LfsEndpointInfo>,
    pub download_transfers: Vec<String>,
    pub upload_transfers: Vec<String>,
    pub has_lfs_config_file: bool,
    pub is_bare: bool,
    pub is_unborn: bool,
    pub is_linked_worktree: bool,
    pub is_read_only_config: bool,
    pub can_auto_init_local: bool,
    pub auto_init_block_reason: Option<String>,
    pub can_init_config_only: bool,
    pub diagnostics: Vec<String>,
    pub warnings: Vec<String>,
    pub install_guidance: LfsInstallGuidance,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsInitPreview {
    pub skip_hooks: bool,
    pub config_scope_description: String,
    pub config_file_path: Option<String>,
    pub existing_filter_summary: Vec<String>,
    pub effective_hooks_dir: Option<String>,
    pub pre_push_hook_path: Option<String>,
    pub hook_state: LfsHookState,
    pub affects_shared_worktrees: bool,
    pub shared_hooks_dir: bool,
    pub allowed: bool,
    pub block_reason: Option<String>,
    pub warnings: Vec<String>,
    pub manual_instructions: Option<String>,
    pub command_preview: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsInitResult {
    pub ok: bool,
    pub partial_config_written: bool,
    pub hook_skipped: bool,
    pub message: String,
    pub manual_instructions: Option<String>,
    pub warnings: Vec<String>,
    pub environment: LfsEnvironment,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LfsPointerStatus {
    Valid,
    CorruptOrNonStandard,
    NotAPointer,
    TooLargeToConfirm,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsPointerExtension {
    pub key: String,
    pub sort_order: u32,
    pub name: String,
    pub oid_type: String,
    pub oid: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsPointer {
    pub version: String,
    pub oid_type: String,
    pub oid: String,
    pub size: u64,
    pub extensions: Vec<LfsPointerExtension>,
    pub raw: String,
    pub canonical: bool,
    pub line_ending: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsPointerParseResult {
    pub status: LfsPointerStatus,
    pub pointer: Option<LfsPointer>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LfsRuleSource {
    RootGitattributes,
    SubdirGitattributes,
    InfoAttributes,
    GlobalAttributes,
    SystemAttributes,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsTrackingRule {
    pub pattern: String,
    pub raw_pattern: String,
    pub line_number: usize,
    pub source: LfsRuleSource,
    pub source_path: String,
    pub attributes: Vec<String>,
    pub filter: Option<String>,
    pub diff: Option<String>,
    pub merge: Option<String>,
    pub text: Option<String>,
    pub lockable: bool,
    pub is_excluded: bool,
    pub editable: bool,
    pub read_only_reason: Option<String>,
    pub parse_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsRulesSnapshot {
    pub rules: Vec<LfsTrackingRule>,
    pub root_attributes_hash: Option<String>,
    pub root_attributes_exists: bool,
    pub root_attributes_staged: bool,
    pub root_attributes_unstaged: bool,
    pub root_attributes_conflicted: bool,
    pub root_attributes_corrupt: bool,
    pub root_attributes_symlink: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LfsRuleAction {
    Track,
    Untrack,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsRulePreview {
    pub action: LfsRuleAction,
    pub input_pattern: String,
    pub effective_pattern: String,
    pub literal: bool,
    pub lockable: bool,
    pub valid: bool,
    pub duplicate: bool,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
    pub target_file: String,
    pub diff_preview: String,
    pub affected_tracked_files: Vec<String>,
    pub affected_tracked_count: usize,
    pub other_covering_rules: Vec<String>,
    pub expected_root_attributes_hash: Option<String>,
    pub expected_head_oid: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsRenormalizeFileItem {
    pub path: String,
    pub effective_filter: Option<String>,
    pub is_tracked: bool,
    pub already_pointer: bool,
    pub has_staged_changes: bool,
    pub has_unstaged_changes: bool,
    pub has_conflict: bool,
    pub worktree_size: Option<u64>,
    pub index_oid: Option<String>,
    pub eligible: bool,
    pub block_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsRenormalizePreview {
    pub files: Vec<LfsRenormalizeFileItem>,
    pub valid: bool,
    pub eligible_count: usize,
    pub blocked_count: usize,
    pub root_attributes_hash: Option<String>,
    pub head_oid: Option<String>,
    pub snapshot_id: String,
    pub warnings: Vec<String>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsRenormalizeFileOutcome {
    pub path: String,
    pub before_oid: Option<String>,
    pub after_oid: Option<String>,
    pub converted_to_pointer: bool,
    pub pointer_oid: Option<String>,
    pub pointer_size: Option<u64>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsRenormalizeResult {
    pub ok: bool,
    pub converted_count: usize,
    pub files: Vec<LfsRenormalizeFileOutcome>,
    pub message: String,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LfsFileStatus {
    CheckedOut,
    PointerOnly,
    MissingObject,
    Modified,
    Deleted,
    StagedNew,
    UntrackedNew,
    Conflicted,
    InvalidPointer,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsFileEntry {
    pub path: String,
    pub oid: Option<String>,
    pub oid_type: Option<String>,
    pub size: Option<u64>,
    pub pointer_size: Option<u64>,
    pub downloaded: Option<bool>,
    pub checked_out: bool,
    pub worktree_is_pointer: bool,
    pub worktree_exists: bool,
    pub worktree_size: Option<u64>,
    pub is_modified: bool,
    pub is_deleted: bool,
    pub is_staged_new: bool,
    pub is_untracked: bool,
    pub is_conflicted: bool,
    pub has_invalid_pointer: bool,
    pub status: LfsFileStatus,
    pub status_reason: Option<String>,
    pub can_fetch: bool,
    pub fetch_disabled_reason: Option<String>,
    pub can_checkout: bool,
    pub checkout_disabled_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsFilesSummary {
    pub files: Vec<LfsFileEntry>,
    pub total_count: usize,
    pub checked_out_count: usize,
    pub pointer_only_count: usize,
    pub missing_cache_count: usize,
    pub modified_count: usize,
    pub deleted_count: usize,
    pub invalid_count: usize,
    pub used_json_output: bool,
    pub used_fallback_scan: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsLayerState {
    pub kind: String,
    pub oid: Option<String>,
    pub size: Option<u64>,
    pub pointer_status: Option<LfsPointerStatus>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsEffectiveAttribute {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsProxyInfo {
    pub mode: ProxyMode,
    pub source: String,
    pub url_display: Option<String>,
    pub endpoint_display: Option<String>,
    pub transport: Option<RemoteTransport>,
    pub invalid_reason: Option<String>,
    pub limitation: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsFileDetail {
    pub entry: LfsFileEntry,
    pub pointer: Option<LfsPointer>,
    pub raw_pointer: Option<String>,
    pub pointer_error: Option<String>,
    pub head_state: LfsLayerState,
    pub index_state: LfsLayerState,
    pub worktree_state: LfsLayerState,
    pub effective_attributes: Vec<LfsEffectiveAttribute>,
    pub local_cache_present: bool,
    pub local_cache_size: Option<u64>,
    pub endpoint_display: Option<String>,
    pub proxy_info: LfsProxyInfo,
    pub warnings: Vec<String>,
    pub snapshot_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LfsTransferStage {
    Preparing,
    Fetching,
    CheckingOut,
    Verifying,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsProgress {
    pub task_id: String,
    pub stage: LfsTransferStage,
    pub message: String,
    pub files_done: Option<u64>,
    pub files_total: Option<u64>,
    pub bytes_done: Option<u64>,
    pub bytes_total: Option<u64>,
    pub speed_bytes_per_sec: Option<u64>,
    pub percent: Option<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LfsCheckoutMode {
    LocalOnly,
    FetchAndCheckout,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsPullPreview {
    pub remote: String,
    pub reference: Option<String>,
    pub endpoint_display: Option<String>,
    pub transport: RemoteTransport,
    pub proxy_info: LfsProxyInfo,
    pub eligible_paths: Vec<String>,
    pub protected_modified_paths: Vec<String>,
    pub protected_deleted_paths: Vec<String>,
    pub missing_cache_paths: Vec<String>,
    pub has_conflicts: bool,
    pub operation_in_progress: Option<String>,
    pub allowed: bool,
    pub block_reason: Option<String>,
    pub warnings: Vec<String>,
    pub snapshot_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsFileTransferError {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsTransferOutcome {
    pub succeeded: bool,
    pub partial: bool,
    pub cancelled: bool,
    pub files_requested: usize,
    pub files_succeeded: usize,
    pub files_failed: usize,
    pub files_still_pointer: usize,
    pub files_skipped: usize,
    pub still_pointer_paths: Vec<String>,
    pub skipped_paths: Vec<String>,
    pub per_file_errors: Vec<LfsFileTransferError>,
    pub warnings: Vec<String>,
    pub message: String,
    pub error_kind: Option<LfsErrorKind>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsDiffMetadata {
    pub pointer_status: LfsPointerStatus,
    pub previous_oid: Option<String>,
    pub current_oid: Option<String>,
    pub previous_size: Option<u64>,
    pub current_size: Option<u64>,
    pub size_delta: Option<i128>,
    pub previous_cached: Option<bool>,
    pub current_cached: Option<bool>,
    pub oid_type: Option<String>,
    pub is_binary_non_pointer: bool,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsConflictStageMeta {
    pub label: String,
    pub oid: String,
    pub oid_type: String,
    pub size: u64,
    pub cached: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LfsConflictMeta {
    pub base: Option<LfsConflictStageMeta>,
    pub ours: Option<LfsConflictStageMeta>,
    pub theirs: Option<LfsConflictStageMeta>,
}

/// Format bytes concisely for diagnostics and summaries.
pub fn format_bytes(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{bytes} B")
    } else if bytes < 1024 * 1024 {
        format!("{:.1} KiB", bytes as f64 / 1024.0)
    } else if bytes < 1024 * 1024 * 1024 {
        format!("{:.2} MiB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{:.2} GiB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    }
}
