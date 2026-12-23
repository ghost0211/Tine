pub mod discover;
pub mod ops;
pub mod parse;
pub mod path;
pub mod types;

pub use discover::{
    canonical_common_dir, detect_worktree_identity, find_branch_worktree, get_worktree_detail,
    list_branch_occupancy, list_worktree_records_raw, list_worktrees, preview_prune,
    validate_prune_expire, validate_worktree_destination,
};
pub use ops::{
    create_worktree, extract_short_branch_name, lock_worktree, move_worktree,
    preview_create_worktree, prune_worktrees, remove_worktree, unlock_worktree, verify_branch_name,
    verify_worktree_open_path,
};
pub use path::{
    contains_git_metadata_segment, is_inside_git_metadata_dir, normalize_existing_or_parent,
    paths_equal_platform, paths_overlap_platform, sanitize_branch_for_dir_name,
    suggest_worktree_path, validate_lock_reason, validate_target_path,
};
pub use types::{
    MAX_CONCURRENT_WORKTREE_PROBES, MAX_WORKTREE_FIELD_LEN, WORKTREE_CREATE_TIMEOUT,
    WorktreeActionAvailability, WorktreeActionCapabilities, WorktreeActionResult,
    WorktreeCreateMode, WorktreeCreatePreview, WorktreeCreateRequest, WorktreeDetail,
    WorktreeEntry, WorktreeIdentityInfo, WorktreePruneCandidate, WorktreePrunePreview,
    WorktreePruneResult, WorktreeSnapshot, WorktreeStateFlags,
};
