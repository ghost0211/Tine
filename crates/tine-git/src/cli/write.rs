use std::collections::BTreeSet;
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
    let mut args = Vec::with_capacity(paths.len() + 3);
    args.push("--literal-pathspecs");
    args.push("add");
    args.push("--");
    for p in paths {
        args.push(p.as_str());
    }
    runner.run_write(workdir, &args, None).await?;
    Ok(())
}

// Bulk actions in the changes list must never resolve unmerged entries.
async fn bulk_action(runner: &GitCommandRunner, workdir: &Path, command: &[&str]) -> Result<()> {
    let index = runner.run_read(workdir, &["ls-files", "-u", "-z"]).await?;
    let mut exclusions = BTreeSet::new();
    for record in index.stdout.split(|&b| b == 0).filter(|r| !r.is_empty()) {
        let path = std::str::from_utf8(record)
            .ok()
            .and_then(|r| r.split_once('\t'))
            .map(|(_, path)| path)
            .ok_or_else(|| GitError::InvalidInput {
                message: "Cannot safely exclude an unmerged path. Select files individually."
                    .into(),
            })?;
        exclusions.insert(format!(":(top,exclude,literal){path}"));
    }
    let mut args = command.to_vec();
    // Always use the path form of reset to avoid ending an in-progress merge.
    args.extend(["--", "."]);
    args.extend(exclusions.iter().map(String::as_str));
    runner.run_write(workdir, &args, None).await?;
    Ok(())
}

pub async fn stage_all(runner: &GitCommandRunner, workdir: &Path) -> Result<()> {
    bulk_action(runner, workdir, &["add", "-A"]).await
}

pub async fn unstage_files(
    runner: &GitCommandRunner,
    workdir: &Path,
    paths: &[String],
    has_head: bool,
) -> Result<()> {
    validate_paths(paths)?;
    if has_head {
        let mut args = Vec::with_capacity(paths.len() + 5);
        args.extend_from_slice(&["--literal-pathspecs", "reset", "-q", "HEAD", "--"]);
        for p in paths {
            args.push(p.as_str());
        }
        runner.run_write(workdir, &args, None).await?;
    } else {
        let mut args = Vec::with_capacity(paths.len() + 6);
        args.extend_from_slice(&[
            "--literal-pathspecs",
            "rm",
            "--cached",
            "-r",
            "--ignore-unmatch",
            "--",
        ]);
        for p in paths {
            args.push(p.as_str());
        }
        runner.run_write(workdir, &args, None).await?;
    }
    Ok(())
}

pub async fn unstage_all(runner: &GitCommandRunner, workdir: &Path, has_head: bool) -> Result<()> {
    if has_head {
        bulk_action(runner, workdir, &["reset", "-q", "HEAD"]).await
    } else {
        bulk_action(
            runner,
            workdir,
            &["rm", "--cached", "-r", "--ignore-unmatch"],
        )
        .await
    }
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
    for p in tracked_paths.iter().chain(untracked_paths) {
        validate_repo_relative_path(p)?;
        // A file may have become a directory since the last status refresh.
        // Even literal pathspecs would apply recursively to its contents.
        match tokio::fs::symlink_metadata(workdir.join(p)).await {
            Ok(meta) if meta.is_dir() => {
                return Err(GitError::InvalidInput {
                    message: format!("cannot discard a directory as a single file: {p}"),
                });
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => {}
        }
    }

    if !tracked_paths.is_empty() {
        let mut args = Vec::with_capacity(tracked_paths.len() + 4);
        args.extend_from_slice(&["--literal-pathspecs", "restore", "--worktree", "--"]);
        for p in tracked_paths {
            args.push(p.as_str());
        }
        runner.run_write(workdir, &args, None).await?;
    }

    if !untracked_paths.is_empty() {
        let mut args = Vec::with_capacity(untracked_paths.len() + 4);
        args.extend_from_slice(&["--literal-pathspecs", "clean", "-fd", "--"]);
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
