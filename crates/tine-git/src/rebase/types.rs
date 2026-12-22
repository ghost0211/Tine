use serde::{Deserialize, Serialize};

use crate::error::SerializableError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RebaseTodoAction {
    Pick,
    Reword,
    Edit,
    Squash,
    Fixup,
    Drop,
}

impl RebaseTodoAction {
    pub fn command(self) -> &'static str {
        match self {
            Self::Pick => "pick",
            Self::Reword => "reword",
            Self::Edit => "edit",
            Self::Squash => "squash",
            Self::Fixup => "fixup",
            Self::Drop => "drop",
        }
    }

    /// Parses canonical Git todo commands and their single-letter aliases.
    pub fn parse(token: &str) -> Option<Self> {
        match token {
            "pick" | "p" => Some(Self::Pick),
            "reword" | "r" => Some(Self::Reword),
            "edit" | "e" => Some(Self::Edit),
            "squash" | "s" => Some(Self::Squash),
            "fixup" | "f" => Some(Self::Fixup),
            "drop" | "d" => Some(Self::Drop),
            _ => None,
        }
    }

    pub fn is_drop(self) -> bool {
        matches!(self, Self::Drop)
    }

    pub fn is_squash_like(self) -> bool {
        matches!(self, Self::Squash | Self::Fixup)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseTodoEntry {
    pub action: RebaseTodoAction,
    pub oid: String,
    #[serde(default)]
    pub subject: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebasePlanEntry {
    pub oid: String,
    pub short_oid: String,
    pub subject: String,
    pub action: RebaseTodoAction,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebasePlan {
    pub base_oid: String,
    pub base_short_oid: String,
    pub base_subject: String,
    pub head_oid: String,
    pub head_branch: String,
    pub entries: Vec<RebasePlanEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebasePlanItem {
    pub oid: String,
    pub action: RebaseTodoAction,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebasePlanSubmission {
    pub entries: Vec<RebasePlanItem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RebaseMessageKind {
    Reword,
    Squash,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseMessageRequest {
    pub id: String,
    pub kind: RebaseMessageKind,
    pub content: String,
    pub commit_oid: Option<String>,
    pub commit_short_oid: Option<String>,
    pub commit_subject: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitRebaseMessage {
    pub request_id: String,
    pub content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OperationAction {
    Continue,
    Skip,
    Abort,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RepoOperationKind {
    Rebase,
    Merge,
    CherryPick,
    Revert,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OperationPauseReason {
    Conflict,
    Edit,
    Stopped,
    Empty,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoOperationState {
    pub kind: RepoOperationKind,
    pub interactive: bool,
    pub pause_reason: Option<OperationPauseReason>,
    pub progress_current: Option<u32>,
    pub progress_total: Option<u32>,
    pub stopped_oid: Option<String>,
    pub stopped_short_oid: Option<String>,
    pub stopped_subject: Option<String>,
    pub head_branch: Option<String>,
    pub can_continue: bool,
    pub can_skip: bool,
    pub can_abort: bool,
    pub conflict_count: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RebaseOutcome {
    Completed,
    Cancelled,
    Aborted,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseStateResponse {
    pub operation: Option<RepoOperationState>,
    pub pending_plan: Option<RebasePlan>,
    pub pending_message: Option<RebaseMessageRequest>,
    pub busy: bool,
    pub session_active: bool,
    pub outcome: Option<RebaseOutcome>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RebaseUpdateKind {
    MessageRequested,
    StateChanged,
    Ended,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseSessionUpdate {
    pub kind: RebaseUpdateKind,
    pub state: RebaseStateResponse,
    pub message: Option<RebaseMessageRequest>,
    pub error: Option<SerializableError>,
    pub outcome: Option<RebaseOutcome>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseStartResult {
    pub plan: RebasePlan,
    pub state: RebaseStateResponse,
}

#[derive(Debug, Clone)]
pub struct RebaseCommitInfo {
    pub oid: String,
    pub short_oid: String,
    pub subject: String,
}

#[derive(Debug, Clone)]
pub struct RebaseStartContext {
    pub base_oid: String,
    pub base_short_oid: String,
    pub base_subject: String,
    pub head_oid: String,
    pub head_branch: String,
    pub commits: Vec<RebaseCommitInfo>,
}

impl RebaseStartContext {
    pub fn plan_from_entries(&self, entries: Vec<RebaseTodoEntry>) -> Option<RebasePlan> {
        if entries.len() != self.commits.len() {
            return None;
        }
        let mut used = vec![false; self.commits.len()];
        let mut plan_entries = Vec::with_capacity(entries.len());
        for entry in entries {
            let index = self
                .commits
                .iter()
                .position(|commit| commit.oid == entry.oid || commit.oid.starts_with(&entry.oid))?;
            if used[index] || entry.oid.len() < 4 {
                return None;
            }
            used[index] = true;
            let commit = &self.commits[index];
            plan_entries.push(RebasePlanEntry {
                oid: commit.oid.clone(),
                short_oid: commit.short_oid.clone(),
                subject: commit.subject.clone(),
                action: entry.action,
            });
        }
        if used.iter().any(|used| !used) {
            return None;
        }
        Some(RebasePlan {
            base_oid: self.base_oid.clone(),
            base_short_oid: self.base_short_oid.clone(),
            base_subject: self.base_subject.clone(),
            head_oid: self.head_oid.clone(),
            head_branch: self.head_branch.clone(),
            entries: plan_entries,
        })
    }
}
