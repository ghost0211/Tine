use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use futures_util::{StreamExt, stream};
use sha2::{Digest, Sha256};

use crate::cli::GitCommandRunner;
use crate::cli::proxy::{ProxyConfigResolution, redact_text};
use crate::cli::status::get_status;
use crate::error::{GitError, Result};
use crate::read::GixRepoHandle;
use crate::rebase::types::RepoOperationKind;
use crate::types::FileChangeKind;

use super::parse::{
    IndexGitlinkEntry, ParsedSubmoduleConfigs, SubmoduleConfigEntry, TreeGitlinkEntry,
    is_custom_update_command, parse_git_config_null_list, parse_gitfile_pointer,
    parse_ls_files_stage_z, parse_ls_tree_gitlinks_z,
};
use super::path::{
    display_submodule_url, inspect_gitmodules_path, is_disallowed_remote_helper,
    resolve_relative_url, resolve_safe_submodule_dir, safe_dot_relative_path, simplify_path_key,
    submodule_config_key, validate_submodule_branch, validate_submodule_path,
};
use super::proxy_resolve::{ExplicitProxyEntry, resolve_submodule_proxy};
use super::types::{
    MAX_SUBMODULE_BATCH_COUNT, MAX_SUBMODULE_DEPTH, SubmoduleActionAvailability,
    SubmoduleActionCapabilities, SubmoduleDetail, SubmoduleEntry, SubmoduleSnapshot,
    SubmoduleStateFlags, SubmoduleSyncPreviewItem,
};

const MAX_CONCURRENT_SUBMODULE_PROBES: usize = 4;
const MAX_GITFILE_BYTES: usize = 4096;

/// Callback supplying explicit per-repository proxy override entries from `repos.json`.
pub type ProxyLookupFn<'a> = &'a (dyn Fn(&Path) -> ExplicitProxyEntry + Send + Sync);

#[derive(Debug, Default)]
pub(crate) struct RepoSubmoduleContext {
    pub gitmodules: ParsedSubmoduleConfigs,
    pub gitmodules_error: Option<String>,
    pub gitmodules_conflicted: bool,
    pub gitmodules_dirty: bool,
    pub gitmodules_unstaged_dirty: bool,
    pub gitmodules_digest: Option<String>,
    pub local_config: ParsedSubmoduleConfigs,
    pub index_gitlinks: BTreeMap<String, IndexGitlinkEntry>,
    pub head_gitlinks: BTreeMap<String, TreeGitlinkEntry>,
    pub conflicted_paths: BTreeSet<String>,
    pub parent_head_oid: Option<String>,
    pub parent_head_branch: Option<String>,
    pub parent_is_detached: bool,
    pub parent_operation: Option<RepoOperationKind>,
    pub parent_default_remote_url: Option<String>,
    pub parent_common_dir: PathBuf,
    pub repo_identity: String,
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

pub(crate) fn canonical_common_dir(git_dir: &Path) -> PathBuf {
    let canonical = fs::canonicalize(git_dir).unwrap_or_else(|_| git_dir.to_path_buf());
    if let Ok(raw) = fs::read_to_string(canonical.join("commondir")) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let candidate = canonical.join(trimmed);
            if let Ok(resolved) = fs::canonicalize(&candidate) {
                return resolved;
            }
        }
    }
    canonical
}

pub(crate) async fn load_repo_submodule_context(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
) -> Result<RepoSubmoduleContext> {
    let canonical_git = fs::canonicalize(git_dir).unwrap_or_else(|_| git_dir.to_path_buf());
    let common_dir = canonical_common_dir(&canonical_git);
    let mut ctx = RepoSubmoduleContext {
        parent_common_dir: common_dir,
        parent_operation: detect_operation_in_git_dir(git_dir),
        repo_identity: simplify_path_key(&canonical_git),
        ..Default::default()
    };

    // Parent HEAD / branch (tolerates unborn HEAD).
    if let Ok(out) = runner
        .run_read(workdir, &["rev-parse", "--verify", "HEAD"])
        .await
    {
        let oid = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !oid.is_empty() {
            ctx.parent_head_oid = Some(oid);
        }
    }
    match runner
        .run_read(workdir, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .await
    {
        Ok(out) => {
            let branch = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !branch.is_empty() {
                ctx.parent_head_branch = Some(branch);
            }
        }
        Err(_) => {
            if ctx.parent_head_oid.is_some() {
                ctx.parent_is_detached = true;
            }
        }
    }

    // Index gitlinks + conflicts.
    let stage_out = runner
        .run_read(workdir, &["ls-files", "--stage", "-z"])
        .await?;
    let (index_gitlinks, conflicted_paths) = parse_ls_files_stage_z(&stage_out.stdout);
    ctx.index_gitlinks = index_gitlinks;
    ctx.gitmodules_conflicted = conflicted_paths.contains(".gitmodules");
    ctx.conflicted_paths = conflicted_paths;

    // HEAD gitlinks (skipped for unborn HEAD).
    if ctx.parent_head_oid.is_some() {
        let tree_out = runner
            .run_read(workdir, &["ls-tree", "-r", "-z", "HEAD"])
            .await?;
        ctx.head_gitlinks = parse_ls_tree_gitlinks_z(&tree_out.stdout);
    }

    // Local config (submodule.* and remote.*).
    let local_out = runner
        .run_read(workdir, &["config", "--local", "--null", "--list"])
        .await;
    if let Ok(out) = local_out {
        ctx.local_config = parse_git_config_null_list(&out.stdout);
    }
    if let Some(branch) = &ctx.parent_head_branch
        && let Ok(out) = runner
            .run_read(
                workdir,
                &["config", "--get", &format!("branch.{branch}.remote")],
            )
            .await
    {
        let remote = String::from_utf8_lossy(&out.stdout);
        ctx.parent_default_remote_url = ctx.local_config.remotes.get(remote.trim()).cloned();
    }
    if ctx.parent_default_remote_url.is_none() {
        ctx.parent_default_remote_url = pick_default_remote_url(&ctx.local_config);
    }

    // .gitmodules status (dirty / staged / untracked).
    if let Ok(gm_status) = runner
        .run_read(
            workdir,
            &[
                "--literal-pathspecs",
                "status",
                "--porcelain=v2",
                "-z",
                "--",
                ".gitmodules",
            ],
        )
        .await
    {
        let parsed = crate::parse::status_v2::parse_status_v2_z(&gm_status.stdout);
        ctx.gitmodules_dirty = !parsed.unstaged.is_empty()
            || !parsed.staged.is_empty()
            || !parsed.untracked.is_empty();
        ctx.gitmodules_unstaged_dirty = !parsed.unstaged.is_empty() || !parsed.untracked.is_empty();
        if !parsed.conflicted.is_empty() {
            ctx.gitmodules_conflicted = true;
        }
    }

    // .gitmodules content (never follows symlinks, tolerates corrupt syntax).
    match inspect_gitmodules_path(workdir) {
        Ok(Some(gm_path)) => {
            if let Ok(raw) = fs::read(&gm_path) {
                ctx.gitmodules_digest = Some(sha256_hex(&raw));
            }
            match runner
                .run_read(
                    workdir,
                    &["config", "--file", ".gitmodules", "--null", "--list"],
                )
                .await
            {
                Ok(out) => {
                    ctx.gitmodules = parse_git_config_null_list(&out.stdout);
                }
                Err(err) => {
                    ctx.gitmodules_error = Some(format!(
                        "Unable to parse .gitmodules: {}",
                        redact_text(&err.to_serializable().message)
                    ));
                }
            }
        }
        Ok(None) => {}
        Err(err) => {
            ctx.gitmodules_error = Some(redact_text(&err.to_serializable().message));
        }
    }

    Ok(ctx)
}

pub(crate) async fn check_gitmodules_unstaged(
    runner: &GitCommandRunner,
    workdir: &Path,
) -> Result<(bool, bool)> {
    let out = runner
        .run_read(
            workdir,
            &[
                "--literal-pathspecs",
                "status",
                "--porcelain=v2",
                "-z",
                "--",
                ".gitmodules",
            ],
        )
        .await?;
    let parsed = crate::parse::status_v2::parse_status_v2_z(&out.stdout);
    let has_unstaged = !parsed.unstaged.is_empty() || !parsed.untracked.is_empty();
    let has_conflict = !parsed.conflicted.is_empty();
    Ok((has_unstaged, has_conflict))
}

fn pick_default_remote_url(local_config: &ParsedSubmoduleConfigs) -> Option<String> {
    if let Some(url) = local_config.remotes.get("origin")
        && !url.trim().is_empty()
    {
        return Some(url.trim().to_string());
    }
    local_config
        .remotes
        .values()
        .find(|u| !u.trim().is_empty())
        .map(|u| u.trim().to_string())
}

/// Resolves a candidate URL with parent relative resolution and `url.<base>.insteadOf`.
pub(crate) async fn resolve_effective_transport_url(
    runner: &GitCommandRunner,
    repo_dir: &Path,
    raw_url: &str,
    parent_default_remote_url: Option<&str>,
) -> Result<String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err(GitError::InvalidInput {
            message: "Submodule URL is empty.".into(),
        });
    }
    let resolved_rel = if trimmed.starts_with("./") || trimmed.starts_with("../") {
        let base = parent_default_remote_url.ok_or_else(|| GitError::InvalidInput {
            message: "Cannot resolve relative submodule URL because the parent repository has no remote configured.".into(),
        })?;
        resolve_relative_url(base, trimmed)?
    } else {
        trimmed.to_string()
    };
    if resolved_rel.starts_with('-') || is_disallowed_remote_helper(&resolved_rel) {
        return Err(GitError::InvalidInput {
            message: "Unsupported or unsafe submodule URL.".into(),
        });
    }
    // Expand `url.<base>.insteadOf` without touching the network.
    let out = runner
        .run_read(repo_dir, &["ls-remote", "--get-url", "--", &resolved_rel])
        .await?;
    let expanded = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if expanded.is_empty() || expanded.chars().any(char::is_control) {
        return Err(GitError::InvalidInput {
            message: "Cannot resolve a safe submodule transport URL.".into(),
        });
    }
    if is_disallowed_remote_helper(&expanded) {
        return Err(GitError::InvalidInput {
            message: "Expanded submodule URL uses an unsupported or unsafe remote helper.".into(),
        });
    }
    Ok(expanded)
}

#[derive(Debug, Default)]
struct CandidateRecord {
    name: String,
    path: String,
    gm_entry: Option<SubmoduleConfigEntry>,
    local_entry: Option<SubmoduleConfigEntry>,
    index_entry: Option<IndexGitlinkEntry>,
    head_entry: Option<TreeGitlinkEntry>,
    has_invalid_utf8: bool,
}

fn collect_candidates(ctx: &RepoSubmoduleContext) -> Vec<CandidateRecord> {
    let mut by_path: BTreeMap<String, CandidateRecord> = BTreeMap::new();
    let mut name_by_path: BTreeMap<String, String> = BTreeMap::new();

    for gm in ctx.gitmodules.entries.values() {
        let Some(path) = gm.path.as_deref() else {
            continue;
        };
        name_by_path.insert(path.to_string(), gm.name.clone());
        let rec = by_path
            .entry(path.to_string())
            .or_insert_with(|| CandidateRecord {
                name: gm.name.clone(),
                path: path.to_string(),
                ..Default::default()
            });
        rec.name = gm.name.clone();
        rec.gm_entry = Some(gm.clone());
        rec.has_invalid_utf8 |= gm.has_invalid_utf8;
    }

    for (path, idx) in &ctx.index_gitlinks {
        let rec = by_path
            .entry(path.clone())
            .or_insert_with(|| CandidateRecord {
                name: name_by_path
                    .get(path)
                    .cloned()
                    .unwrap_or_else(|| path.clone()),
                path: path.clone(),
                ..Default::default()
            });
        rec.index_entry = Some(idx.clone());
        rec.has_invalid_utf8 |= idx.has_invalid_utf8;
    }

    for (path, head) in &ctx.head_gitlinks {
        let rec = by_path
            .entry(path.clone())
            .or_insert_with(|| CandidateRecord {
                name: name_by_path
                    .get(path)
                    .cloned()
                    .unwrap_or_else(|| path.clone()),
                path: path.clone(),
                ..Default::default()
            });
        rec.head_entry = Some(head.clone());
        rec.has_invalid_utf8 |= head.has_invalid_utf8;
    }

    // Attach local `submodule.<name>.*` configuration using resolved logical name.
    for rec in by_path.values_mut() {
        if let Some(local) = ctx.local_config.entries.get(&rec.name) {
            rec.local_entry = Some(local.clone());
            rec.has_invalid_utf8 |= local.has_invalid_utf8;
        } else if let Some(local) = ctx.local_config.entries.get(&rec.path) {
            rec.local_entry = Some(local.clone());
            rec.has_invalid_utf8 |= local.has_invalid_utf8;
        }
    }

    by_path.into_values().collect()
}

/// Checks whether a submodule directory contains its own valid Git repository
/// (directory or `gitdir:` file) distinct from the parent repository.
#[derive(Debug)]
struct RepoProbe {
    dir_exists: bool,
    dir_is_empty: bool,
    has_valid_git_repo: bool,
    is_git_file: bool,
    resolved_git_dir: Option<PathBuf>,
    unavailable_reason: Option<String>,
}

async fn probe_submodule_repo(
    runner: &GitCommandRunner,
    sub_dir: &Path,
    parent_git_dir: &Path,
    parent_common_dir: &Path,
) -> RepoProbe {
    let meta = match fs::symlink_metadata(sub_dir) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return RepoProbe {
                dir_exists: false,
                dir_is_empty: true,
                has_valid_git_repo: false,
                is_git_file: false,
                resolved_git_dir: None,
                unavailable_reason: None,
            };
        }
        Err(err) => {
            return RepoProbe {
                dir_exists: false,
                dir_is_empty: true,
                has_valid_git_repo: false,
                is_git_file: false,
                resolved_git_dir: None,
                unavailable_reason: Some(format!("Unable to inspect submodule directory: {err}")),
            };
        }
    };
    if meta.file_type().is_symlink() {
        return RepoProbe {
            dir_exists: true,
            dir_is_empty: false,
            has_valid_git_repo: false,
            is_git_file: false,
            resolved_git_dir: None,
            unavailable_reason: Some(
                "Submodule path is a symbolic link and will not be opened or modified.".into(),
            ),
        };
    }
    if !meta.is_dir() {
        return RepoProbe {
            dir_exists: true,
            dir_is_empty: false,
            has_valid_git_repo: false,
            is_git_file: false,
            resolved_git_dir: None,
            unavailable_reason: Some("Submodule path exists but is not a directory.".into()),
        };
    }

    let dir_is_empty = fs::read_dir(sub_dir)
        .map(|mut it| it.next().is_none())
        .unwrap_or(false);

    let dot_git = sub_dir.join(".git");
    let dot_git_meta = match fs::symlink_metadata(&dot_git) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return RepoProbe {
                dir_exists: true,
                dir_is_empty,
                has_valid_git_repo: false,
                is_git_file: false,
                resolved_git_dir: None,
                unavailable_reason: None,
            };
        }
        Err(err) => {
            return RepoProbe {
                dir_exists: true,
                dir_is_empty,
                has_valid_git_repo: false,
                is_git_file: false,
                resolved_git_dir: None,
                unavailable_reason: Some(format!("Unable to inspect .git entry: {err}")),
            };
        }
    };

    if dot_git_meta.file_type().is_symlink() {
        return RepoProbe {
            dir_exists: true,
            dir_is_empty: false,
            has_valid_git_repo: false,
            is_git_file: false,
            resolved_git_dir: None,
            unavailable_reason: Some(
                "Submodule .git entry is a symbolic link and will not be followed.".into(),
            ),
        };
    }

    let (is_git_file, candidate_git_dir) = if dot_git_meta.is_dir() {
        (false, dot_git)
    } else if dot_git_meta.is_file() {
        if dot_git_meta.len() > MAX_GITFILE_BYTES as u64 {
            return RepoProbe {
                dir_exists: true,
                dir_is_empty: false,
                has_valid_git_repo: false,
                is_git_file: true,
                resolved_git_dir: None,
                unavailable_reason: Some(
                    "Submodule .git pointer file is unexpectedly large.".into(),
                ),
            };
        }
        let content = match fs::read_to_string(&dot_git) {
            Ok(c) => c,
            Err(err) => {
                return RepoProbe {
                    dir_exists: true,
                    dir_is_empty: false,
                    has_valid_git_repo: false,
                    is_git_file: true,
                    resolved_git_dir: None,
                    unavailable_reason: Some(format!("Unable to read .git pointer file: {err}")),
                };
            }
        };
        let Some(target) = parse_gitfile_pointer(&content) else {
            return RepoProbe {
                dir_exists: true,
                dir_is_empty: false,
                has_valid_git_repo: false,
                is_git_file: true,
                resolved_git_dir: None,
                unavailable_reason: Some(
                    "Submodule .git file does not contain a valid gitdir pointer.".into(),
                ),
            };
        };
        let target_path = Path::new(&target);
        let resolved = if target_path.is_absolute() {
            target_path.to_path_buf()
        } else {
            sub_dir.join(target_path)
        };
        (true, resolved)
    } else {
        return RepoProbe {
            dir_exists: true,
            dir_is_empty: false,
            has_valid_git_repo: false,
            is_git_file: false,
            resolved_git_dir: None,
            unavailable_reason: Some("Submodule .git entry has an unsupported file type.".into()),
        };
    };

    let canonical_sub_git = match fs::canonicalize(&candidate_git_dir) {
        Ok(p) => p,
        Err(err) => {
            return RepoProbe {
                dir_exists: true,
                dir_is_empty: false,
                has_valid_git_repo: false,
                is_git_file,
                resolved_git_dir: None,
                unavailable_reason: Some(format!(
                    "Submodule Git directory is missing or unreadable: {err}"
                )),
            };
        }
    };
    if !canonical_sub_git.join("HEAD").is_file() {
        return RepoProbe {
            dir_exists: true,
            dir_is_empty: false,
            has_valid_git_repo: false,
            is_git_file,
            resolved_git_dir: Some(canonical_sub_git),
            unavailable_reason: Some("Submodule Git directory is missing its HEAD file.".into()),
        };
    }

    let canonical_sub_dir = match fs::canonicalize(sub_dir) {
        Ok(p) => p,
        Err(_) => sub_dir.to_path_buf(),
    };
    let canonical_parent_git =
        fs::canonicalize(parent_git_dir).unwrap_or_else(|_| parent_git_dir.to_path_buf());
    if canonical_sub_git == canonical_parent_git || canonical_sub_git == parent_common_dir {
        return RepoProbe {
            dir_exists: true,
            dir_is_empty: false,
            has_valid_git_repo: false,
            is_git_file,
            resolved_git_dir: None,
            unavailable_reason: Some(
                "Resolved Git directory matches the parent repository; refusing to treat it as a submodule."
                    .into(),
            ),
        };
    }

    // Confirm via Git itself that toplevel matches sub_dir and gitdir is distinct.
    let check_out = runner
        .run_read(
            sub_dir,
            &["rev-parse", "--show-toplevel", "--absolute-git-dir"],
        )
        .await;
    match check_out {
        Ok(out) => {
            let text = String::from_utf8_lossy(&out.stdout);
            let mut lines = text.lines();
            let (Some(top_raw), Some(abs_git_raw)) = (lines.next(), lines.next()) else {
                return RepoProbe {
                    dir_exists: true,
                    dir_is_empty: false,
                    has_valid_git_repo: false,
                    is_git_file,
                    resolved_git_dir: None,
                    unavailable_reason: Some(
                        "Unable to verify submodule repository boundaries.".into(),
                    ),
                };
            };
            let canonical_top =
                fs::canonicalize(top_raw.trim()).unwrap_or_else(|_| PathBuf::from(top_raw.trim()));
            let canonical_abs_git = fs::canonicalize(abs_git_raw.trim())
                .unwrap_or_else(|_| PathBuf::from(abs_git_raw.trim()));
            if canonical_top != canonical_sub_dir {
                return RepoProbe {
                    dir_exists: true,
                    dir_is_empty: false,
                    has_valid_git_repo: false,
                    is_git_file,
                    resolved_git_dir: None,
                    unavailable_reason: Some(
                        "Submodule directory resolves to an enclosing repository instead of its own worktree."
                            .into(),
                    ),
                };
            }
            if canonical_abs_git == canonical_parent_git || canonical_abs_git == parent_common_dir {
                return RepoProbe {
                    dir_exists: true,
                    dir_is_empty: false,
                    has_valid_git_repo: false,
                    is_git_file,
                    resolved_git_dir: None,
                    unavailable_reason: Some(
                        "Submodule Git directory resolves to the parent repository.".into(),
                    ),
                };
            }
            RepoProbe {
                dir_exists: true,
                dir_is_empty: false,
                has_valid_git_repo: true,
                is_git_file,
                resolved_git_dir: Some(canonical_abs_git),
                unavailable_reason: None,
            }
        }
        Err(err) => RepoProbe {
            dir_exists: true,
            dir_is_empty: false,
            has_valid_git_repo: false,
            is_git_file,
            resolved_git_dir: None,
            unavailable_reason: Some(format!(
                "Unable to inspect submodule Git repository: {}",
                redact_text(&err.to_serializable().message)
            )),
        },
    }
}

pub(crate) fn detect_operation_in_git_dir(git_dir: &Path) -> Option<RepoOperationKind> {
    if git_dir.join("rebase-merge").is_dir() || git_dir.join("rebase-apply").is_dir() {
        Some(RepoOperationKind::Rebase)
    } else if git_dir.join("MERGE_HEAD").is_file() {
        Some(RepoOperationKind::Merge)
    } else if git_dir.join("CHERRY_PICK_HEAD").is_file() {
        Some(RepoOperationKind::CherryPick)
    } else if git_dir.join("REVERT_HEAD").is_file() {
        Some(RepoOperationKind::Revert)
    } else if git_dir.join("sequencer/todo").is_file() {
        Some(RepoOperationKind::CherryPick)
    } else {
        None
    }
}

#[derive(Debug, Default)]
struct SubmoduleWorktreeInspection {
    actual_head_oid: Option<String>,
    current_branch: Option<String>,
    is_detached: bool,
    has_staged: bool,
    has_unstaged: bool,
    has_untracked: bool,
    has_conflicts: bool,
    staged_count: usize,
    unstaged_count: usize,
    untracked_count: usize,
    conflict_count: usize,
    operation: Option<RepoOperationKind>,
    has_nested_submodules: bool,
    inspection_error: Option<String>,
}

async fn inspect_valid_submodule_worktree(
    runner: &GitCommandRunner,
    sub_dir: &Path,
    sub_git_dir: &Path,
) -> SubmoduleWorktreeInspection {
    let mut info = SubmoduleWorktreeInspection {
        operation: detect_operation_in_git_dir(sub_git_dir),
        ..Default::default()
    };

    // Lightweight nested indicator: check `.gitmodules` exists and is non-empty regular file (not symlink).
    if let Ok(Some(gm)) = inspect_gitmodules_path(sub_dir)
        && let Ok(meta) = fs::metadata(gm)
    {
        info.has_nested_submodules = meta.len() > 0;
    }

    match get_status(runner, sub_dir).await {
        Ok(status) => {
            info.actual_head_oid = status.branch_oid.clone();
            info.current_branch = status.branch_head.clone();
            info.is_detached = status.branch_oid.is_some() && status.branch_head.is_none();
            info.staged_count = status.staged.len();
            info.unstaged_count = status.unstaged.len();
            info.untracked_count = status.untracked.len();
            info.conflict_count = status.conflicted.len();
            info.has_staged = !status.staged.is_empty();
            info.has_unstaged = !status.unstaged.is_empty();
            info.has_untracked = !status.untracked.is_empty();
            info.has_conflicts = !status.conflicted.is_empty();
        }
        Err(err) => {
            info.inspection_error = Some(format!(
                "Failed to read submodule status: {}",
                redact_text(&err.to_serializable().message)
            ));
        }
    }

    info
}

/// Git may delete ignored files during deinit and rm, even without --force.
/// Do not descend into an initialized nested worktree behind its own guard.
pub(crate) async fn verify_removal_contents(
    runner: &GitCommandRunner,
    sub_dir: &Path,
) -> Result<()> {
    let status = runner
        .run_read(
            sub_dir,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "-uall",
                "--ignored=matching",
                "--ignore-submodules=none",
            ],
        )
        .await?;
    if !status.stdout.is_empty() {
        return Err(GitError::InvalidInput {
            message: "Submodule contains changes, untracked or ignored files. Back them up and clear the worktree before deinitializing or removing it.".into(),
        });
    }
    let index = runner
        .run_read(sub_dir, &["ls-files", "--stage", "-z"])
        .await?;
    for item in index
        .stdout
        .split(|b| *b == 0)
        .filter(|r| r.starts_with(b"160000 "))
    {
        let path = std::str::from_utf8(item)
            .ok()
            .and_then(|s| s.split_once('\t'))
            .ok_or_else(|| GitError::InvalidInput {
                message: "Cannot verify nested submodule path.".into(),
            })?
            .1;
        let dir = resolve_safe_submodule_dir(sub_dir, path)?;
        if dir.try_exists()? && fs::read_dir(dir)?.next().is_some() {
            return Err(GitError::InvalidInput {
                message: format!(
                    "Deinitialize nested submodule '{path}' first to protect its files."
                ),
            });
        }
    }
    Ok(())
}

/// Checks whether a detached HEAD commit inside `sub_dir` is unreachable from any branch, tag, or remote ref.
pub(crate) async fn check_detached_unique_commit(
    runner: &GitCommandRunner,
    sub_dir: &Path,
    actual_head_oid: Option<&str>,
    is_detached: bool,
) -> bool {
    let Some(oid) = actual_head_oid else {
        return false;
    };
    if !is_detached {
        return false;
    }
    let Ok(out) = runner
        .run_read(
            sub_dir,
            &[
                "for-each-ref",
                "--count=1",
                "--format=%(refname)",
                "--contains",
                oid,
                "refs/heads",
                "refs/remotes",
                "refs/tags",
            ],
        )
        .await
    else {
        // Fail safe when we cannot prove reachability.
        return true;
    };
    String::from_utf8_lossy(&out.stdout).trim().is_empty()
}

/// Checks whether the submodule contains local commits not reachable from any remote-tracking branch
/// (or parent HEAD/Index gitlink when no remote-tracking branches exist).
pub(crate) async fn check_unpushed_local_commits(
    runner: &GitCommandRunner,
    sub_dir: &Path,
    actual_head_oid: Option<&str>,
    parent_head_gitlink: Option<&str>,
) -> bool {
    let has_remote_refs = runner
        .run_read(
            sub_dir,
            &[
                "for-each-ref",
                "--count=1",
                "--format=%(refname)",
                "refs/remotes",
            ],
        )
        .await
        .map(|out| !String::from_utf8_lossy(&out.stdout).trim().is_empty())
        .unwrap_or(false);

    if has_remote_refs {
        let branches_ahead = runner
            .run_read(
                sub_dir,
                &["rev-list", "-n", "1", "--branches", "--not", "--remotes"],
            )
            .await
            .map(|out| !String::from_utf8_lossy(&out.stdout).trim().is_empty())
            .unwrap_or(true);
        if branches_ahead {
            return true;
        }
        if actual_head_oid.is_some() {
            let head_ahead = runner
                .run_read(
                    sub_dir,
                    &["rev-list", "-n", "1", "HEAD", "--not", "--remotes"],
                )
                .await
                .map(|out| !String::from_utf8_lossy(&out.stdout).trim().is_empty())
                .unwrap_or(true);
            if head_ahead {
                return true;
            }
        }
        return false;
    }

    // Without remote refs, other local branches can still contain unique commits.
    if let Some(base) = parent_head_gitlink {
        let Ok(out) = runner
            .run_read(
                sub_dir,
                &["rev-list", "-n", "1", "--branches", "--not", base],
            )
            .await
        else {
            return true;
        };
        if !out.stdout.is_empty() {
            return true;
        }
    } else {
        return true;
    }
    if let Some(sub_head) = actual_head_oid
        && parent_head_gitlink != Some(sub_head)
    {
        return true;
    }
    false
}

/// Picks the default remote name inside an initialized submodule.
pub(crate) async fn resolve_submodule_default_remote(
    runner: &GitCommandRunner,
    sub_dir: &Path,
    current_branch: Option<&str>,
) -> Option<String> {
    if let Some(branch) = current_branch
        && let Ok(out) = runner
            .run_read(
                sub_dir,
                &[
                    "config",
                    "--local",
                    "--get",
                    &format!("branch.{branch}.remote"),
                ],
            )
            .await
    {
        let r = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !r.is_empty() && r != "." {
            return Some(r);
        }
    }
    if let Ok(out) = runner.run_read(sub_dir, &["remote"]).await {
        let remotes: Vec<String> = String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect();
        if remotes.iter().any(|r| r == "origin") {
            return Some("origin".to_string());
        }
        return remotes.into_iter().next();
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn compute_actions(
    entry_has_gm: bool,
    entry_has_index: bool,
    is_initialized: bool,
    is_checked_out: bool,
    has_invalid_utf8: bool,
    invalid_path_reason: Option<&str>,
    unavailable_reason: Option<&str>,
    has_dirty_or_conflict: bool,
    has_parent_conflict: bool,
    gitmodules_conflicted: bool,
    gitmodules_dirty_unstaged: bool,
    operation: Option<RepoOperationKind>,
    declared_url: Option<&str>,
    effective_url: Option<&str>,
    proxy_invalid_reason: Option<&str>,
) -> SubmoduleActionCapabilities {
    if has_invalid_utf8 {
        let deny = SubmoduleActionAvailability::deny(
            "Submodule path or configuration contains invalid UTF-8 and is read-only.",
        );
        return SubmoduleActionCapabilities {
            init: deny.clone(),
            init_and_update: deny.clone(),
            update: deny.clone(),
            update_to_remote: deny.clone(),
            sync: deny.clone(),
            deinit: deny.clone(),
            remove: deny.clone(),
            open_in_tab: deny,
        };
    }
    if let Some(reason) = invalid_path_reason {
        let deny = SubmoduleActionAvailability::deny(reason);
        return SubmoduleActionCapabilities {
            init: deny.clone(),
            init_and_update: deny.clone(),
            update: deny.clone(),
            update_to_remote: deny.clone(),
            sync: deny.clone(),
            deinit: deny.clone(),
            remove: deny.clone(),
            open_in_tab: deny,
        };
    }

    let init = if !entry_has_gm {
        SubmoduleActionAvailability::deny("Missing .gitmodules entry for this submodule.")
    } else if declared_url.is_none() {
        SubmoduleActionAvailability::deny("Submodule URL is missing in .gitmodules.")
    } else if gitmodules_conflicted {
        SubmoduleActionAvailability::deny("Resolve conflicts in .gitmodules first.")
    } else if is_initialized && is_checked_out {
        SubmoduleActionAvailability::deny("Submodule is already initialized and checked out.")
    } else if is_initialized {
        SubmoduleActionAvailability::deny("Submodule configuration is already registered.")
    } else {
        SubmoduleActionAvailability::allow()
    };

    let init_and_update = if let Some(reason) = unavailable_reason {
        SubmoduleActionAvailability::deny(reason)
    } else if has_parent_conflict {
        SubmoduleActionAvailability::deny("Resolve the parent repository gitlink conflict first.")
    } else if !entry_has_index {
        SubmoduleActionAvailability::deny("Submodule gitlink is missing from the parent index.")
    } else if !is_initialized && (!entry_has_gm || declared_url.is_none()) {
        SubmoduleActionAvailability::deny("Missing .gitmodules entry or URL.")
    } else if effective_url.is_none() && declared_url.is_none() {
        SubmoduleActionAvailability::deny("No repository URL is configured for this submodule.")
    } else if let Some(reason) = proxy_invalid_reason {
        SubmoduleActionAvailability::deny(reason)
    } else if is_checked_out && has_dirty_or_conflict {
        SubmoduleActionAvailability::deny(
            "Submodule has uncommitted changes, untracked files, or conflicts.",
        )
    } else if is_checked_out && operation.is_some() {
        SubmoduleActionAvailability::deny("Submodule has a Git operation in progress.")
    } else {
        SubmoduleActionAvailability::allow()
    };

    let update = if !is_initialized {
        SubmoduleActionAvailability::deny("Initialize this submodule first (or use Init & Update).")
    } else {
        init_and_update.clone()
    };

    let update_to_remote = if let Some(reason) = unavailable_reason {
        SubmoduleActionAvailability::deny(reason)
    } else if has_parent_conflict {
        SubmoduleActionAvailability::deny("Resolve the parent repository gitlink conflict first.")
    } else if !is_initialized && (!entry_has_gm || declared_url.is_none()) {
        SubmoduleActionAvailability::deny("Missing .gitmodules entry or URL.")
    } else if let Some(reason) = proxy_invalid_reason {
        SubmoduleActionAvailability::deny(reason)
    } else if is_checked_out && has_dirty_or_conflict {
        SubmoduleActionAvailability::deny(
            "Submodule has uncommitted changes, untracked files, or conflicts.",
        )
    } else if is_checked_out && operation.is_some() {
        SubmoduleActionAvailability::deny("Submodule has a Git operation in progress.")
    } else {
        SubmoduleActionAvailability::allow()
    };

    let sync = if !entry_has_gm {
        SubmoduleActionAvailability::deny("Missing .gitmodules entry for this submodule.")
    } else if declared_url.is_none() {
        SubmoduleActionAvailability::deny("Submodule URL is missing in .gitmodules.")
    } else if gitmodules_conflicted {
        SubmoduleActionAvailability::deny("Resolve conflicts in .gitmodules first.")
    } else {
        SubmoduleActionAvailability::allow()
    };

    let deinit = if !is_initialized && !is_checked_out {
        SubmoduleActionAvailability::deny("Submodule is not initialized.")
    } else if let Some(reason) = unavailable_reason {
        SubmoduleActionAvailability::deny(reason)
    } else if has_parent_conflict {
        SubmoduleActionAvailability::deny("Resolve the parent repository gitlink conflict first.")
    } else if !entry_has_index {
        SubmoduleActionAvailability::deny("Submodule gitlink is missing from the parent index.")
    } else if has_dirty_or_conflict {
        SubmoduleActionAvailability::deny(
            "Submodule has uncommitted changes, untracked files, or conflicts.",
        )
    } else if operation.is_some() {
        SubmoduleActionAvailability::deny("Submodule has a Git operation in progress.")
    } else {
        SubmoduleActionAvailability::allow()
    };

    let remove = if let Some(reason) = unavailable_reason {
        SubmoduleActionAvailability::deny(reason)
    } else if gitmodules_conflicted {
        SubmoduleActionAvailability::deny("Resolve conflicts in .gitmodules first.")
    } else if gitmodules_dirty_unstaged && entry_has_gm {
        SubmoduleActionAvailability::deny(
            "Stage or stash existing uncommitted changes to .gitmodules before removing a submodule.",
        )
    } else if has_parent_conflict {
        SubmoduleActionAvailability::deny("Resolve the parent repository gitlink conflict first.")
    } else if has_dirty_or_conflict {
        SubmoduleActionAvailability::deny(
            "Submodule has uncommitted changes, untracked files, or conflicts.",
        )
    } else if operation.is_some() {
        SubmoduleActionAvailability::deny("Submodule has a Git operation in progress.")
    } else {
        SubmoduleActionAvailability::allow()
    };

    let open_in_tab = if !is_checked_out {
        SubmoduleActionAvailability::deny("Submodule is not initialized or checked out.")
    } else if let Some(reason) = unavailable_reason {
        SubmoduleActionAvailability::deny(reason)
    } else {
        SubmoduleActionAvailability::allow()
    };

    SubmoduleActionCapabilities {
        init,
        init_and_update,
        update,
        update_to_remote,
        sync,
        deinit,
        remove,
        open_in_tab,
    }
}

#[allow(clippy::too_many_arguments)]
async fn build_entry(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    ctx: &RepoSubmoduleContext,
    cand: CandidateRecord,
    parent_chain: Vec<String>,
    parent_proxy_resolution: &ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'_>,
) -> (SubmoduleEntry, SubmoduleWorktreeInspection, Option<PathBuf>) {
    let invalid_path_reason = validate_submodule_path(&cand.path)
        .err()
        .map(|e| e.to_string());
    let declared_url_raw = cand
        .gm_entry
        .as_ref()
        .and_then(|e| e.url.clone())
        .filter(|u| !u.trim().is_empty());
    let local_url_raw = cand
        .local_entry
        .as_ref()
        .and_then(|e| e.url.clone())
        .filter(|u| !u.trim().is_empty());
    let configured_branch = cand
        .local_entry
        .as_ref()
        .and_then(|e| e.branch.clone())
        .or_else(|| cand.gm_entry.as_ref().and_then(|e| e.branch.clone()))
        .filter(|b| !b.trim().is_empty());
    let update_raw = cand
        .local_entry
        .as_ref()
        .and_then(|e| e.update.clone())
        .or_else(|| cand.gm_entry.as_ref().and_then(|e| e.update.clone()));
    let custom_update_command = update_raw
        .as_deref()
        .filter(|u| is_custom_update_command(u))
        .map(|_| "custom command hidden".to_owned());

    let sub_config_key = submodule_config_key(workdir, &cand.path);
    let sub_override = proxy_lookup(&sub_config_key);
    let resolved_proxy = resolve_submodule_proxy(&sub_override, parent_proxy_resolution);

    let mut unavailable_reason: Option<String>;
    let mut sub_dir_opt: Option<PathBuf> = None;
    let mut probe = RepoProbe {
        dir_exists: false,
        dir_is_empty: true,
        has_valid_git_repo: false,
        is_git_file: false,
        resolved_git_dir: None,
        unavailable_reason: None,
    };

    if cand.has_invalid_utf8 {
        unavailable_reason = Some(
            "Submodule path or configuration contains invalid UTF-8 bytes and is read-only.".into(),
        );
    } else if let Some(reason) = &invalid_path_reason {
        unavailable_reason = Some(reason.clone());
    } else {
        match resolve_safe_submodule_dir(workdir, &cand.path) {
            Ok(dir) => {
                probe = probe_submodule_repo(runner, &dir, git_dir, &ctx.parent_common_dir).await;
                unavailable_reason = probe.unavailable_reason.clone();
                sub_dir_opt = Some(dir);
            }
            Err(err) => {
                unavailable_reason = Some(err.to_serializable().message);
            }
        }
    }

    if unavailable_reason.is_none()
        && probe.dir_exists
        && !probe.dir_is_empty
        && !probe.has_valid_git_repo
    {
        unavailable_reason = Some(
            "The target directory is not empty and its repository identity cannot be verified."
                .into(),
        );
    }

    let wt_info = if probe.has_valid_git_repo
        && let (Some(sub_dir), Some(sub_git_dir)) = (&sub_dir_opt, &probe.resolved_git_dir)
    {
        inspect_valid_submodule_worktree(runner, sub_dir, sub_git_dir).await
    } else {
        SubmoduleWorktreeInspection::default()
    };

    if unavailable_reason.is_none()
        && let Some(err) = &wt_info.inspection_error
    {
        unavailable_reason = Some(err.clone());
    }

    let has_gm = cand.gm_entry.is_some();
    let has_index = cand.index_entry.is_some();
    let has_head = cand.head_entry.is_some();
    let head_oid = cand.head_entry.as_ref().map(|h| h.oid.clone());
    let index_oid = cand.index_entry.as_ref().and_then(|i| i.stage0_oid.clone());
    let has_parent_conflict = cand.index_entry.as_ref().is_some_and(|i| i.conflicted);
    let actual_head_oid = wt_info.actual_head_oid.clone();
    let is_initialized = local_url_raw.is_some() || probe.has_valid_git_repo;
    let is_checked_out = probe.has_valid_git_repo;

    let has_commit_drift = match (&head_oid, &index_oid, &actual_head_oid) {
        (Some(h), Some(i), Some(a)) => h != i || i != a,
        (Some(h), Some(i), None) => h != i,
        (Some(_), None, _) | (None, Some(_), _) => true,
        (None, None, _) => false,
    };

    let missing = (is_initialized && !probe.dir_exists)
        || (is_initialized
            && probe.dir_exists
            && probe.dir_is_empty
            && !probe.has_valid_git_repo
            && local_url_raw.is_none())
        || (has_index && !probe.dir_exists && is_initialized);

    let invalid_configuration = ctx.gitmodules_error.is_some()
        || (has_gm && declared_url_raw.is_none())
        || ((has_index || has_head) && !has_gm)
        || (has_gm && !has_index && !has_head)
        || invalid_path_reason.is_some()
        || custom_update_command.is_some()
        || declared_url_raw
            .as_deref()
            .is_some_and(is_disallowed_remote_helper)
        || local_url_raw
            .as_deref()
            .is_some_and(is_disallowed_remote_helper);

    let flags = SubmoduleStateFlags {
        uninitialized: !is_initialized,
        initialized: is_initialized,
        clean: is_checked_out
            && !has_commit_drift
            && !wt_info.has_staged
            && !wt_info.has_unstaged
            && !wt_info.has_untracked
            && !wt_info.has_conflicts
            && !has_parent_conflict
            && !missing
            && !invalid_configuration
            && unavailable_reason.is_none()
            && wt_info.operation.is_none(),
        commit_changed: has_commit_drift,
        modified: wt_info.has_staged || wt_info.has_unstaged,
        untracked: wt_info.has_untracked,
        conflicted: wt_info.has_conflicts || has_parent_conflict,
        missing,
        invalid_configuration,
        unavailable: unavailable_reason.is_some(),
    };

    let has_dirty_or_conflict = wt_info.has_staged
        || wt_info.has_unstaged
        || wt_info.has_untracked
        || wt_info.has_conflicts;

    let actions = compute_actions(
        has_gm,
        has_index,
        is_initialized,
        is_checked_out,
        cand.has_invalid_utf8,
        invalid_path_reason.as_deref(),
        unavailable_reason.as_deref(),
        has_dirty_or_conflict,
        has_parent_conflict,
        ctx.gitmodules_conflicted,
        ctx.gitmodules_unstaged_dirty,
        wt_info.operation,
        declared_url_raw.as_deref(),
        local_url_raw.as_deref(),
        resolved_proxy.info.invalid_reason.as_deref(),
    );

    let absolute_path = sub_dir_opt
        .as_ref()
        .filter(|_| invalid_path_reason.is_none() && !cand.has_invalid_utf8)
        .map(|p| simplify_path_key(p));

    let entry = SubmoduleEntry {
        name: cand.name,
        path: cand.path,
        parent_chain,
        declared_url: declared_url_raw.as_deref().map(display_submodule_url),
        effective_url: local_url_raw.as_deref().map(display_submodule_url),
        configured_branch,
        is_initialized,
        is_checked_out,
        has_valid_git_repo: probe.has_valid_git_repo,
        is_git_file: probe.is_git_file,
        has_gitmodules_entry: has_gm,
        has_head_gitlink: has_head,
        has_index_gitlink: has_index,
        head_oid,
        index_oid,
        actual_head_oid: actual_head_oid.clone(),
        current_branch: wt_info.current_branch.clone(),
        is_detached: wt_info.is_detached,
        has_commit_drift,
        has_staged_changes: wt_info.has_staged,
        has_unstaged_changes: wt_info.has_unstaged,
        has_untracked_files: wt_info.has_untracked,
        has_conflicts: wt_info.has_conflicts,
        has_parent_gitlink_conflict: has_parent_conflict,
        has_nested_submodules: wt_info.has_nested_submodules,
        custom_update_command,
        operation_in_progress: wt_info.operation,
        flags,
        unavailable_reason,
        has_invalid_utf8: cand.has_invalid_utf8,
        absolute_path,
        proxy: resolved_proxy.info,
        actions,
    };

    (entry, wt_info, sub_dir_opt)
}

/// Lists level-1 submodules of a repository without recursively scanning nested submodules.
/// Strictly read-only: never initializes, clones, fetches, or alters Git configuration.
pub async fn list_submodules(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    parent_proxy_resolution: &ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'_>,
) -> Result<Vec<SubmoduleEntry>> {
    let Some(workdir) = handle.workdir().map(Path::to_path_buf) else {
        // Bare repositories have no working tree or checked-out submodules.
        return Ok(Vec::new());
    };
    let git_dir = handle.git_dir().to_path_buf();
    list_submodules_in_dir(
        runner,
        &workdir,
        &git_dir,
        Vec::new(),
        parent_proxy_resolution,
        proxy_lookup,
    )
    .await
}

pub(crate) async fn list_submodules_in_dir(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    parent_chain: Vec<String>,
    parent_proxy_resolution: &ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'_>,
) -> Result<Vec<SubmoduleEntry>> {
    let ctx = load_repo_submodule_context(runner, workdir, git_dir).await?;
    let candidates = collect_candidates(&ctx);
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    // Poll at most four probes together, returning entries in the original
    // sorted order. Dropping the list future cancels all in-flight probes.
    Ok(stream::iter(candidates)
        .map(|cand| {
            build_entry(
                runner,
                workdir,
                git_dir,
                &ctx,
                cand,
                parent_chain.clone(),
                parent_proxy_resolution,
                proxy_lookup,
            )
        })
        .buffered(MAX_CONCURRENT_SUBMODULE_PROBES)
        .map(|(entry, _, _)| entry)
        .collect()
        .await)
}

/// Walks a `parent_chain` of relative submodule paths starting at the opened repository root,
/// verifying each hop is a safe, valid, non-cyclic Git repository.
pub async fn resolve_nested_workdir(
    runner: &GitCommandRunner,
    root_workdir: &Path,
    root_git_dir: &Path,
    parent_chain: &[String],
) -> Result<(PathBuf, PathBuf)> {
    if parent_chain.len() > MAX_SUBMODULE_DEPTH {
        return Err(GitError::InvalidInput {
            message: format!("Submodule nesting depth exceeds limit ({MAX_SUBMODULE_DEPTH})."),
        });
    }
    let mut cur_work =
        fs::canonicalize(root_workdir).unwrap_or_else(|_| root_workdir.to_path_buf());
    let mut cur_git = fs::canonicalize(root_git_dir).unwrap_or_else(|_| root_git_dir.to_path_buf());
    let mut visited = HashSet::new();
    visited.insert(cur_git.clone());

    for seg in parent_chain {
        validate_submodule_path(seg)?;
        if !is_index_gitlink(runner, &cur_work, seg).await? {
            return Err(GitError::InvalidInput {
                message: "Nested parent is not a registered Gitlink.".into(),
            });
        }
        let next_dir = resolve_safe_submodule_dir(&cur_work, seg)?;
        let common = canonical_common_dir(&cur_git);
        let probe = probe_submodule_repo(runner, &next_dir, &cur_git, &common).await;
        if !probe.has_valid_git_repo {
            return Err(GitError::InvalidInput {
                message: probe.unavailable_reason.unwrap_or_else(|| {
                    format!("Submodule '{seg}' is not initialized or checked out.")
                }),
            });
        }
        let next_git = probe
            .resolved_git_dir
            .ok_or_else(|| GitError::InvalidInput {
                message: format!("Unable to resolve Git directory for submodule '{seg}'."),
            })?;
        if !visited.insert(next_git.clone()) {
            return Err(GitError::InvalidInput {
                message: "Detected cyclic submodule reference; stopping traversal.".into(),
            });
        }
        cur_work = next_dir;
        cur_git = next_git;
    }

    Ok((cur_work, cur_git))
}

/// Lazily lists direct children of an initialized nested submodule identified by `parent_chain`.
pub async fn list_nested_submodules(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    parent_chain: &[String],
    parent_proxy_resolution: &ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'_>,
) -> Result<Vec<SubmoduleEntry>> {
    if parent_chain.is_empty() {
        return list_submodules(runner, handle, parent_proxy_resolution, proxy_lookup).await;
    }
    let root_workdir = handle.workdir().ok_or_else(|| GitError::InvalidInput {
        message: "Bare repositories have no working tree submodules.".into(),
    })?;
    let (target_work, target_git) =
        resolve_nested_workdir(runner, root_workdir, handle.git_dir(), parent_chain).await?;

    // Resolve effective proxy for the enclosing submodule before listing its children.
    let mut effective_parent = parent_proxy_resolution.clone();
    for depth in 0..parent_chain.len() {
        let key = submodule_config_key(root_workdir, &parent_chain[..=depth].join("/"));
        let resolved = resolve_submodule_proxy(&proxy_lookup(&key), &effective_parent);
        effective_parent = match resolved.effective {
            Ok(cfg) => ProxyConfigResolution::Valid(cfg),
            Err(reason) => ProxyConfigResolution::Invalid { reason },
        };
    }

    list_submodules_in_dir(
        runner,
        &target_work,
        &target_git,
        parent_chain.to_vec(),
        &effective_parent,
        proxy_lookup,
    )
    .await
}

pub(crate) fn build_snapshot_from_parts(
    repo_identity: &str,
    path: &str,
    name: Option<&str>,
    ctx: &RepoSubmoduleContext,
    entry: &SubmoduleEntry,
    declared_url_raw: Option<&str>,
    configured_url_raw: Option<&str>,
) -> SubmoduleSnapshot {
    let declared_url_digest = declared_url_raw.map(|u| sha256_hex(u.as_bytes()));
    let configured_url_digest = configured_url_raw.map(|u| sha256_hex(u.as_bytes()));
    let payload = serde_json::json!({
        "repo": repo_identity,
        "path": path,
        "name": name,
        "parentHead": ctx.parent_head_oid,
        "parentBranch": ctx.parent_head_branch,
        "headLink": entry.head_oid,
        "indexLink": entry.index_oid,
        "actualHead": entry.actual_head_oid,
        "actualBranch": entry.current_branch,
        "unavailable": entry.unavailable_reason,
        "parentOperation": ctx.parent_operation,
        "defaultRemote": ctx.parent_default_remote_url,
        "declaredUrl": declared_url_digest,
        "configuredUrl": configured_url_digest,
        "branch": entry.configured_branch,
        "gmDigest": ctx.gitmodules_digest,
        "init": entry.is_initialized,
        "checkedOut": entry.is_checked_out,
        "staged": entry.has_staged_changes,
        "unstaged": entry.has_unstaged_changes,
        "untracked": entry.has_untracked_files,
        "conflict": entry.has_conflicts || entry.has_parent_gitlink_conflict,
        "op": entry.operation_in_progress,
    });
    let snapshot_id = sha256_hex(payload.to_string().as_bytes());
    SubmoduleSnapshot {
        repo_identity: repo_identity.to_string(),
        path: path.to_string(),
        name: name.map(str::to_string),
        parent_head_oid: ctx.parent_head_oid.clone(),
        parent_head_branch: ctx.parent_head_branch.clone(),
        head_gitlink_oid: entry.head_oid.clone(),
        index_gitlink_oid: entry.index_oid.clone(),
        actual_head_oid: entry.actual_head_oid.clone(),
        declared_url_digest,
        configured_url_digest,
        configured_branch: entry.configured_branch.clone(),
        gitmodules_digest: ctx.gitmodules_digest.clone(),
        is_initialized: entry.is_initialized,
        is_checked_out: entry.is_checked_out,
        has_staged: entry.has_staged_changes,
        has_unstaged: entry.has_unstaged_changes,
        has_untracked: entry.has_untracked_files,
        has_conflict: entry.has_conflicts || entry.has_parent_gitlink_conflict,
        operation_kind: entry.operation_in_progress,
        snapshot_id,
    }
}

/// Computes the authoritative stale-check snapshot for a submodule inside `workdir`.
pub(crate) async fn compute_submodule_snapshot(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    path: &str,
    parent_proxy_resolution: &ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'_>,
) -> Result<(
    SubmoduleEntry,
    SubmoduleSnapshot,
    RepoSubmoduleContext,
    Option<PathBuf>,
)> {
    let ctx = load_repo_submodule_context(runner, workdir, git_dir).await?;
    let cand = collect_candidates(&ctx)
        .into_iter()
        .find(|c| c.path == path)
        .ok_or_else(|| GitError::StaleSnapshot {
            message: format!(
                "Submodule '{path}' no longer exists in this repository. Refresh and try again."
            ),
        })?;
    let declared_url_raw = cand.gm_entry.as_ref().and_then(|e| e.url.clone());
    let configured_url_raw = cand.local_entry.as_ref().and_then(|e| e.url.clone());
    let (entry, _wt, sub_dir) = build_entry(
        runner,
        workdir,
        git_dir,
        &ctx,
        cand,
        Vec::new(),
        parent_proxy_resolution,
        proxy_lookup,
    )
    .await;
    let snapshot = build_snapshot_from_parts(
        &ctx.repo_identity,
        &entry.path,
        Some(&entry.name),
        &ctx,
        &entry,
        declared_url_raw.as_deref(),
        configured_url_raw.as_deref(),
    );
    Ok((entry, snapshot, ctx, sub_dir))
}

/// Returns complete inspection details, safety warnings, remote branch resolution, and snapshot
/// for one submodule (optionally inside a nested `parent_chain`).
pub async fn get_submodule_detail(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    parent_chain: &[String],
    path: &str,
    parent_proxy_resolution: &ProxyConfigResolution,
    proxy_lookup: ProxyLookupFn<'_>,
) -> Result<SubmoduleDetail> {
    let root_workdir = handle.workdir().ok_or_else(|| GitError::InvalidInput {
        message: "Bare repositories have no working tree submodules.".into(),
    })?;
    let (workdir, git_dir) = if parent_chain.is_empty() {
        (root_workdir.to_path_buf(), handle.git_dir().to_path_buf())
    } else {
        resolve_nested_workdir(runner, root_workdir, handle.git_dir(), parent_chain).await?
    };

    let ctx = load_repo_submodule_context(runner, &workdir, &git_dir).await?;
    let cand = collect_candidates(&ctx)
        .into_iter()
        .find(|c| c.path == path)
        .ok_or_else(|| GitError::InvalidInput {
            message: format!("Submodule '{path}' was not found."),
        })?;
    let declared_url_raw = cand.gm_entry.as_ref().and_then(|e| e.url.clone());
    let configured_url_raw = cand.local_entry.as_ref().and_then(|e| e.url.clone());

    let mut effective_parent = parent_proxy_resolution.clone();
    for depth in 0..parent_chain.len() {
        let key = submodule_config_key(root_workdir, &parent_chain[..=depth].join("/"));
        let resolved = resolve_submodule_proxy(&proxy_lookup(&key), &effective_parent);
        effective_parent = match resolved.effective {
            Ok(cfg) => ProxyConfigResolution::Valid(cfg),
            Err(reason) => ProxyConfigResolution::Invalid { reason },
        };
    }

    let (entry, wt_info, sub_dir_opt) = build_entry(
        runner,
        &workdir,
        &git_dir,
        &ctx,
        cand,
        parent_chain.to_vec(),
        &effective_parent,
        proxy_lookup,
    )
    .await;

    let snapshot = build_snapshot_from_parts(
        &ctx.repo_identity,
        &entry.path,
        Some(&entry.name),
        &ctx,
        &entry,
        declared_url_raw.as_deref(),
        configured_url_raw.as_deref(),
    );

    let resolved_target_url = if let Some(raw) = declared_url_raw.as_deref() {
        resolve_effective_transport_url(
            runner,
            &workdir,
            raw,
            ctx.parent_default_remote_url.as_deref(),
        )
        .await
        .ok()
        .map(|u| display_submodule_url(&u))
    } else {
        None
    };

    let mut resolved_remote_name = None;
    let mut resolved_remote_branch = None;
    let mut remote_target_note = None;
    let mut has_detached_unique_commit = false;
    let mut has_unpushed_local_commits = false;

    if entry.has_valid_git_repo
        && let Some(sub_dir) = &sub_dir_opt
    {
        resolved_remote_name =
            resolve_submodule_default_remote(runner, sub_dir, entry.current_branch.as_deref())
                .await;
        has_detached_unique_commit = check_detached_unique_commit(
            runner,
            sub_dir,
            entry.actual_head_oid.as_deref(),
            entry.is_detached,
        )
        .await;
        has_unpushed_local_commits = check_unpushed_local_commits(
            runner,
            sub_dir,
            entry.actual_head_oid.as_deref(),
            entry.head_oid.as_deref(),
        )
        .await;
    }

    match entry.configured_branch.as_deref() {
        Some(".") => {
            if let Some(parent_branch) = &ctx.parent_head_branch {
                resolved_remote_branch = Some(parent_branch.clone());
                remote_target_note = Some(format!(
                    "branch = '.' follows the parent repository's current branch ({parent_branch})."
                ));
            } else {
                remote_target_note = Some(
                    "branch = '.' requires the parent repository to be on a named branch (currently detached or unborn)."
                        .into(),
                );
            }
        }
        Some(branch) => {
            resolved_remote_branch = Some(branch.to_string());
            if let Err(err) = validate_submodule_branch(branch, true) {
                remote_target_note = Some(err.to_string());
            }
        }
        None => {
            remote_target_note = Some(
                "No tracking branch configured; Update to Remote will use the remote's default HEAD branch (origin/HEAD)."
                    .into(),
            );
        }
    }

    let mut safety_warnings = Vec::new();
    if let Some(err) = &ctx.gitmodules_error {
        safety_warnings.push(err.clone());
    }
    if ctx.gitmodules_conflicted {
        safety_warnings.push(".gitmodules has unresolved merge conflicts.".into());
    }
    if let Some(cmd) = &entry.custom_update_command {
        safety_warnings.push(format!(
            "Custom submodule update command ({cmd}) was detected and will NOT be executed. Tine always uses explicit checkout mode."
        ));
    }
    if has_detached_unique_commit {
        safety_warnings.push(
            "Submodule HEAD is a detached local commit not reachable from any branch, tag, or remote ref."
                .into(),
        );
    }
    if has_unpushed_local_commits {
        safety_warnings.push(
            "Submodule contains local commits not reachable from any remote-tracking branch."
                .into(),
        );
    }

    let mut entry = entry;
    if let Some(dir) = &sub_dir_opt
        && entry.has_valid_git_repo
        && (entry.actions.remove.enabled || entry.actions.deinit.enabled)
        && let Err(err) = verify_removal_contents(runner, dir).await
    {
        let reason = err.to_serializable().message;
        entry.actions.remove = SubmoduleActionAvailability::deny(&reason);
        entry.actions.deinit = SubmoduleActionAvailability::deny(&reason);
        safety_warnings.push(reason);
    }
    if has_detached_unique_commit {
        let reason = "Submodule HEAD is a detached local commit not reachable from any branch, tag, or remote ref. Create a branch first.";
        if entry.actions.update.enabled {
            entry.actions.update = SubmoduleActionAvailability::deny(reason);
        }
        if entry.actions.init_and_update.enabled {
            entry.actions.init_and_update = SubmoduleActionAvailability::deny(reason);
        }
        if entry.actions.update_to_remote.enabled {
            entry.actions.update_to_remote = SubmoduleActionAvailability::deny(reason);
        }
        if entry.actions.deinit.enabled {
            entry.actions.deinit = SubmoduleActionAvailability::deny(reason);
        }
    }
    if has_unpushed_local_commits && entry.actions.remove.enabled {
        entry.actions.remove = SubmoduleActionAvailability::deny(
            "Submodule contains local commits not reachable from any remote-tracking branch. Push or back up them before removing.",
        );
    }
    if entry.has_parent_gitlink_conflict {
        safety_warnings
            .push("The parent repository has an unmerged gitlink conflict at this path.".into());
    }
    if entry.has_gitmodules_entry && !entry.has_index_gitlink && !entry.has_head_gitlink {
        safety_warnings.push(
            ".gitmodules declares this submodule, but its gitlink entry is missing from HEAD and the index."
                .into(),
        );
    }
    if !entry.has_gitmodules_entry && (entry.has_index_gitlink || entry.has_head_gitlink) {
        safety_warnings.push(
            "Gitlink entry exists in the parent repository, but .gitmodules is missing a mapping for it."
                .into(),
        );
    }
    if let Some(reason) = &entry.proxy.invalid_reason {
        safety_warnings.push(format!("Proxy configuration error: {reason}"));
    }

    Ok(SubmoduleDetail {
        entry,
        resolved_target_url,
        resolved_remote_name,
        resolved_remote_branch,
        remote_target_note,
        gitmodules_conflicted: ctx.gitmodules_conflicted,
        gitmodules_dirty: ctx.gitmodules_dirty,
        gitmodules_error: ctx.gitmodules_error,
        has_detached_unique_commit,
        has_unpushed_local_commits,
        safety_warnings,
        snapshot,
        workdir_parent_path: simplify_path_key(&workdir),
        staged_count: wt_info.staged_count,
        unstaged_count: wt_info.unstaged_count,
        untracked_count: wt_info.untracked_count,
        conflict_count: wt_info.conflict_count,
    })
}

/// Previews current vs target `.gitmodules` URLs (redacted) before executing `submodule sync`.
pub async fn preview_sync_urls(
    runner: &GitCommandRunner,
    handle: &GixRepoHandle,
    target_path: Option<&str>,
    recursive: bool,
) -> Result<Vec<SubmoduleSyncPreviewItem>> {
    let root_workdir = handle.workdir().ok_or_else(|| GitError::InvalidInput {
        message: "Bare repositories have no working tree submodules.".into(),
    })?;
    preview_sync_in_dir(
        runner,
        root_workdir,
        handle.git_dir(),
        target_path,
        recursive,
    )
    .await
}

pub async fn preview_sync_in_dir(
    runner: &GitCommandRunner,
    workdir: &Path,
    git_dir: &Path,
    target_path: Option<&str>,
    recursive: bool,
) -> Result<Vec<SubmoduleSyncPreviewItem>> {
    let mut visited = HashSet::new();
    let mut items = Vec::new();
    collect_sync_preview(
        runner,
        workdir,
        git_dir,
        target_path,
        recursive,
        0,
        &mut visited,
        &mut items,
    )
    .await?;
    Ok(items)
}

#[allow(clippy::too_many_arguments)]
fn collect_sync_preview<'a>(
    runner: &'a GitCommandRunner,
    workdir: &'a Path,
    git_dir: &'a Path,
    target_path: Option<&'a str>,
    recursive: bool,
    depth: usize,
    visited: &'a mut HashSet<PathBuf>,
    items: &'a mut Vec<SubmoduleSyncPreviewItem>,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<()>> + Send + 'a>> {
    Box::pin(async move {
        if depth > MAX_SUBMODULE_DEPTH || items.len() >= MAX_SUBMODULE_BATCH_COUNT {
            return Ok(());
        }
        let canonical_git = fs::canonicalize(git_dir).unwrap_or_else(|_| git_dir.to_path_buf());
        if !visited.insert(canonical_git) {
            return Ok(());
        }
        let ctx = load_repo_submodule_context(runner, workdir, git_dir).await?;
        let candidates = collect_candidates(&ctx);
        for cand in candidates {
            if items.len() >= MAX_SUBMODULE_BATCH_COUNT {
                break;
            }
            if let Some(only) = target_path
                && cand.path != only
            {
                continue;
            }
            let declared_raw = cand.gm_entry.as_ref().and_then(|e| e.url.clone());
            let current_raw = cand.local_entry.as_ref().and_then(|e| e.url.clone());
            let mut blocked_reason = None;
            let target_resolved = if cand.has_invalid_utf8 {
                blocked_reason = Some("Contains invalid UTF-8 bytes.".into());
                None
            } else if let Err(err) = resolve_safe_submodule_dir(workdir, &cand.path) {
                blocked_reason = Some(err.to_string());
                None
            } else if ctx.gitmodules_conflicted {
                blocked_reason = Some("Resolve conflicts in .gitmodules first.".into());
                None
            } else if let Some(raw) = declared_raw.as_deref() {
                match resolve_effective_transport_url(
                    runner,
                    workdir,
                    raw,
                    ctx.parent_default_remote_url.as_deref(),
                )
                .await
                {
                    Ok(u) => Some(u),
                    Err(err) => {
                        blocked_reason = Some(err.to_serializable().message);
                        None
                    }
                }
            } else {
                blocked_reason = Some("Missing URL in .gitmodules.".into());
                None
            };

            let current_display = current_raw.as_deref().map(display_submodule_url);
            let target_display = target_resolved.as_deref().map(display_submodule_url);
            let will_change = current_raw.as_deref() != target_resolved.as_deref()
                && blocked_reason.is_none()
                && target_resolved.is_some();

            let identity = serde_json::json!([
                ctx.repo_identity,
                ctx.parent_head_oid,
                ctx.gitmodules_digest,
                cand.name,
                cand.path,
                current_raw,
                target_resolved,
                blocked_reason,
                cand.index_entry
                    .as_ref()
                    .and_then(|i| i.stage0_oid.as_ref())
            ]);
            items.push(SubmoduleSyncPreviewItem {
                snapshot_id: sha256_hex(identity.to_string().as_bytes()),
                name: cand.name.clone(),
                path: cand.path.clone(),
                current_url_display: current_display,
                target_url_display: target_display,
                will_change,
                blocked_reason,
                depth,
            });

            if recursive && let Ok(sub_dir) = resolve_safe_submodule_dir(workdir, &cand.path) {
                let probe =
                    probe_submodule_repo(runner, &sub_dir, git_dir, &ctx.parent_common_dir).await;
                if probe.has_valid_git_repo
                    && let Some(sub_git) = probe.resolved_git_dir
                {
                    collect_sync_preview(
                        runner,
                        &sub_dir,
                        &sub_git,
                        None,
                        true,
                        depth + 1,
                        visited,
                        items,
                    )
                    .await?;
                }
            }
        }
        Ok(())
    })
}

/// Checks if a path is recorded as a gitlink (`160000`) in the repository's index.
pub async fn is_index_gitlink(
    runner: &GitCommandRunner,
    workdir: &Path,
    path: &str,
) -> Result<bool> {
    let safe = safe_dot_relative_path(path);
    let out = runner
        .run_read(
            workdir,
            &[
                "--literal-pathspecs",
                "ls-files",
                "--stage",
                "-z",
                "--",
                &safe,
            ],
        )
        .await?;
    let (gitlinks, _) = parse_ls_files_stage_z(&out.stdout);
    Ok(gitlinks.contains_key(path))
}

/// Reads the remote effective URL for a submodule's remote (used by `update_to_remote` and `sync`).
pub(crate) async fn get_submodule_remote_url(
    runner: &GitCommandRunner,
    sub_dir: &Path,
    remote: &str,
) -> Result<String> {
    let out = runner
        .run_read(sub_dir, &["ls-remote", "--get-url", "--", remote])
        .await?;
    let url = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if is_disallowed_remote_helper(&url) || url.chars().any(char::is_control) {
        return Err(GitError::InvalidInput {
            message: "Unsupported submodule remote transport.".into(),
        });
    }
    if url.is_empty() {
        return Err(GitError::InvalidInput {
            message: format!("Remote '{remote}' has no valid URL."),
        });
    }
    Ok(url)
}

/// Maps a parent repository `FileChangeKind` for `.gitmodules` sanity checks.
#[allow(dead_code)]
pub(crate) fn is_dirty_kind(kind: FileChangeKind) -> bool {
    kind != FileChangeKind::Unmodified
}
