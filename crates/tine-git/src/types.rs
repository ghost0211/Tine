use serde::{Deserialize, Serialize};

pub const MIN_GIT_MAJOR: u32 = 2;
pub const MIN_GIT_MINOR: u32 = 30;
pub const MIN_GIT_VERSION_STR: &str = "2.30.0";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitExecutableSource {
    Custom,
    #[default]
    Path,
    WindowsDefault,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitEnvironment {
    pub executable: String,
    pub version_raw: String,
    pub major: u32,
    pub minor: u32,
    pub patch: u32,
    pub supported: bool,
    pub min_supported: String,
    #[serde(default)]
    pub source: GitExecutableSource,
    #[serde(default)]
    pub custom_path: Option<String>,
    #[serde(default)]
    pub custom_path_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitPathValidation {
    pub valid: bool,
    pub supported: bool,
    pub input_path: String,
    pub resolved_path: Option<String>,
    pub version_raw: Option<String>,
    pub major: Option<u32>,
    pub minor: Option<u32>,
    pub patch: Option<u32>,
    pub min_supported: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct GlobalGitIdentity {
    pub name: Option<String>,
    pub email: Option<String>,
}

pub const DEFAULT_DIFF_CONTEXT_LINES: u8 = 3;
pub const MIN_DIFF_CONTEXT_LINES: u8 = 1;
pub const MAX_DIFF_CONTEXT_LINES: u8 = 20;

fn default_diff_context_lines() -> u8 {
    DEFAULT_DIFF_CONTEXT_LINES
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffOptions {
    #[serde(default = "default_diff_context_lines")]
    pub context_lines: u8,
    #[serde(default)]
    pub ignore_whitespace: bool,
}

impl Default for DiffOptions {
    fn default() -> Self {
        Self {
            context_lines: DEFAULT_DIFF_CONTEXT_LINES,
            ignore_whitespace: false,
        }
    }
}

impl DiffOptions {
    pub fn sanitized(context_lines: Option<u8>, ignore_whitespace: Option<bool>) -> Self {
        Self {
            context_lines: context_lines
                .unwrap_or(DEFAULT_DIFF_CONTEXT_LINES)
                .clamp(MIN_DIFF_CONTEXT_LINES, MAX_DIFF_CONTEXT_LINES),
            ignore_whitespace: ignore_whitespace.unwrap_or(false),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RepoState {
    Clean,
    Merging,
    Rebasing,
    RebasingInteractive,
    CherryPicking,
    Reverting,
    Bisecting,
    ApplyMailbox,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub root_path: String,
    pub git_dir: String,
    #[serde(default)]
    pub common_dir: Option<String>,
    pub workdir: Option<String>,
    pub name: String,
    pub is_bare: bool,
    pub head_branch: Option<String>,
    pub head_oid: Option<String>,
    pub is_detached: bool,
    pub state: RepoState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RefKind {
    Head,
    LocalBranch,
    RemoteBranch,
    Tag,
    Stash,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefInfo {
    pub name: String,
    pub full_name: String,
    pub target_oid: String,
    pub kind: RefKind,
    pub is_head: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchAheadBehind {
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileChangeKind {
    Unmodified,
    Modified,
    TypeChanged,
    Added,
    Deleted,
    Renamed,
    Copied,
    Untracked,
    Ignored,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusEntry {
    pub path: String,
    pub orig_path: Option<String>,
    pub index_status: FileChangeKind,
    pub worktree_status: FileChangeKind,
    pub is_submodule: bool,
    #[serde(default)]
    pub submodule_commit_changed: bool,
    #[serde(default)]
    pub submodule_modified: bool,
    #[serde(default)]
    pub submodule_untracked: bool,
    #[serde(default)]
    pub head_oid: Option<String>,
    #[serde(default)]
    pub index_oid: Option<String>,
    #[serde(default)]
    pub is_lfs: bool,
    #[serde(default)]
    pub lfs_object_size: Option<u64>,
    #[serde(default)]
    pub lfs_worktree_size: Option<u64>,
    #[serde(default)]
    pub lfs_status: Option<crate::lfs::types::LfsFileStatus>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConflictKind {
    BothDeleted,
    AddedByUs,
    DeletedByThem,
    AddedByThem,
    DeletedByUs,
    BothAdded,
    BothModified,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictEntry {
    pub path: String,
    pub kind: ConflictKind,
    pub base_oid: Option<String>,
    pub ours_oid: Option<String>,
    pub theirs_oid: Option<String>,
    /// Git file mode for stage 1 (base), when present.
    pub base_mode: Option<u32>,
    /// Git file mode for stage 2 (ours), when present.
    pub ours_mode: Option<u32>,
    /// Git file mode for stage 3 (theirs), when present.
    pub theirs_mode: Option<u32>,
    /// Git file mode reported for the working tree side, when present.
    pub worktree_mode: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusSummary {
    pub branch_oid: Option<String>,
    pub branch_head: Option<String>,
    pub upstream: Option<String>,
    pub ahead_behind: Option<BranchAheadBehind>,
    pub staged: Vec<StatusEntry>,
    pub unstaged: Vec<StatusEntry>,
    pub untracked: Vec<StatusEntry>,
    pub conflicted: Vec<ConflictEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitSummary {
    pub oid: String,
    pub short_oid: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub commit_time: i64,
    pub subject: String,
    pub refs: Vec<RefInfo>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SegmentKind {
    Straight,
    MergeIn,
    BranchOut,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaneSegment {
    pub from_col: usize,
    pub to_col: usize,
    pub color: u8,
    pub kind: SegmentKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphRow {
    pub index: usize,
    pub commit: CommitSummary,
    pub node_column: usize,
    pub node_color: u8,
    pub is_merge: bool,
    pub incoming_lanes: Vec<LaneSegment>,
    pub outgoing_lanes: Vec<LaneSegment>,
    pub max_columns: usize,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GraphScope {
    #[default]
    AllRefs,
    CurrentBranch,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GraphSortOrder {
    #[default]
    CommitTime,
    Topo,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphQuery {
    #[serde(default)]
    pub scope: GraphScope,
    #[serde(default)]
    pub sort: GraphSortOrder,
    pub search: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphPage {
    pub session_id: String,
    pub rows: Vec<GraphRow>,
    pub next_offset: usize,
    pub has_more: bool,
    pub max_columns: usize,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandLogEntry {
    pub id: u64,
    pub timestamp_ms: u64,
    pub repo_path: Option<String>,
    pub command: String,
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
    pub stderr_preview: Option<String>,
    pub succeeded: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffLineKind {
    Context,
    Addition,
    Deletion,
    NoNewline,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: DiffLineKind,
    pub old_line_no: Option<u32>,
    pub new_line_no: Option<u32>,
    pub content: String,
    /// Original line ending bytes (`"\r\n"`, `"\n"`, or `""`) preserved for accurate patch generation.
    pub eol: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub header: String,
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    /// Only present for a complete, editable single-file diff.
    pub patch_id: Option<String>,
    pub old_path: Option<String>,
    pub new_path: Option<String>,
    pub status: FileChangeKind,
    pub is_binary: bool,
    pub is_truncated: bool,
    pub total_bytes: usize,
    pub additions: u32,
    pub deletions: u32,
    pub hunks: Vec<DiffHunk>,
    pub raw_headers: Vec<String>,
    #[serde(default)]
    pub lfs_diff: Option<crate::lfs::types::LfsDiffMetadata>,
    #[serde(default)]
    pub ignore_whitespace: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DiffTarget {
    WorktreeUnstaged {
        path: String,
    },
    WorktreeStaged {
        path: String,
    },
    Untracked {
        path: String,
    },
    CommitFile {
        oid: String,
        path: String,
        /// Previous path for rename/copy commits so two-tree diff can detect the rename.
        #[serde(default, rename = "oldPath")]
        old_path: Option<String>,
        /// 1-based parent index. Defaults to the first parent for merge commits.
        #[serde(default, rename = "parentIndex")]
        parent_index: Option<u32>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitFileChange {
    pub path: String,
    pub orig_path: Option<String>,
    pub status: FileChangeKind,
    pub additions: Option<u32>,
    pub deletions: Option<u32>,
    pub is_binary: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetail {
    pub oid: String,
    pub short_oid: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub committer_name: String,
    pub committer_email: String,
    pub commit_time: i64,
    pub subject: String,
    pub body: String,
    pub files: Vec<CommitFileChange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub oid: Option<String>,
    pub summary: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diff_target_commit_file_accepts_camel_case_optional_fields() {
        let target: DiffTarget = serde_json::from_str(
            r#"{"kind":"commitFile","oid":"1111111111111111111111111111111111111111","path":"new.ts","oldPath":"old.ts","parentIndex":2}"#,
        )
        .unwrap();
        match target {
            DiffTarget::CommitFile {
                oid,
                path,
                old_path,
                parent_index,
            } => {
                assert_eq!(oid, "1111111111111111111111111111111111111111");
                assert_eq!(path, "new.ts");
                assert_eq!(old_path.as_deref(), Some("old.ts"));
                assert_eq!(parent_index, Some(2));
            }
            _ => panic!("unexpected variant"),
        }
        let legacy: DiffTarget = serde_json::from_str(
            r#"{"kind":"commitFile","oid":"1111111111111111111111111111111111111111","path":"new.ts"}"#,
        )
        .unwrap();
        assert!(matches!(
            legacy,
            DiffTarget::CommitFile {
                old_path: None,
                parent_index: None,
                ..
            }
        ));
    }
}
