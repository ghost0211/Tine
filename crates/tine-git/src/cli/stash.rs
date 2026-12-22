use super::GitCommandRunner;
use crate::error::{GitError, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Serialize)]
pub struct StashEntry {
    pub index: usize,
    pub oid: String,
    pub subject: String,
    pub timestamp: i64,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum StashAction {
    Save {
        message: String,
        include_untracked: bool,
        keep_index: bool,
    },
    Apply {
        index: usize,
        oid: String,
    },
    Pop {
        index: usize,
        oid: String,
    },
    Drop {
        index: usize,
        oid: String,
    },
}

pub async fn list(runner: &GitCommandRunner, repo: &Path) -> Result<Vec<StashEntry>> {
    let out = runner
        .run_read(repo, &["stash", "list", "--format=%H%x00%ct%x00%gs"])
        .await?;
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .enumerate()
        .map(|(index, line)| {
            let mut parts = line.splitn(3, '\0');
            let malformed = || GitError::Internal("Invalid stash record".into());
            Ok(StashEntry {
                index,
                oid: parts.next().ok_or_else(malformed)?.into(),
                timestamp: parts
                    .next()
                    .and_then(|v| v.parse().ok())
                    .ok_or_else(malformed)?,
                subject: parts.next().ok_or_else(malformed)?.into(),
            })
        })
        .collect()
}

pub async fn apply(runner: &GitCommandRunner, repo: &Path, action: &StashAction) -> Result<()> {
    use StashAction::*;
    let (op, index, oid) = match action {
        Save {
            message,
            include_untracked,
            keep_index,
        } => {
            let mut args = vec!["stash", "push"];
            if *include_untracked {
                args.push("--include-untracked");
            }
            if *keep_index {
                args.push("--keep-index");
            }
            if !message.trim().is_empty() {
                args.extend(["-m", message.trim()]);
            }
            let out = runner.run_write(repo, &args, None).await?;
            if out.stdout.starts_with(b"No local changes") {
                return Err(GitError::InvalidInput {
                    message: "No changes to stash with these options.".into(),
                });
            }
            return Ok(());
        }
        Apply { index, oid } => ("apply", index, oid),
        Pop { index, oid } => ("pop", index, oid),
        Drop { index, oid } => ("drop", index, oid),
    };
    if !list(runner, repo)
        .await?
        .get(*index)
        .is_some_and(|entry| entry.oid == *oid)
    {
        return Err(GitError::InvalidInput {
            message: "The stash list changed. Select the entry again.".into(),
        });
    }
    let selector = format!("stash@{{{index}}}");
    runner
        .run_write(
            repo,
            &["stash", op, if op == "apply" { oid } else { &selector }],
            None,
        )
        .await?;
    Ok(())
}
