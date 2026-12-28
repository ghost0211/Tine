use std::collections::BTreeSet;
use std::path::Path;

use crate::cli::GitCommandRunner;
use crate::cli::diff::validate_repo_relative_path;
use crate::error::{GitError, Result};
use crate::parse::status_v2::parse_status_v2_z;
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
    if index.stdout.is_empty() {
        // Path form of reset preserves MERGE_HEAD even after the last resolution.
        let mut args = command.to_vec();
        args.extend(["--", "."]);
        runner.run_write(workdir, &args, None).await?;
        return Ok(());
    }

    // Some Git versions resolve unmerged entries even with exclusion pathspecs
    // on add -A. Pass only ordinary changes, with both halves of renames listed.
    let output = runner
        .run_read(
            workdir,
            &["status", "--porcelain=v2", "--no-renames", "-z", "-uall"],
        )
        .await?;
    // The display parser replaces invalid UTF-8. Never write to a lossy path.
    std::str::from_utf8(&output.stdout).map_err(|_| GitError::InvalidInput {
        message: "Cannot safely select paths with invalid UTF-8. Select files individually.".into(),
    })?;
    let status = parse_status_v2_z(&output.stdout);
    let mut blocked = BTreeSet::new();
    for conflict in &status.conflicted {
        // Literal directory pathspecs still match every child.
        for ancestor in Path::new(&conflict.path).ancestors() {
            blocked.insert(ancestor);
        }
    }
    let staging = command[0] == "add";
    let mut entries = if staging {
        status.unstaged
    } else {
        status.staged
    };
    if staging {
        entries.extend(status.untracked);
    }
    let mut paths = Vec::new();
    for entry in entries {
        if !blocked.contains(Path::new(&entry.path)) {
            paths.extend_from_slice(entry.path.as_bytes());
            paths.push(0);
        }
    }
    // An empty pathspec could otherwise select the entire repository.
    if paths.is_empty() {
        return Ok(());
    }
    let mut args = vec!["--literal-pathspecs"];
    args.extend_from_slice(command);
    args.extend(["--pathspec-from-file=-", "--pathspec-file-nul"]);
    runner.run_write(workdir, &args, Some(&paths)).await?;
    Ok(())
}

pub async fn stage_all(runner: &GitCommandRunner, workdir: &Path) -> Result<()> {
    bulk_action(runner, workdir, &["add"]).await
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

/// Bind a destructive confirmation to a single literal path, HEAD, index and
/// raw worktree bytes. A filtered Git diff can hide edits or binary content.
pub async fn discard_snapshot(
    runner: &GitCommandRunner,
    workdir: &Path,
    path: &str,
    untracked: bool,
) -> Result<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    validate_repo_relative_path(path)?;
    let out = runner
        .run_read(
            workdir,
            &[
                "--literal-pathspecs",
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--no-ahead-behind",
                "--no-renames",
                "-uall",
                "--",
                path,
            ],
        )
        .await?;
    let status = parse_status_v2_z(&out.stdout);
    let entries = if untracked {
        &status.untracked
    } else {
        &status.unstaged
    };
    if !status.conflicted.is_empty()
        || !matches!(entries.as_slice(), [entry] if entry.path == path && !entry.is_submodule)
    {
        return Err(GitError::StaleSnapshot {
            message: "File status changed. Review the changes before discarding.".into(),
        });
    }
    let file = workdir.join(path);
    tokio::task::spawn_blocking(move || {
        let mut hash = Sha256::new();
        hash.update(out.stdout);
        match std::fs::symlink_metadata(&file) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound && !untracked => {
                hash.update(b"missing")
            }
            Err(err) => return Err(err.into()),
            Ok(meta) if meta.is_symlink() => {
                hash.update(b"link");
                hash.update(std::fs::read_link(file)?.as_os_str().as_encoded_bytes());
            }
            Ok(meta) if meta.is_file() => {
                hash.update(b"file");
                let mut input = std::fs::File::open(file)?;
                let mut buf = [0; 65536];
                loop {
                    let n = input.read(&mut buf)?;
                    if n == 0 {
                        break;
                    }
                    hash.update(&buf[..n]);
                }
            }
            _ => {
                return Err(GitError::InvalidInput {
                    message: "Discard requires a single file.".into(),
                });
            }
        }
        Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
    })
    .await
    .map_err(|e| GitError::Internal(e.to_string()))?
}

pub async fn discard_checked(
    runner: &GitCommandRunner,
    workdir: &Path,
    path: String,
    untracked: bool,
    expected: &str,
) -> Result<()> {
    if discard_snapshot(runner, workdir, &path, untracked).await? != expected {
        return Err(GitError::StaleSnapshot {
            message: "File changed after discard was requested. Review it and try again.".into(),
        });
    }
    if untracked {
        discard_files(runner, workdir, &[], &[path]).await
    } else {
        discard_files(runner, workdir, &[path], &[]).await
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
        if crate::submodule::discover::is_index_gitlink(runner, workdir, p).await? {
            return Err(GitError::InvalidInput {
                message: format!(
                    "Cannot discard submodule '{p}' as a regular file. Use Submodules actions (Update / Deinit / Remove) instead."
                ),
            });
        }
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

/// Called under the repository write lock, immediately before an amend.
pub async fn check_amend_target(
    runner: &GitCommandRunner,
    workdir: &Path,
    expected_oid: Option<&str>,
    expected_branch: Option<&str>,
) -> Result<()> {
    let status = crate::cli::status::get_status(runner, workdir).await?;
    if expected_oid.is_none()
        || expected_oid != status.branch_oid.as_deref()
        || expected_branch != status.branch_head.as_deref()
    {
        return Err(GitError::StaleSnapshot {
            message: "HEAD or branch changed. Refresh and review the commit before amending."
                .into(),
        });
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
