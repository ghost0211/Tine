use std::path::{Component, Path};

use sha2::{Digest, Sha256};
use tokio::io::AsyncReadExt;

use crate::cli::{GitCommandRunner, validate_non_flag_arg};
use crate::error::{GitError, Result};
use crate::parse::diff::{MAX_DIFF_BYTES, parse_diff_tree_raw_numstat_z, parse_unified_diff};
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
        DiffTarget::WorktreeUnstaged { path }
        | DiffTarget::WorktreeStaged { path }
        | DiffTarget::Untracked { path } => {
            validate_repo_relative_path(path)?;
            let wd = workdir.ok_or_else(|| GitError::InvalidInput {
                message: "bare repository has no working tree".to_string(),
            })?;
            let untracked = matches!(target, DiffTarget::Untracked { .. });
            let mut untracked_size = None;
            let mut args = if untracked {
                let files = runner
                    .run_read(
                        wd,
                        &[
                            "--literal-pathspecs",
                            "ls-files",
                            "--others",
                            "--exclude-standard",
                            "-z",
                            "--",
                            path,
                        ],
                    )
                    .await?;
                if files.stdout.strip_suffix(&[0]) != Some(path.as_bytes()) {
                    return Err(GitError::InvalidInput {
                        message: "This file is no longer untracked. Refresh and try again.".into(),
                    });
                }

                let full_path = wd.join(path);
                let meta = tokio::fs::symlink_metadata(&full_path).await?;
                if !meta.is_file() {
                    return Err(GitError::InvalidInput {
                        message: "Only regular files support untracked previews.".into(),
                    });
                }
                let file_size = meta.len() as usize;
                untracked_size = Some(file_size);
                if !force_large && file_size > MAX_DIFF_BYTES {
                    // Only sniff the first 8 KiB to detect binary vs large text without loading huge files
                    let mut f = tokio::fs::File::open(&full_path).await?;
                    let mut sniff = vec![0u8; file_size.min(8192)];
                    let n = f.read(&mut sniff).await?;
                    let is_binary = sniff[..n].contains(&0);
                    return Ok(FileDiff {
                        patch_id: None,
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

                vec!["diff", "--no-index"]
            } else {
                vec!["--literal-pathspecs", "diff"]
            };
            if matches!(target, DiffTarget::WorktreeStaged { .. }) {
                args.push("--cached");
            }
            args.extend([
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--full-index",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "--submodule=short",
                "-U3",
                "--",
            ]);
            if untracked {
                args.push("/dev/null");
            }
            // In no-index mode a bare dash refers to standard input.
            args.push(if untracked && path == "-" {
                "./-"
            } else {
                path
            });
            let out = runner.run_read(wd, &args).await?;
            let raw = &out.stdout;
            let mut diff = parse_unified_diff(raw, path, FileChangeKind::Modified, force_large);
            if let Some(size) = untracked_size {
                diff.total_bytes = size;
                diff.status = FileChangeKind::Untracked;
            }
            // The requested literal path is authoritative even if Git C-quotes its headers.
            diff.old_path = (!matches!(
                diff.status,
                FileChangeKind::Added | FileChangeKind::Untracked
            ))
            .then(|| path.clone());
            diff.new_path = (diff.status != FileChangeKind::Deleted).then(|| path.clone());
            if !diff.is_binary
                && !diff.is_truncated
                && !diff.hunks.is_empty()
                && raw.starts_with(b"diff --git ")
                && !raw.windows(12).any(|s| s == b"\ndiff --git ")
                && std::str::from_utf8(raw).is_ok()
                && !raw.contains(&0)
                && !diff
                    .raw_headers
                    .iter()
                    .any(|h| h.ends_with(" 120000") || h.ends_with(" 160000"))
            {
                diff.patch_id = Some(
                    Sha256::digest(raw)
                        .iter()
                        .map(|byte| format!("{byte:02x}"))
                        .collect(),
                );
            }
            Ok(diff)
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
