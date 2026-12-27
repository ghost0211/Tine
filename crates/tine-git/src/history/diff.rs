use std::path::Path;

use tokio::sync::watch;

use crate::cli::GitCommandRunner;
use crate::error::{GitError, Result};
use crate::history::content::{short_oid, validate_full_commit_oid, validate_history_path};
use crate::history::types::{HistoricalFileDiffRequest, HistoricalFileDiffResult};
use crate::parse::diff::parse_unified_diff;
use crate::read::GixRepoHandle;
use crate::types::{DiffOptions, FileChangeKind, FileDiff};

const MAX_HISTORY_DIFF_OUTPUT_BYTES: usize = 64 * 1024 * 1024;

pub async fn get_historical_file_diff(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    repo_path: &Path,
    request: &HistoricalFileDiffRequest,
    cancel: Option<watch::Receiver<bool>>,
) -> Result<HistoricalFileDiffResult> {
    validate_full_commit_oid(&request.oid)?;
    validate_history_path(&request.path)?;
    if let Some(old_path) = request.old_path.as_deref() {
        validate_history_path(old_path)?;
    }
    let metadata = handle
        .read_diff_metadata(&request.oid)
        .map_err(|_| GitError::InvalidInput {
            message: "The selected commit no longer exists in this repository.".into(),
        })?;

    let is_merge = metadata.parents.len() > 1;
    let (base_oid, base_short_oid, base_subject, parent_index) = if metadata.parents.is_empty() {
        if request.parent_index.is_some() {
            return Err(GitError::InvalidInput {
                message: "A root commit has no parent to compare against.".into(),
            });
        }
        (None, None, None, None)
    } else {
        let requested = request.parent_index.unwrap_or(1);
        if requested == 0 || requested as usize > metadata.parents.len() {
            return Err(GitError::InvalidInput {
                message: format!(
                    "Parent index must be between 1 and {} for this commit.",
                    metadata.parents.len()
                ),
            });
        }
        let base = metadata.parents[(requested - 1) as usize].clone();
        let base_meta = handle.read_commit_metadata(&base).ok();
        let short = short_oid(&base);
        let subject = base_meta.map(|m| m.subject);
        (
            Some(base),
            Some(short),
            subject,
            is_merge.then_some(requested),
        )
    };

    let mut paths: Vec<&str> = Vec::new();
    if let Some(old) = request.old_path.as_deref() {
        paths.push(old);
    }
    if !paths.contains(&request.path.as_str()) {
        paths.push(request.path.as_str());
    }

    let options = DiffOptions::sanitized(request.context_lines, request.ignore_whitespace);
    let unified_arg = format!("-U{}", options.context_lines);

    let mut args: Vec<&str> = vec![
        "--literal-pathspecs",
        if base_oid.is_some() {
            "diff"
        } else {
            "diff-tree"
        },
    ];
    if base_oid.is_none() {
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
    if let Some(base) = base_oid.as_deref() {
        args.push(base);
    }
    args.push(metadata.oid.as_str());
    args.push("--");
    args.extend(paths);

    let output = match runner
        .run_read_bounded(
            repo_path,
            &args,
            Some(MAX_HISTORY_DIFF_OUTPUT_BYTES),
            cancel,
        )
        .await
    {
        Ok(output) => output,
        Err(GitError::OutputLimitExceeded { .. }) => {
            let diff = FileDiff {
                patch_id: None,
                old_path: request
                    .old_path
                    .clone()
                    .or_else(|| Some(request.path.clone())),
                new_path: Some(request.path.clone()),
                status: FileChangeKind::Modified,
                is_binary: false,
                is_truncated: true,
                total_bytes: MAX_HISTORY_DIFF_OUTPUT_BYTES,
                additions: 0,
                deletions: 0,
                hunks: Vec::new(),
                raw_headers: vec![format!(
                    "Diff output exceeded the {} MiB safety limit.",
                    MAX_HISTORY_DIFF_OUTPUT_BYTES / (1024 * 1024)
                )],
                lfs_diff: None,
                ignore_whitespace: options.ignore_whitespace,
            };
            return Ok(HistoricalFileDiffResult {
                oid: metadata.oid.clone(),
                short_oid: short_oid(&metadata.oid),
                path: request.path.clone(),
                old_path: diff.old_path.clone(),
                status: diff.status,
                base_oid,
                base_short_oid,
                base_subject,
                parent_index,
                is_merge,
                parents: metadata.parents,
                diff,
            });
        }
        Err(err) => return Err(err),
    };

    let mut diff = parse_unified_diff(
        &output.stdout,
        &request.path,
        FileChangeKind::Modified,
        request.force_large,
    );
    diff.ignore_whitespace = options.ignore_whitespace;
    Ok(HistoricalFileDiffResult {
        oid: metadata.oid.clone(),
        short_oid: short_oid(&metadata.oid),
        path: request.path.clone(),
        old_path: diff.old_path.clone(),
        status: diff.status,
        base_oid,
        base_short_oid,
        base_subject,
        parent_index,
        is_merge,
        parents: metadata.parents,
        diff,
    })
}
