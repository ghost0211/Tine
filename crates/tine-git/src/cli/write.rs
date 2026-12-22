use std::path::Path;

use crate::cli::GitCommandRunner;
use crate::cli::diff::validate_repo_relative_path;
use crate::error::{GitError, Result};
use crate::types::CommitResult;

fn validate_paths(paths: &[String]) -> Result<()> {
    if paths.is_empty() {
        return Err(GitError::InvalidInput {
            message: "at least one file path must be specified".to_string(),
        });
    }
    for p in paths {
        validate_repo_relative_path(p)?;
    }
    Ok(())
}

pub async fn stage_files(
    runner: &GitCommandRunner,
    workdir: &Path,
    paths: &[String],
) -> Result<()> {
    validate_paths(paths)?;
    let mut args = Vec::with_capacity(paths.len() + 2);
    args.push("add");
    args.push("--");
    for p in paths {
        args.push(p.as_str());
    }
    runner.run_write(workdir, &args, None).await?;
    Ok(())
}

pub async fn stage_all(runner: &GitCommandRunner, workdir: &Path) -> Result<()> {
    runner.run_write(workdir, &["add", "-A"], None).await?;
    Ok(())
}

pub async fn unstage_files(
    runner: &GitCommandRunner,
    workdir: &Path,
    paths: &[String],
    has_head: bool,
) -> Result<()> {
    validate_paths(paths)?;
    if has_head {
        let mut args = Vec::with_capacity(paths.len() + 4);
        args.extend_from_slice(&["reset", "-q", "HEAD", "--"]);
        for p in paths {
            args.push(p.as_str());
        }
        runner.run_write(workdir, &args, None).await?;
    } else {
        let mut args = Vec::with_capacity(paths.len() + 5);
        args.extend_from_slice(&["rm", "--cached", "-r", "--ignore-unmatch", "--"]);
        for p in paths {
            args.push(p.as_str());
        }
        runner.run_write(workdir, &args, None).await?;
    }
    Ok(())
}

pub async fn unstage_all(runner: &GitCommandRunner, workdir: &Path, has_head: bool) -> Result<()> {
    if has_head {
        runner
            .run_write(workdir, &["reset", "-q", "HEAD"], None)
            .await?;
    } else {
        runner
            .run_write(
                workdir,
                &["rm", "--cached", "-r", "--ignore-unmatch", "--", "."],
                None,
            )
            .await?;
    }
    Ok(())
}

pub async fn discard_files(
    runner: &GitCommandRunner,
    workdir: &Path,
    tracked_paths: &[String],
    untracked_paths: &[String],
) -> Result<()> {
    if tracked_paths.is_empty() && untracked_paths.is_empty() {
        return Err(GitError::InvalidInput {
            message: "no paths specified to discard".to_string(),
        });
    }
    for p in tracked_paths {
        validate_repo_relative_path(p)?;
    }
    for p in untracked_paths {
        validate_repo_relative_path(p)?;
    }

    if !tracked_paths.is_empty() {
        let mut args = Vec::with_capacity(tracked_paths.len() + 3);
        args.extend_from_slice(&["restore", "--worktree", "--"]);
        for p in tracked_paths {
            args.push(p.as_str());
        }
        runner.run_write(workdir, &args, None).await?;
    }

    if !untracked_paths.is_empty() {
        let mut args = Vec::with_capacity(untracked_paths.len() + 3);
        args.extend_from_slice(&["clean", "-fd", "--"]);
        for p in untracked_paths {
            args.push(p.as_str());
        }
        runner.run_write(workdir, &args, None).await?;
    }

    Ok(())
}

pub async fn create_commit(
    runner: &GitCommandRunner,
    workdir: &Path,
    message: &str,
    amend: bool,
) -> Result<CommitResult> {
    if message.trim().is_empty() {
        return Err(GitError::InvalidInput {
            message: "commit message cannot be empty".to_string(),
        });
    }

    let mut args = vec!["commit", "--file=-"];
    if amend {
        args.push("--amend");
    }

    let out = runner
        .run_write(workdir, &args, Some(message.as_bytes()))
        .await?;
    let summary = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .unwrap_or("Committed successfully")
        .trim()
        .to_string();

    let oid = runner
        .run_read(workdir, &["rev-parse", "HEAD"])
        .await
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty());

    Ok(CommitResult { oid, summary })
}
