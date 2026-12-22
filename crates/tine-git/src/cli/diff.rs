use std::path::{Component, Path};

use tokio::io::AsyncReadExt;

use crate::cli::{GitCommandRunner, validate_non_flag_arg};
use crate::error::{GitError, Result};
use crate::parse::diff::{
    MAX_DIFF_BYTES, build_untracked_file_diff, parse_diff_tree_raw_numstat_z, parse_unified_diff,
};
use crate::read::GixRepoHandle;
use crate::types::{CommitDetail, DiffTarget, FileChangeKind, FileDiff};

pub fn validate_repo_relative_path(path: &str) -> Result<()> {
    if path.is_empty() || path.contains('\0') {
        return Err(GitError::InvalidInput {
            message: "file path cannot be empty or contain NUL".to_string(),
        });
    }
    let p = Path::new(path);
    if p.is_absolute() {
        return Err(GitError::InvalidInput {
            message: format!("file path must be repository-relative: {path}"),
        });
    }
    for comp in p.components() {
        if matches!(
            comp,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        ) {
            return Err(GitError::InvalidInput {
                message: format!("disallowed path traversal component in: {path}"),
            });
        }
    }
    Ok(())
}

pub fn validate_oid(oid: &str) -> Result<()> {
    validate_non_flag_arg(oid, "commit oid")?;
    if oid.len() < 4 || oid.len() > 64 || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(GitError::InvalidInput {
            message: format!("invalid commit SHA: {oid}"),
        });
    }
    Ok(())
}

pub async fn get_file_diff(
    runner: &GitCommandRunner,
    repo_path: &Path,
    workdir: Option<&Path>,
    target: &DiffTarget,
    force_large: bool,
) -> Result<FileDiff> {
    match target {
        DiffTarget::WorktreeUnstaged { path } => {
            validate_repo_relative_path(path)?;
            let wd = workdir.ok_or_else(|| GitError::InvalidInput {
                message: "bare repository has no working tree".to_string(),
            })?;
            let out = runner
                .run_read(
                    wd,
                    &[
                        "--literal-pathspecs",
                        "diff",
                        "--no-ext-diff",
                        "-M",
                        "-U3",
                        "--",
                        path,
                    ],
                )
                .await?;
            Ok(parse_unified_diff(
                &out.stdout,
                path,
                FileChangeKind::Modified,
                force_large,
            ))
        }
        DiffTarget::WorktreeStaged { path } => {
            validate_repo_relative_path(path)?;
            let wd = workdir.ok_or_else(|| GitError::InvalidInput {
                message: "bare repository has no working tree".to_string(),
            })?;
            let out = runner
                .run_read(
                    wd,
                    &[
                        "--literal-pathspecs",
                        "diff",
                        "--cached",
                        "--no-ext-diff",
                        "-M",
                        "-U3",
                        "--",
                        path,
                    ],
                )
                .await?;
            Ok(parse_unified_diff(
                &out.stdout,
                path,
                FileChangeKind::Modified,
                force_large,
            ))
        }
        DiffTarget::Untracked { path } => {
            validate_repo_relative_path(path)?;
            let wd = workdir.ok_or_else(|| GitError::InvalidInput {
                message: "bare repository has no working tree".to_string(),
            })?;
            let full_path = wd.join(path);
            let meta = tokio::fs::metadata(&full_path).await?;
            let file_size = meta.len() as usize;

            if !force_large && file_size > MAX_DIFF_BYTES {
                // Only sniff the first 8 KiB to detect binary vs large text without loading huge files
                let mut f = tokio::fs::File::open(&full_path).await?;
                let mut sniff = vec![0u8; file_size.min(8192)];
                let n = f.read(&mut sniff).await?;
                let is_binary = sniff[..n].contains(&0);
                return Ok(FileDiff {
                    old_path: None,
                    new_path: Some(path.clone()),
                    status: FileChangeKind::Untracked,
                    is_binary,
                    is_truncated: !is_binary,
                    total_bytes: file_size,
                    additions: 0,
                    deletions: 0,
                    hunks: Vec::new(),
                    raw_headers: vec![
                        format!("diff --git a/{path} b/{path}"),
                        "new file mode 100644".to_string(),
                    ],
                });
            }

            let bytes = tokio::fs::read(&full_path).await?;
            Ok(build_untracked_file_diff(path, &bytes, force_large))
        }
        DiffTarget::CommitFile { oid, path } => {
            validate_oid(oid)?;
            validate_repo_relative_path(path)?;
            let out = runner
                .run_read(
                    repo_path,
                    &[
                        "--literal-pathspecs",
                        "diff-tree",
                        "-p",
                        "--root",
                        "-m",
                        "--first-parent",
                        "--no-commit-id",
                        "--no-ext-diff",
                        "-M",
                        "-U3",
                        oid,
                        "--",
                        path,
                    ],
                )
                .await?;
            Ok(parse_unified_diff(
                &out.stdout,
                path,
                FileChangeKind::Modified,
                force_large,
            ))
        }
    }
}

pub async fn get_commit_detail(
    handle: &GixRepoHandle,
    runner: &GitCommandRunner,
    repo_path: &Path,
    oid: &str,
) -> Result<CommitDetail> {
    validate_oid(oid)?;
    let meta = handle.read_commit_metadata(oid)?;
    let out = runner
        .run_read(
            repo_path,
            &[
                "diff-tree",
                "--root",
                "-m",
                "--first-parent",
                "--no-commit-id",
                "-r",
                "-M",
                "--raw",
                "--numstat",
                "-z",
                &meta.oid,
            ],
        )
        .await?;
    let files = parse_diff_tree_raw_numstat_z(&out.stdout);

    Ok(CommitDetail {
        oid: meta.oid,
        short_oid: meta.short_oid,
        parents: meta.parents,
        author_name: meta.author_name,
        author_email: meta.author_email,
        author_time: meta.author_time,
        committer_name: meta.committer_name,
        committer_email: meta.committer_email,
        commit_time: meta.commit_time,
        subject: meta.subject,
        body: meta.body,
        files,
    })
}
