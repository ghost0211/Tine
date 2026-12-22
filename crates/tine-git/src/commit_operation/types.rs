use serde::{Deserialize, Serialize};

use crate::rebase::RepoOperationState;
use crate::types::{CommitFileChange, RefInfo};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CommitOperationKind {
    CherryPick,
    Revert,
}

impl CommitOperationKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::CherryPick => "Cherry-pick",
            Self::Revert => "Revert",
        }
    }

    pub fn progress_label(self) -> &'static str {
        match self {
            Self::CherryPick => "cherry-pick",
            Self::Revert => "revert",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitOperationPreviewRequest {
    pub mainline_parent: Option<u32>,
    pub kind: CommitOperationKind,
    pub source_oid: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MainlineParent {
    /// 1-based parent number as accepted by `git cherry-pick -m` / `git revert -m`.
    pub number: u32,
    pub oid: String,
    pub short_oid: String,
    pub subject: String,
    pub refs: Vec<RefInfo>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CommitOperationBlockerCode {
    BareRepository,
    UnbornHead,
    DetachedHead,
    UnresolvedConflicts,
    StagedChanges,
    UnstagedChanges,
    UntrackedFiles,
    OperationInProgress,
    ActiveSession,
    MainlineRequired,
    InvalidMainline,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitOperationBlocker {
    pub code: CommitOperationBlockerCode,
    pub message: String,
}

impl CommitOperationBlocker {
    pub fn new(code: CommitOperationBlockerCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitOperationPreview {
    pub repo_identity: String,
    pub kind: CommitOperationKind,
    pub source_oid: String,
    pub source_short_oid: String,
    pub source_subject: String,
    pub source_body: String,
    pub source_author_name: String,
    pub source_author_email: String,
    pub source_author_time: i64,
    pub source_commit_time: i64,
    pub target_branch: Option<String>,
    pub target_head_oid: Option<String>,
    pub target_head_short_oid: Option<String>,
    pub is_bare: bool,
    pub is_root: bool,
    pub is_merge: bool,
    pub requires_mainline_parent: bool,
    pub parents: Vec<MainlineParent>,
    pub changed_files: Vec<CommitFileChange>,
    pub additions: u32,
    pub deletions: u32,
    pub blockers: Vec<CommitOperationBlocker>,
    pub can_execute: bool,
    pub supports_record_source: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitOperationRequest {
    pub kind: CommitOperationKind,
    pub source_oid: String,
    pub mainline_parent: Option<u32>,
    #[serde(default)]
    pub record_source: bool,
    pub expected_repo_identity: String,
    pub expected_head_oid: String,
    pub expected_branch: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CommitOperationOutcomeKind {
    Completed,
    PausedConflict,
    Empty,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitOperationResult {
    pub kind: CommitOperationKind,
    pub outcome: CommitOperationOutcomeKind,
    pub message: String,
    pub head_oid: Option<String>,
    pub new_commit_oid: Option<String>,
    pub new_commit_short_oid: Option<String>,
    pub new_commit_subject: Option<String>,
    pub operation: Option<RepoOperationState>,
    pub conflict_count: usize,
}
