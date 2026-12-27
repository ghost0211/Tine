use std::path::{Component, Path};

use sha2::{Digest, Sha256};
use tokio::io::AsyncReadExt;

use crate::cli::{GitCommandRunner, validate_non_flag_arg};
use crate::error::{GitError, Result};
use crate::parse::diff::{MAX_DIFF_BYTES, parse_diff_tree_raw_numstat_z, parse_unified_diff};
use crate::read::GixRepoHandle;
use crate::types::{CommitDetail, DiffOptions, DiffTarget, FileChangeKind, FileDiff};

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
    get_file_diff_with_options(
        runner,
        repo_path,
        workdir,
        target,
        force_large,
        DiffOptions::default(),
    )
    .await
}

pub async fn get_file_diff_with_options(
    runner: &GitCommandRunner,
    repo_path: &Path,
    workdir: Option<&Path>,
    target: &DiffTarget,
    force_large: bool,
    options: DiffOptions,
) -> Result<FileDiff> {
    let options =
        DiffOptions::sanitized(Some(options.context_lines), Some(options.ignore_whitespace));
    let unified_arg = format!("-U{}", options.context_lines);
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
                        lfs_diff: None,
                        ignore_whitespace: options.ignore_whitespace,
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
                unified_arg.as_str(),
            ]);
            if options.ignore_whitespace {
                args.push("-w");
            }
            args.push("--");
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
            diff.ignore_whitespace = options.ignore_whitespace;
            diff.lfs_diff = crate::lfs::discover::parse_lfs_diff_metadata(&diff, None);
            if diff.lfs_diff.is_some()
                && let Ok(common_out) = runner
                    .run_read(
                        wd,
                        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
                    )
                    .await
            {
                let common_str = String::from_utf8_lossy(&common_out.stdout)
                    .trim()
                    .to_string();
                if !common_str.is_empty() {
                    let media_dir = crate::lfs::resolve_lfs_media_dir(
                        runner,
                        wd,
                        std::path::Path::new(&common_str),
                    )
                    .await;
                    diff.lfs_diff =
                        crate::lfs::discover::parse_lfs_diff_metadata(&diff, Some(&media_dir));
                }
            }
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
            // SAFETY: Never emit a patch_id when ignore_whitespace (-w) is active so
            // hunk/line staging cannot apply a whitespace-ignored patch to the index/worktree.
            if !options.ignore_whitespace
                && !diff.is_binary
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
        DiffTarget::CommitFile {
            oid,
            path,
            old_path,
            parent_index,
        } => {
            validate_oid(oid)?;
            validate_repo_relative_path(path)?;
            if let Some(old) = old_path.as_deref() {
                validate_repo_relative_path(old)?;
            }
            let parents_out = runner
                .run_read(repo_path, &["rev-list", "--parents", "-n", "1", oid])
                .await?;
            let header = String::from_utf8_lossy(&parents_out.stdout);
            let mut tokens = header.split_whitespace();
            let resolved_oid = tokens.next().ok_or_else(|| GitError::InvalidInput {
                message: format!("Commit not found: {oid}"),
            })?;
            validate_oid(resolved_oid)?;
            let parents: Vec<&str> = tokens.collect();
            let mut paths: Vec<&str> = Vec::new();
            if let Some(old) = old_path.as_deref() {
                paths.push(old);
            }
            if !paths.contains(&path.as_str()) {
                paths.push(path.as_str());
            }
            let mut args: Vec<&str> = vec![
                "--literal-pathspecs",
                if parents.is_empty() {
                    "diff-tree"
                } else {
                    "diff"
                },
            ];
            if parents.is_empty() {
                args.extend(["--root", "--no-commit-id"]);
            }
            args.extend([
                "-p",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "-M",
                unified_arg.as_str(),
                "--src-prefix=a/",
                "--dst-prefix=b/",
            ]);
            if options.ignore_whitespace {
                args.push("-w");
            }
            if let Some(index) = parent_index {
                if parents.is_empty() {
                    return Err(GitError::InvalidInput {
                        message: "A root commit has no parent to compare against.".to_string(),
                    });
                }
                if *index == 0 || *index as usize > parents.len() {
                    return Err(GitError::InvalidInput {
                        message: format!(
                            "Parent index must be between 1 and {} for this commit.",
                            parents.len()
                        ),
                    });
                }
            }
            let selected = parent_index.unwrap_or(1) as usize;
            if let Some(parent) = parents.get(selected - 1) {
                args.push(parent);
            } else if parent_index.is_some() {
                return Err(GitError::InvalidInput {
                    message: "The selected parent no longer exists for this commit.".to_string(),
                });
            }
            args.push(resolved_oid);
            args.push("--");
            args.extend(paths);
            let out = runner.run_read(repo_path, &args).await?;
            let mut diff =
                parse_unified_diff(&out.stdout, path, FileChangeKind::Modified, force_large);
            diff.ignore_whitespace = options.ignore_whitespace;
            diff.lfs_diff = crate::lfs::discover::parse_lfs_diff_metadata(&diff, None);
            if diff.lfs_diff.is_some()
                && let Ok(common_out) = runner
                    .run_read(
                        repo_path,
                        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
                    )
                    .await
            {
                let common_str = String::from_utf8_lossy(&common_out.stdout)
                    .trim()
                    .to_string();
                if !common_str.is_empty() {
                    let media_dir = crate::lfs::resolve_lfs_media_dir(
                        runner,
                        repo_path,
                        std::path::Path::new(&common_str),
                    )
                    .await;
                    diff.lfs_diff =
                        crate::lfs::discover::parse_lfs_diff_metadata(&diff, Some(&media_dir));
                }
            }
            Ok(diff)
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
    let meta = handle.read_diff_metadata(oid)?;
    let mut args: Vec<&str> = vec![
        "--literal-pathspecs",
        "diff-tree",
        "-r",
        "-M",
        "--raw",
        "--numstat",
        "-z",
        "--no-commit-id",
    ];
    if let Some(parent) = meta.parents.first() {
        args.push(parent.as_str());
    } else {
        args.push("--root");
    }
    args.push(meta.oid.as_str());
    let out = runner.run_read(repo_path, &args).await?;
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
