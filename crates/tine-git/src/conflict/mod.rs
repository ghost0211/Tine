pub mod merge;
pub mod read;
pub mod resolve;
pub mod types;

pub use merge::{
    BlockChoice, MergeRawInputs, build_merge_core, build_merge_document, choice_text,
    count_conflict_marker_blocks, join_replacement_texts, normalize_editor_text,
    parse_conflict_markers, replace_block_lines, snapshot_matches,
};
pub use read::{
    LoadedConflict, build_snapshot, find_conflict_entry, get_conflict_file, inspect_worktree,
    load_conflict, resolve_worktree_entry_path, validate_conflict_path, verify_snapshot,
};
pub use resolve::{
    ensure_no_unresolved_marker_blocks, get_conflict_merge_document, resolve_conflict_as_deleted,
    resolve_conflict_current, resolve_conflict_with_side, save_conflict_result,
};
pub use types::*;
