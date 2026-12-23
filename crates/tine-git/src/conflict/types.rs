use serde::{Deserialize, Serialize};

use crate::error::SerializableError;
use crate::rebase::types::RepoOperationKind;
use crate::types::ConflictKind;

/// Files up to this size (per side) are loaded into the built-in text merge editor.
pub const MAX_CONFLICT_MERGE_BYTES: usize = 2 * 1024 * 1024;
/// Files with more lines than this (per side) require an explicit external/whole-file path.
pub const MAX_CONFLICT_MERGE_LINES: usize = 50_000;
pub const DEFAULT_CONFLICT_MARKER_SIZE: usize = 7;
const BINARY_SNIFF_LEN: usize = 8000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConflictContentKind {
    Text,
    Binary,
    NonUtf8,
    Special,
    Unsupported,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConflictStyleConfig {
    #[default]
    Merge,
    Diff3,
    Zdff3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EolStyle {
    Lf,
    CrLf,
    Mixed,
    #[default]
    None,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EolSummary {
    pub style: EolStyle,
    pub lf_count: usize,
    pub crlf_count: usize,
    pub no_newline_count: usize,
    pub ends_with_newline: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageInfo {
    pub present: bool,
    pub oid: Option<String>,
    pub mode: Option<u32>,
    pub size: Option<u64>,
    pub executable: bool,
}

impl StageInfo {
    pub fn absent() -> Self {
        Self {
            present: false,
            oid: None,
            mode: None,
            size: None,
            executable: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WorktreeEntryKind {
    Missing,
    File,
    Symlink,
    Directory,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeFileInfo {
    pub exists: bool,
    pub kind: WorktreeEntryKind,
    pub is_regular_file: bool,
    pub is_symlink: bool,
    pub is_dir: bool,
    pub size: Option<u64>,
    pub executable: bool,
    pub mode: Option<u32>,
    pub sha256: Option<String>,
}

impl WorktreeFileInfo {
    pub fn missing() -> Self {
        Self {
            exists: false,
            kind: WorktreeEntryKind::Missing,
            is_regular_file: false,
            is_symlink: false,
            is_dir: false,
            size: None,
            executable: false,
            mode: None,
            sha256: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictSnapshot {
    pub repo_identity: String,
    pub path: String,
    pub conflict_kind: ConflictKind,
    pub base_oid: Option<String>,
    pub ours_oid: Option<String>,
    pub theirs_oid: Option<String>,
    pub base_mode: Option<u32>,
    pub ours_mode: Option<u32>,
    pub theirs_mode: Option<u32>,
    pub worktree_exists: bool,
    pub worktree_kind: WorktreeEntryKind,
    pub worktree_sha256: Option<String>,
    pub operation_context: String,
    pub snapshot_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictSideLabel {
    pub stage: u8,
    pub short: String,
    pub title: String,
    pub description: String,
    pub present: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictSourceLabels {
    pub operation_kind: Option<RepoOperationKind>,
    pub operation_label: String,
    pub interactive: bool,
    pub progress_current: Option<u32>,
    pub progress_total: Option<u32>,
    pub ours: ConflictSideLabel,
    pub theirs: ConflictSideLabel,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictFile {
    pub path: String,
    pub conflict_kind: ConflictKind,
    pub content_kind: ConflictContentKind,
    pub can_text_merge: bool,
    pub editable: bool,
    pub is_binary: bool,
    pub is_large: bool,
    pub size_limit: usize,
    pub line_limit: usize,
    pub unsupported_reason: Option<String>,
    pub base: StageInfo,
    pub ours: StageInfo,
    pub theirs: StageInfo,
    pub worktree: WorktreeFileInfo,
    pub snapshot: ConflictSnapshot,
    pub sources: ConflictSourceLabels,
    pub marker_size: usize,
    pub worktree_eol: EolSummary,
    pub bom: bool,
    #[serde(default)]
    pub lfs_meta: Option<crate::lfs::types::LfsConflictMeta>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextSide {
    /// LF-normalized text including the original trailing newline state.
    pub text: String,
    pub line_count: usize,
    pub bytes: usize,
    pub eol: EolSummary,
    pub bom: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DocumentMapping {
    /// Working tree content was preserved and conflict marker blocks were mapped onto it.
    Worktree,
    /// Generated merge result with markers is used (missing worktree or explicit reset).
    Generated,
    /// Working tree content is preserved but markers could not be mapped reliably.
    Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LineRange {
    /// 0-based inclusive line index.
    pub start: usize,
    /// 0-based exclusive line index.
    pub end: usize,
}

impl LineRange {
    pub fn new(start: usize, end: usize) -> Self {
        Self { start, end }
    }

    pub fn len(&self) -> usize {
        self.end.saturating_sub(self.start)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictBlock {
    /// Stable, deterministic identifier derived from the block contents and stage ranges.
    pub id: String,
    pub index: usize,
    pub base_range: Option<LineRange>,
    pub ours_range: LineRange,
    pub theirs_range: LineRange,
    pub base_text: Option<String>,
    pub ours_text: String,
    pub theirs_text: String,
    /// Line range in `MergeDocument.result_text` (0-based, end exclusive) when mapped.
    pub result_range: Option<LineRange>,
    /// True when the block is missing from preserved worktree content (assumed already resolved).
    pub assumed_resolved: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeDocument {
    pub file: ConflictFile,
    pub base: Option<TextSide>,
    pub ours: TextSide,
    pub theirs: TextSide,
    pub result_text: String,
    /// Number of logical lines in `result_text` using the same counting as line ranges.
    pub result_line_count: usize,
    pub worktree_text: String,
    pub mapping: DocumentMapping,
    pub blocks: Vec<ConflictBlock>,
    pub eol: EolSummary,
    pub bom: bool,
    pub notices: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConflictSide {
    Ours,
    Theirs,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveConflictRequest {
    pub path: String,
    pub snapshot_id: String,
    pub content: String,
    #[serde(default)]
    pub mark_resolved: bool,
    #[serde(default)]
    pub confirm_unresolved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveConflictResult {
    pub saved: bool,
    pub resolved: bool,
    pub snapshot: ConflictSnapshot,
    pub stage_error: Option<SerializableError>,
    pub notice: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveConflictResult {
    pub resolved: bool,
    pub snapshot: ConflictSnapshot,
    pub stage_error: Option<SerializableError>,
    pub notice: Option<String>,
}

pub fn is_binary_bytes(bytes: &[u8]) -> bool {
    bytes.iter().take(BINARY_SNIFF_LEN).any(|byte| *byte == 0)
}

pub fn is_binary_path(bytes: &[u8]) -> bool {
    is_binary_bytes(bytes)
}
