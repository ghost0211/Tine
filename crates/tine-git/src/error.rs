use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorCode {
    NotARepo,
    GitNotFound,
    GitVersionUnsupported,
    GitLfsNotInstalled,
    GitLfsUnsupportedVersion,
    GitLfsNotConfigured,
    ObjectMissing,
    LockBusy,
    AuthFailed,
    Conflict,
    StaleSnapshot,
    UnresolvedConflicts,
    Cancelled,
    InvalidInput,
    CommandFailed,
    OutputLimitExceeded,
    IoError,
    InternalError,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerializableError {
    pub code: ErrorCode,
    pub message: String,
    pub command: Option<String>,
    pub exit_code: Option<i32>,
    pub stderr: Option<String>,
    pub retryable: bool,
}

#[derive(Debug, Error)]
pub enum GitError {
    #[error("not a git repository: {path}")]
    NotARepo { path: String },

    #[error("git executable not found: {detail}")]
    GitNotFound { detail: String },

    #[error("unsupported git version {found} (minimum required: {min_required})")]
    GitVersionUnsupported { found: String, min_required: String },

    #[error("invalid input: {message}")]
    InvalidInput { message: String },

    #[error("stale conflict snapshot: {message}")]
    StaleSnapshot { message: String },

    #[error("unresolved conflicts: {message}")]
    UnresolvedConflicts { message: String },

    #[error("operation cancelled")]
    Cancelled,

    #[error("git command failed (exit {exit_code:?}): {message}")]
    CommandFailed {
        code: ErrorCode,
        message: String,
        command: String,
        exit_code: Option<i32>,
        stderr: String,
        retryable: bool,
    },

    #[error("git command output exceeded safety limit of {limit} bytes")]
    OutputLimitExceeded { limit: usize },

    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("internal git engine error: {0}")]
    Internal(String),
}

impl GitError {
    pub fn to_serializable(&self) -> SerializableError {
        match self {
            Self::NotARepo { path } => SerializableError {
                code: ErrorCode::NotARepo,
                message: format!("Not a Git repository: {path}"),
                command: None,
                exit_code: None,
                stderr: None,
                retryable: false,
            },
            Self::GitNotFound { detail } => SerializableError {
                code: ErrorCode::GitNotFound,
                message: format!("Git executable not found: {detail}"),
                command: None,
                exit_code: None,
                stderr: None,
                retryable: true,
            },
            Self::GitVersionUnsupported {
                found,
                min_required,
            } => SerializableError {
                code: ErrorCode::GitVersionUnsupported,
                message: format!(
                    "Unsupported Git version {found} (requires Git >= {min_required})"
                ),
                command: None,
                exit_code: None,
                stderr: None,
                retryable: false,
            },
            Self::InvalidInput { message } => SerializableError {
                code: ErrorCode::InvalidInput,
                message: message.clone(),
                command: None,
                exit_code: None,
                stderr: None,
                retryable: false,
            },
            Self::StaleSnapshot { message } => SerializableError {
                code: ErrorCode::StaleSnapshot,
                message: message.clone(),
                command: None,
                exit_code: None,
                stderr: None,
                retryable: true,
            },
            Self::UnresolvedConflicts { message } => SerializableError {
                code: ErrorCode::UnresolvedConflicts,
                message: message.clone(),
                command: None,
                exit_code: None,
                stderr: None,
                retryable: false,
            },
            Self::Cancelled => SerializableError {
                code: ErrorCode::Cancelled,
                message: "Operation was cancelled".to_string(),
                command: None,
                exit_code: None,
                stderr: None,
                retryable: true,
            },
            Self::CommandFailed {
                code,
                message,
                command,
                exit_code,
                stderr,
                retryable,
            } => SerializableError {
                code: *code,
                message: message.clone(),
                command: Some(command.clone()),
                exit_code: *exit_code,
                stderr: if stderr.is_empty() {
                    None
                } else {
                    Some(stderr.clone())
                },
                retryable: *retryable,
            },
            Self::OutputLimitExceeded { limit } => SerializableError {
                code: ErrorCode::OutputLimitExceeded,
                message: format!(
                    "Git command output exceeded the {} MiB safety limit.",
                    limit / (1024 * 1024)
                ),
                command: None,
                exit_code: None,
                stderr: None,
                retryable: false,
            },
            Self::Io(err) => SerializableError {
                code: ErrorCode::IoError,
                message: err.to_string(),
                command: None,
                exit_code: None,
                stderr: None,
                retryable: true,
            },
            Self::Internal(msg) => SerializableError {
                code: ErrorCode::InternalError,
                message: msg.clone(),
                command: None,
                exit_code: None,
                stderr: None,
                retryable: false,
            },
        }
    }
}

pub type Result<T> = std::result::Result<T, GitError>;
