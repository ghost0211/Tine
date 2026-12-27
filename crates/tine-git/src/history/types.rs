use serde::{Deserialize, Serialize};

use crate::types::{FileChangeKind, FileDiff};

/// Default protection thresholds shared with DiffViewer semantics.
pub const MAX_HISTORY_FILE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_HISTORY_FILE_LINES: usize = 20_000;
/// A single very long line is protected like a large file to avoid giant DOM
/// rows, JSON payloads, and UI freezes.
pub const MAX_HISTORY_LINE_BYTES: usize = 50_000;
pub const MAX_HISTORY_LINE_HARD_BYTES: usize = 1_000_000;
/// Hard caps that still apply even after the user explicitly confirms a large file.
pub const MAX_HISTORY_FILE_HARD_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_HISTORY_FILE_HARD_LINES: usize = 200_000;
/// Cap on `git blame --porcelain` stdout so a small source file with huge metadata
/// cannot exhaust memory or build an unbounded response.
pub const MAX_BLAME_OUTPUT_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_HISTORY_PAGE_SIZE: usize = 200;
pub const DEFAULT_HISTORY_PAGE_SIZE: usize = 50;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHistoryRequest {
    /// Full commit OID to start from. When omitted, HEAD is resolved once when
    /// the session is opened and then kept fixed for every page.
    #[serde(default)]
    pub start_oid: Option<String>,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHistoryStartInfo {
    pub oid: String,
    pub short_oid: String,
    pub path: String,
    /// True when the request did not specify a commit and HEAD was used.
    pub from_head: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHistoryEntry {
    pub oid: String,
    pub short_oid: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub commit_time: i64,
    pub subject: String,
    /// The real path of the file in this historical commit. For a rename
    /// commit this is the new path; for a deletion commit it is the path that
    /// was deleted (and `file_exists` is false).
    pub path: String,
    /// Previous path for rename/copy records.
    pub orig_path: Option<String>,
    pub status: FileChangeKind,
    pub additions: Option<u32>,
    pub deletions: Option<u32>,
    pub is_binary: bool,
    pub file_exists: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHistoryPage {
    pub session_id: String,
    pub entries: Vec<FileHistoryEntry>,
    pub next_cursor: Option<String>,
    pub has_more: bool,
    pub start: FileHistoryStartInfo,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameOptions {
    #[serde(default)]
    pub ignore_whitespace: bool,
    #[serde(default)]
    pub detect_moved: bool,
    #[serde(default)]
    pub detect_copied: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameRequest {
    /// Full commit OID for a historical blame. When omitted, blame is computed
    /// against the current working tree.
    #[serde(default)]
    pub oid: Option<String>,
    pub path: String,
    #[serde(default)]
    pub options: BlameOptions,
    #[serde(default)]
    pub force_large: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlameScope {
    Commit,
    Worktree,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlameStatus {
    Ok,
    WorktreeMissing,
    FileMissing,
    Binary,
    NonUtf8,
    UnsupportedFile,
    LargeFile,
    OutputTooLarge,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevisionFileRef {
    pub oid: String,
    pub short_oid: String,
    pub path: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameCommit {
    pub oid: String,
    pub short_oid: String,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub author_tz: String,
    pub committer_name: String,
    pub committer_email: String,
    pub commit_time: i64,
    pub committer_tz: String,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlamePrevious {
    pub oid: String,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameOriginGroup {
    /// Index into `BlameResult::commits`; `None` means uncommitted working tree lines.
    pub commit_index: Option<u32>,
    pub path: String,
    pub previous: Option<BlamePrevious>,
    pub boundary: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameLine {
    pub final_line_no: u32,
    pub original_line_no: u32,
    pub group_index: u32,
    pub content: String,
    /// `"\r\n"`, `"\n"`, or `""` for a final line without a newline.
    pub eol: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameResult {
    pub scope: BlameScope,
    pub oid: Option<String>,
    pub head_oid: Option<String>,
    pub path: String,
    pub options: BlameOptions,
    pub status: BlameStatus,
    pub reason: Option<String>,
    pub is_binary: bool,
    pub is_large: bool,
    pub size_bytes: u64,
    pub line_count: Option<u32>,
    pub can_force_large: bool,
    pub commits: Vec<BlameCommit>,
    pub groups: Vec<BlameOriginGroup>,
    pub lines: Vec<BlameLine>,
    pub uncommitted_lines: u32,
    pub fallback: Option<RevisionFileRef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousBlameRequest {
    pub commit_oid: String,
    pub previous_oid: String,
    /// Path of the file in `commit_oid` (porcelain `filename` for the line).
    pub path: String,
    /// Path of the file in `previous_oid` (porcelain `previous` path).
    pub previous_path: String,
    pub original_line_no: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousBlameTarget {
    pub oid: String,
    pub short_oid: String,
    pub path: String,
    /// Target line in the previous revision. Only exact when `exact == true`.
    pub line: Option<u32>,
    pub exact: bool,
    pub notice: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HistoricalFileKind {
    Text,
    Binary,
    NonUtf8,
    Symlink,
    Gitlink,
    Missing,
    Directory,
    TooLarge,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalFileRequest {
    pub oid: String,
    pub path: String,
    #[serde(default)]
    pub force_large: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalFileContent {
    pub oid: String,
    pub short_oid: String,
    pub path: String,
    pub exists: bool,
    pub kind: HistoricalFileKind,
    pub size_bytes: Option<u64>,
    pub line_count: Option<u32>,
    pub is_binary: bool,
    pub is_large: bool,
    pub is_truncated: bool,
    pub can_force_large: bool,
    pub content: Option<String>,
    pub reason: Option<String>,
    pub fallback: Option<RevisionFileRef>,
    pub executable: bool,
    pub mode: Option<u32>,
    pub object_oid: Option<String>,
    pub is_lfs_pointer: bool,
    #[serde(default)]
    pub lfs_pointer: Option<crate::lfs::types::LfsPointer>,
    #[serde(default)]
    pub lfs_object_cached: Option<bool>,
    #[serde(default)]
    pub lfs_pointer_error: Option<String>,
    pub bom: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalFileDiffRequest {
    pub oid: String,
    pub path: String,
    /// Previous path for rename/copy commits so two-tree diff detects the rename.
    #[serde(default)]
    pub old_path: Option<String>,
    /// 1-based parent index. Defaults to the first parent for merge commits.
    #[serde(default)]
    pub parent_index: Option<u32>,
    #[serde(default)]
    pub force_large: bool,
    #[serde(default)]
    pub context_lines: Option<u8>,
    #[serde(default)]
    pub ignore_whitespace: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalFileDiffResult {
    pub oid: String,
    pub short_oid: String,
    pub path: String,
    pub old_path: Option<String>,
    pub status: FileChangeKind,
    pub base_oid: Option<String>,
    pub base_short_oid: Option<String>,
    pub base_subject: Option<String>,
    pub parent_index: Option<u32>,
    pub is_merge: bool,
    pub parents: Vec<String>,
    pub diff: FileDiff,
}
