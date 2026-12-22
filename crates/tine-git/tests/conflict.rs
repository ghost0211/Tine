use std::fs;
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tempfile::TempDir;
use tine_git::cli::stash::{self, StashAction};
use tine_git::cli::status::get_status;
use tine_git::cli::{CommandLogStore, GitCommandRunner};
use tine_git::conflict::{
    ConflictContentKind, ConflictSide, ConflictStyleConfig, DocumentMapping, LineRange,
    MergeRawInputs, SaveConflictRequest, build_merge_document, count_conflict_marker_blocks,
    get_conflict_file, get_conflict_merge_document, replace_block_lines,
    resolve_conflict_as_deleted, resolve_conflict_current, resolve_conflict_with_side,
    save_conflict_result,
};
use tine_git::error::GitError;
use tine_git::read::GixRepoHandle;
use tine_git::rebase::helper::EditorHelperCommand;
use tine_git::rebase::{
    OperationPauseReason, RebaseOutcome, RebasePlanItem, RebasePlanSubmission, RebaseSession,
    RebaseSessionConfig, RebaseTodoAction, RepoOperationKind, SubmitRebaseMessage,
};
use tine_git::types::ConflictKind;

fn git_run(dir: &Path, args: &[&str], envs: &[(&str, &str)]) -> Output {
    let mut cmd = Command::new("git");
    cmd.current_dir(dir)
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_AUTHOR_NAME", "Tine Tester")
        .env("GIT_AUTHOR_EMAIL", "tester@tine.dev")
        .env("GIT_COMMITTER_NAME", "Tine Tester")
        .env("GIT_COMMITTER_EMAIL", "tester@tine.dev");
    for (k, v) in envs {
        cmd.env(k, v);
    }
    cmd.output().expect("spawn git")
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = git_run(dir, args, &[]);
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn git_stdin(dir: &Path, args: &[&str], input: &[u8]) -> Output {
    let mut child = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("LC_ALL", "C")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn git stdin");
    use std::io::Write;
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(input)
        .expect("write stdin");
    child.wait_with_output().expect("wait git")
}

fn init_repo() -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    git(p, &["init", "-b", "main"]);
    git(p, &["config", "user.name", "Tine Tester"]);
    git(p, &["config", "user.email", "tester@tine.dev"]);
    git(p, &["config", "core.autocrlf", "false"]);
    // Keep tests deterministic even when the suite runs with a simulated
    // Windows GIT_CONFIG_COUNT=core.autocrlf=true environment. Tests for
    // autocrlf / eol attributes explicitly remove this file.
    fs::create_dir_all(p.join(".git/info")).unwrap();
    fs::write(p.join(".git/info/attributes"), "* -text\n").unwrap();
    dir
}

fn test_runner() -> GitCommandRunner {
    GitCommandRunner::new("git".into(), Arc::new(CommandLogStore::new()))
}

fn test_handle(dir: &Path) -> GixRepoHandle {
    GixRepoHandle::discover(dir).unwrap()
}

fn make_merge_conflict() -> TempDir {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("f.txt"), "base\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    fs::write(p.join("f.txt"), "theirs\n").unwrap();
    git(p, &["commit", "-qam", "theirs"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("f.txt"), "ours\n").unwrap();
    git(p, &["commit", "-qam", "ours"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    dir
}

fn make_two_conflict_merge() -> TempDir {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("a.txt"), "a base\n").unwrap();
    fs::write(p.join("b.txt"), "b base\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    fs::write(p.join("a.txt"), "a theirs\n").unwrap();
    fs::write(p.join("b.txt"), "b theirs\n").unwrap();
    git(p, &["commit", "-qam", "theirs"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("a.txt"), "a ours\n").unwrap();
    fs::write(p.join("b.txt"), "b ours\n").unwrap();
    git(p, &["commit", "-qam", "ours"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    dir
}

fn make_all_add_conflict() -> TempDir {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("base.txt"), "base\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    fs::write(p.join("added.txt"), "theirs added\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "theirs add"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("added.txt"), "ours added\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "ours add"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    dir
}

fn make_modify_delete_conflict(ours_modifies: bool) -> TempDir {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("d.txt"), "base\n").unwrap();
    fs::write(p.join("keep.txt"), "keep\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    if ours_modifies {
        // side (theirs) deletes
        git(p, &["rm", "-q", "d.txt"]);
        git(p, &["commit", "-qm", "theirs delete"]);
    } else {
        fs::write(p.join("d.txt"), "theirs modified\n").unwrap();
        git(p, &["commit", "-qam", "theirs modify"]);
    }
    git(p, &["checkout", "-q", "main"]);
    if ours_modifies {
        fs::write(p.join("d.txt"), "ours modified\n").unwrap();
        git(p, &["commit", "-qam", "ours modify"]);
    } else {
        // ours deletes
        git(p, &["rm", "-q", "d.txt"]);
        git(p, &["commit", "-qm", "ours delete"]);
    }
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    dir
}

fn make_binary_conflict() -> TempDir {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("bin.dat"), [0u8, 1, 2, 3]).unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    fs::write(p.join("bin.dat"), [0u8, 1, 9, 9]).unwrap();
    git(p, &["commit", "-qam", "theirs"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("bin.dat"), [0u8, 8, 2, 3]).unwrap();
    git(p, &["commit", "-qam", "ours"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    dir
}

fn hash_blob(dir: &Path, content: &str) -> String {
    let out = git_stdin(dir, &["hash-object", "-w", "--stdin"], content.as_bytes());
    assert!(out.status.success());
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn set_unmerged_index(dir: &Path, path: &str, stages: &[(u8, &str, u32)]) {
    let mut input = String::new();
    for (stage, oid, mode) in stages {
        input.push_str(&format!("{mode:o} {oid} {stage}\t{path}\n"));
    }
    let out = git_stdin(dir, &["update-index", "--index-info"], input.as_bytes());
    assert!(
        out.status.success(),
        "update-index failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[tokio::test]
async fn merge_uu_conflict_reads_sources_and_saves_without_or_with_resolution() {
    let dir = make_merge_conflict();
    let p = dir.path();
    let runner = test_runner();
    let handle = test_handle(p);
    let workdir = p;
    let git_dir = handle.git_dir().to_path_buf();

    let file = get_conflict_file(&runner, &handle, workdir, &git_dir, "f.txt")
        .await
        .unwrap();
    assert_eq!(file.conflict_kind, ConflictKind::BothModified);
    assert!(file.can_text_merge);
    assert_eq!(file.content_kind, ConflictContentKind::Text);
    assert_eq!(file.ours.size, Some(5));
    assert_eq!(file.theirs.size, Some(7));
    assert_eq!(file.sources.operation_kind, Some(RepoOperationKind::Merge));
    assert!(
        file.sources.ours.title.contains("main"),
        "{:?}",
        file.sources
    );
    assert!(
        file.sources.theirs.title.contains("side"),
        "{:?}",
        file.sources
    );

    let doc = get_conflict_merge_document(&runner, &handle, workdir, &git_dir, "f.txt", true)
        .await
        .unwrap();
    assert_eq!(doc.mapping, DocumentMapping::Worktree);
    assert_eq!(doc.blocks.len(), 1);
    let block = &doc.blocks[0];
    assert_eq!(block.base_text.as_deref(), Some("base\n"));
    assert_eq!(block.ours_text, "ours\n");
    assert_eq!(block.theirs_text, "theirs\n");
    assert_eq!(block.ours_range, LineRange::new(0, 1));
    assert_eq!(block.theirs_range, LineRange::new(0, 1));
    assert!(block.result_range.is_some());
    assert!(!block.assumed_resolved);
    let range = block.result_range.unwrap();
    let resolved_text =
        replace_block_lines(&doc.result_text, range, "resolved manually\n").unwrap();
    assert_eq!(resolved_text, "resolved manually\n");

    let snapshot = file.snapshot.snapshot_id.clone();
    let saved = save_conflict_result(
        &runner,
        &handle,
        workdir,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: snapshot.clone(),
            content: resolved_text.clone(),
            mark_resolved: false,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.saved);
    assert!(!saved.resolved);
    assert!(saved.stage_error.is_none());
    assert_eq!(fs::read_to_string(p.join("f.txt")).unwrap(), resolved_text);
    // Save without mark resolved must keep the unmerged index stages.
    let ls = git(p, &["ls-files", "-u"]);
    assert_eq!(ls.lines().count(), 3, "{ls}");
    assert!(get_status(&runner, p).await.unwrap().conflicted.len() == 1);

    // Old snapshot must be rejected after the worktree content changed.
    let stale = save_conflict_result(
        &runner,
        &handle,
        workdir,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: snapshot,
            content: "stale overwrite\n".into(),
            mark_resolved: false,
            confirm_unresolved: false,
        },
    )
    .await;
    assert!(
        matches!(stale, Err(GitError::StaleSnapshot { .. })),
        "{stale:?}"
    );
    assert_eq!(fs::read_to_string(p.join("f.txt")).unwrap(), resolved_text);

    // Save & Mark Resolved using the refreshed snapshot stages the result.
    let final_content = "final resolution\n";
    let saved = save_conflict_result(
        &runner,
        &handle,
        workdir,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: saved.snapshot.snapshot_id.clone(),
            content: final_content.into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.saved && saved.resolved, "{saved:?}");
    assert!(saved.stage_error.is_none());
    assert_eq!(git(p, &["ls-files", "-u"]), "");
    assert_eq!(fs::read_to_string(p.join("f.txt")).unwrap(), final_content);
    assert_eq!(git(p, &["show", ":f.txt"]), final_content);
    let status = get_status(&runner, p).await.unwrap();
    assert!(status.conflicted.is_empty());
    assert_eq!(status.staged.len(), 1);
    let cached_diff = git(p, &["diff", "--cached", "--name-only"]);
    assert_eq!(cached_diff.trim(), "f.txt");

    // Continue the merge operation.
    let after = tine_git::rebase::apply_operation_action(
        &runner,
        workdir,
        &git_dir,
        Some(&handle),
        tine_git::rebase::OperationAction::Continue,
    )
    .await
    .unwrap();
    assert!(after.is_none());
    assert_eq!(git(p, &["status", "--porcelain"]), "");
    assert_eq!(fs::read_to_string(p.join("f.txt")).unwrap(), final_content);
}

#[tokio::test]
async fn aa_conflict_uses_empty_base_and_supports_base_less_doc() {
    let dir = make_all_add_conflict();
    let p = dir.path();
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "added.txt")
        .await
        .unwrap();
    assert_eq!(file.conflict_kind, ConflictKind::BothAdded);
    assert!(file.can_text_merge);
    assert!(!file.base.present);
    assert!(file.ours.present && file.theirs.present);
    let doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, "added.txt", true)
        .await
        .unwrap();
    assert!(doc.base.is_none());
    assert_eq!(doc.blocks.len(), 1);
    assert!(doc.blocks[0].base_text.is_none());
    assert!(doc.blocks[0].base_range.is_none());
    assert_eq!(doc.blocks[0].ours_text, "ours added\n");
    assert_eq!(doc.blocks[0].theirs_text, "theirs added\n");
    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "added.txt".into(),
            snapshot_id: file.snapshot.snapshot_id.clone(),
            content: "ours added\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    assert_eq!(git(p, &["ls-files", "-u"]), "");
    assert_eq!(git(p, &["show", ":added.txt"]), "ours added\n");
}

#[tokio::test]
async fn modify_delete_conflicts_resolve_only_existing_sides_or_delete() {
    // UD: modified by us, deleted by them.
    let dir = make_modify_delete_conflict(true);
    let p = dir.path();
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "d.txt")
        .await
        .unwrap();
    assert_eq!(file.conflict_kind, ConflictKind::DeletedByThem);
    assert!(file.ours.present);
    assert!(!file.theirs.present);
    assert!(!file.can_text_merge);
    let err = resolve_conflict_with_side(
        &runner,
        &handle,
        p,
        &git_dir,
        "d.txt",
        &file.snapshot.snapshot_id,
        ConflictSide::Theirs,
    )
    .await;
    assert!(matches!(err, Err(GitError::InvalidInput { .. })), "{err:?}");
    let resolved = resolve_conflict_with_side(
        &runner,
        &handle,
        p,
        &git_dir,
        "d.txt",
        &file.snapshot.snapshot_id,
        ConflictSide::Ours,
    )
    .await
    .unwrap();
    assert!(resolved.resolved);
    assert_eq!(
        fs::read_to_string(p.join("d.txt")).unwrap(),
        "ours modified\n"
    );
    assert_eq!(git(p, &["ls-files", "-u"]), "");

    // DU: deleted by us, modified by them. Test delete resolution and side resolution.
    for delete in [false, true] {
        let dir = make_modify_delete_conflict(false);
        let p = dir.path();
        let runner = test_runner();
        let handle = test_handle(p);
        let git_dir = handle.git_dir().to_path_buf();
        let file = get_conflict_file(&runner, &handle, p, &git_dir, "d.txt")
            .await
            .unwrap();
        assert_eq!(file.conflict_kind, ConflictKind::DeletedByUs);
        assert!(!file.ours.present);
        assert!(file.theirs.present);
        let missing = resolve_conflict_with_side(
            &runner,
            &handle,
            p,
            &git_dir,
            "d.txt",
            &file.snapshot.snapshot_id,
            ConflictSide::Ours,
        )
        .await;
        assert!(matches!(missing, Err(GitError::InvalidInput { .. })));
        if delete {
            let res = resolve_conflict_as_deleted(
                &runner,
                &handle,
                p,
                &git_dir,
                "d.txt",
                &file.snapshot.snapshot_id,
            )
            .await
            .unwrap();
            assert!(res.resolved);
            assert!(!p.join("d.txt").exists());
            assert_eq!(git(p, &["ls-files", "-u"]), "");
        } else {
            let res = resolve_conflict_with_side(
                &runner,
                &handle,
                p,
                &git_dir,
                "d.txt",
                &file.snapshot.snapshot_id,
                ConflictSide::Theirs,
            )
            .await
            .unwrap();
            assert!(res.resolved);
            assert_eq!(
                fs::read_to_string(p.join("d.txt")).unwrap(),
                "theirs modified\n"
            );
            assert_eq!(git(p, &["ls-files", "-u"]), "");
        }
    }
}

#[tokio::test]
async fn binary_conflicts_do_not_allow_text_save_and_use_git_side_checkout() {
    let dir = make_binary_conflict();
    let p = dir.path();
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "bin.dat")
        .await
        .unwrap();
    assert_eq!(file.content_kind, ConflictContentKind::Binary);
    assert!(file.is_binary);
    assert!(!file.can_text_merge);
    let doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, "bin.dat", true).await;
    assert!(doc.is_err());
    let original = fs::read(p.join("bin.dat")).unwrap();
    let save = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "bin.dat".into(),
            snapshot_id: file.snapshot.snapshot_id.clone(),
            content: "text overwrite".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await;
    assert!(save.is_err(), "{save:?}");
    assert_eq!(fs::read(p.join("bin.dat")).unwrap(), original);
    let resolved = resolve_conflict_with_side(
        &runner,
        &handle,
        p,
        &git_dir,
        "bin.dat",
        &file.snapshot.snapshot_id,
        ConflictSide::Ours,
    )
    .await
    .unwrap();
    assert!(resolved.resolved);
    assert_eq!(fs::read(p.join("bin.dat")).unwrap(), [0u8, 8, 2, 3]);
    assert_eq!(git(p, &["ls-files", "-u"]), "");
}

#[tokio::test]
async fn resolving_one_of_two_conflicts_leaves_the_other_untouched() {
    let dir = make_two_conflict_merge();
    let p = dir.path();
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file_a = get_conflict_file(&runner, &handle, p, &git_dir, "a.txt")
        .await
        .unwrap();
    let original_b = fs::read(p.join("b.txt")).unwrap();
    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "a.txt".into(),
            snapshot_id: file_a.snapshot.snapshot_id.clone(),
            content: "a resolved\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    let status = get_status(&runner, p).await.unwrap();
    assert_eq!(status.conflicted.len(), 1);
    assert_eq!(status.conflicted[0].path, "b.txt");
    assert_eq!(fs::read(p.join("b.txt")).unwrap(), original_b);
    let ls = git(p, &["ls-files", "-u"]);
    assert!(ls.contains("b.txt"));
    assert!(!ls.contains("a.txt"));
    assert_eq!(git(p, &["show", ":a.txt"]), "a resolved\n");
}

#[tokio::test]
async fn stale_snapshot_rejected_after_external_edit_resolution_or_abort() {
    // External worktree edit.
    let dir = make_merge_conflict();
    let p = dir.path();
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "f.txt")
        .await
        .unwrap();
    fs::write(p.join("f.txt"), "external edit\n").unwrap();
    let err = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: file.snapshot.snapshot_id.clone(),
            content: "editor text\n".into(),
            mark_resolved: false,
            confirm_unresolved: false,
        },
    )
    .await;
    assert!(matches!(err, Err(GitError::StaleSnapshot { .. })));
    assert_eq!(
        fs::read_to_string(p.join("f.txt")).unwrap(),
        "external edit\n"
    );
    let err = resolve_conflict_current(
        &runner,
        &handle,
        p,
        &git_dir,
        "f.txt",
        &file.snapshot.snapshot_id,
        false,
    )
    .await;
    assert!(matches!(err, Err(GitError::StaleSnapshot { .. })));
    // Reload and mark externally resolved file resolved.
    let reloaded = get_conflict_file(&runner, &handle, p, &git_dir, "f.txt")
        .await
        .unwrap();
    let resolved = resolve_conflict_current(
        &runner,
        &handle,
        p,
        &git_dir,
        "f.txt",
        &reloaded.snapshot.snapshot_id,
        false,
    )
    .await
    .unwrap();
    assert!(resolved.resolved);
    assert_eq!(git(p, &["show", ":f.txt"]), "external edit\n");

    // External stage resolution.
    let dir = make_merge_conflict();
    let p = dir.path();
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "f.txt")
        .await
        .unwrap();
    fs::write(p.join("f.txt"), "resolved elsewhere\n").unwrap();
    git(p, &["add", "f.txt"]);
    let err = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: "should not overwrite\n".into(),
            mark_resolved: false,
            confirm_unresolved: false,
        },
    )
    .await;
    assert!(matches!(err, Err(GitError::StaleSnapshot { .. })));
    assert_eq!(
        fs::read_to_string(p.join("f.txt")).unwrap(),
        "resolved elsewhere\n"
    );

    // External abort of merge.
    let dir = make_merge_conflict();
    let p = dir.path();
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "f.txt")
        .await
        .unwrap();
    git(p, &["merge", "--abort"]);
    let err = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: "aborted\n".into(),
            mark_resolved: false,
            confirm_unresolved: false,
        },
    )
    .await;
    assert!(matches!(err, Err(GitError::StaleSnapshot { .. })));
    assert_eq!(fs::read_to_string(p.join("f.txt")).unwrap(), "ours\n");
}

#[tokio::test]
async fn special_paths_with_unicode_spaces_brackets_and_leading_dash() {
    let dir = init_repo();
    let p = dir.path();
    let names = ["目录 空格 [1].txt", "-leading 中文.txt"];
    for name in names {
        let path = p.join(name);
        fs::write(&path, "base\n").unwrap();
    }
    git(p, &["add", "--", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    for name in names {
        fs::write(p.join(name), "theirs\n").unwrap();
    }
    git(p, &["add", "--", "目录 空格 [1].txt", "-leading 中文.txt"]);
    git(p, &["commit", "-qm", "theirs"]);
    git(p, &["checkout", "-q", "main"]);
    for name in names {
        fs::write(p.join(name), "ours\n").unwrap();
    }
    git(p, &["add", "--", "目录 空格 [1].txt", "-leading 中文.txt"]);
    git(p, &["commit", "-qm", "ours"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());

    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    for name in names {
        let file = get_conflict_file(&runner, &handle, p, &git_dir, name)
            .await
            .unwrap();
        assert_eq!(file.path, name);
        assert!(file.can_text_merge);
        let doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, name, true)
            .await
            .unwrap();
        assert_eq!(doc.blocks.len(), 1);
        let saved = save_conflict_result(
            &runner,
            &handle,
            p,
            &git_dir,
            &SaveConflictRequest {
                path: name.into(),
                snapshot_id: file.snapshot.snapshot_id,
                content: format!("resolved {name}\n"),
                mark_resolved: true,
                confirm_unresolved: false,
            },
        )
        .await
        .unwrap();
        assert!(saved.resolved, "{name}");
        assert_eq!(
            fs::read_to_string(p.join(name)).unwrap(),
            format!("resolved {name}\n")
        );
    }
    assert_eq!(git(p, &["ls-files", "-u"]), "");
}

#[tokio::test]
async fn interactive_rebase_conflict_labels_ours_and_theirs_correctly_and_continues() {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("c.txt"), "base\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    fs::write(p.join("c.txt"), "A\n").unwrap();
    git(p, &["commit", "-qam", "edit A"]);
    fs::write(p.join("c.txt"), "B\n").unwrap();
    git(p, &["commit", "-qam", "edit B"]);

    let base = git(p, &["rev-parse", "HEAD~2"]).trim().to_string();
    let runner = test_runner();
    let handle = test_handle(p);
    let config = RebaseSessionConfig::new(
        runner.clone(),
        handle.clone(),
        p.to_path_buf(),
        EditorHelperCommand::new(env!("CARGO_BIN_EXE_tine-editor-helper")),
    );
    let (session, started) = RebaseSession::start(config, &base).await.unwrap();
    let entries = started.plan.entries;
    assert_eq!(entries.len(), 2);
    // Replay B first and drop A, forcing B to apply onto base -> conflict.
    let submission = RebasePlanSubmission {
        entries: vec![
            RebasePlanItem {
                oid: entries[1].oid.clone(),
                action: RebaseTodoAction::Pick,
            },
            RebasePlanItem {
                oid: entries[0].oid.clone(),
                action: RebaseTodoAction::Drop,
            },
        ],
    };
    session.submit_plan(submission).await.unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        assert!(
            Instant::now() < deadline,
            "rebase did not pause on conflict"
        );
        if let Some(op) = session.snapshot().operation
            && op.pause_reason == Some(OperationPauseReason::Conflict)
        {
            assert_eq!(op.kind, RepoOperationKind::Rebase);
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "c.txt")
        .await
        .unwrap();
    assert_eq!(file.sources.operation_kind, Some(RepoOperationKind::Rebase));
    let doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, "c.txt", true)
        .await
        .unwrap();
    assert_eq!(doc.blocks.len(), 1);
    // Rebase stage 2 (ours) = onto target ("base"), stage 3 (theirs) = replayed commit B.
    assert_eq!(doc.blocks[0].ours_text, "base\n");
    assert_eq!(doc.blocks[0].theirs_text, "B\n");
    assert_eq!(doc.blocks[0].base_text.as_deref(), Some("A\n"));
    let our_label = &file.sources.ours;
    let their_label = &file.sources.theirs;
    assert!(
        our_label.title.contains("Rebased branch") || our_label.title.contains("main"),
        "{our_label:?}"
    );
    assert!(
        their_label.title.contains("Replayed commit"),
        "{their_label:?}"
    );
    assert!(
        file.sources.note.contains("rebase"),
        "{}",
        file.sources.note
    );

    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "c.txt".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: "resolved B\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    assert!(get_status(&runner, p).await.unwrap().conflicted.is_empty());
    let response = session.continue_rebase().await.unwrap();
    // Continue may open the built-in commit message editor for the replayed commit.
    let message = match response.pending_message {
        Some(message) => Some(message),
        None => {
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                assert!(Instant::now() < deadline, "rebase did not complete");
                let snapshot = session.snapshot();
                if let Some(message) = snapshot.pending_message {
                    break Some(message);
                }
                if snapshot.outcome == Some(RebaseOutcome::Completed) {
                    break None;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
    };
    if let Some(message) = message {
        session
            .submit_message(SubmitRebaseMessage {
                request_id: message.id,
                content: "resolved B commit\n".into(),
            })
            .await
            .unwrap();
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        assert!(Instant::now() < deadline, "rebase did not finish");
        let snapshot = session.snapshot();
        if snapshot.outcome == Some(RebaseOutcome::Completed) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(fs::read_to_string(p.join("c.txt")).unwrap(), "resolved B\n");
    let log = git(p, &["log", "--format=%s", &format!("{base}..HEAD")]);
    assert!(log.contains("resolved B commit"), "{log}");
    assert!(!log.contains("edit A"), "{log}");
    assert_eq!(git(p, &["status", "--porcelain"]), "");
}

#[tokio::test]
async fn stash_pop_conflict_can_be_resolved_without_active_operation_banner() {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("f.txt"), "base\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    fs::write(p.join("f.txt"), "stashed\n").unwrap();
    let runner = test_runner();
    stash::apply(
        &runner,
        p,
        &StashAction::Save {
            message: "draft".into(),
            include_untracked: false,
            keep_index: false,
        },
    )
    .await
    .unwrap();
    fs::write(p.join("f.txt"), "committed\n").unwrap();
    git(p, &["commit", "-qam", "overlap"]);
    let entry = stash::list(&runner, p).await.unwrap().remove(0);
    let applied = stash::apply(
        &runner,
        p,
        &StashAction::Pop {
            index: entry.index,
            oid: entry.oid.clone(),
        },
    )
    .await;
    assert!(applied.is_err());
    let status = get_status(&runner, p).await.unwrap();
    assert_eq!(status.conflicted.len(), 1);

    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "f.txt")
        .await
        .unwrap();
    assert_eq!(file.sources.operation_kind, None);
    assert!(file.sources.note.contains("stage 2"));
    let doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, "f.txt", true)
        .await
        .unwrap();
    assert_eq!(doc.blocks.len(), 1);
    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: "stash resolved\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    assert_eq!(git(p, &["status", "--porcelain"]), "M  f.txt\n");
    assert_eq!(
        fs::read_to_string(p.join("f.txt")).unwrap(),
        "stash resolved\n"
    );
}

#[tokio::test]
async fn core_autocrlf_true_preserves_worktree_crlf_and_stages_clean_lf() {
    let dir = init_repo();
    let p = dir.path();
    fs::remove_file(p.join(".git/info/attributes")).unwrap();
    git(p, &["config", "core.autocrlf", "true"]);
    fs::write(p.join("f.txt"), "base\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    fs::write(p.join("f.txt"), "theirs\n").unwrap();
    git(p, &["commit", "-qam", "theirs"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("f.txt"), "ours\n").unwrap();
    git(p, &["commit", "-qam", "ours"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    assert!(fs::read(p.join("f.txt")).unwrap().contains(&b'\r'));

    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, "f.txt", true)
        .await
        .unwrap();
    assert_eq!(doc.blocks.len(), 1);
    assert_eq!(doc.blocks[0].ours_text, "ours\n");
    assert_eq!(doc.blocks[0].theirs_text, "theirs\n");
    assert!(!doc.result_text.contains('\r'));
    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: doc.file.snapshot.snapshot_id.clone(),
            content: "resolved line\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    assert_eq!(fs::read(p.join("f.txt")).unwrap(), b"resolved line\r\n");
    // Index blob is cleaned back to LF.
    let blob = git_stdin(p, &["cat-file", "blob", ":f.txt"], b"");
    assert_eq!(blob.stdout, b"resolved line\n");
    assert_eq!(git(p, &["ls-files", "-u"]), "");
}

#[tokio::test]
async fn gitattributes_eol_crlf_is_respected_on_save() {
    let dir = init_repo();
    let p = dir.path();
    fs::remove_file(p.join(".git/info/attributes")).unwrap();
    fs::write(p.join(".gitattributes"), "*.txt text eol=crlf\n").unwrap();
    fs::write(p.join("f.txt"), "base\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    fs::write(p.join("f.txt"), "theirs\n").unwrap();
    git(p, &["commit", "-qam", "theirs"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("f.txt"), "ours\n").unwrap();
    git(p, &["commit", "-qam", "ours"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, "f.txt", true)
        .await
        .unwrap();
    assert_eq!(doc.blocks.len(), 1);
    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: doc.file.snapshot.snapshot_id,
            content: "resolved\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    assert_eq!(fs::read(p.join("f.txt")).unwrap(), b"resolved\r\n");
    let blob = git_stdin(p, &["cat-file", "blob", ":f.txt"], b"");
    assert_eq!(blob.stdout, b"resolved\n");
}

#[tokio::test]
async fn unsupported_submodule_fixture_is_never_written_as_text() {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("keep.txt"), "keep\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    let base = hash_blob(p, "base\n");
    let ours = hash_blob(p, "ours\n");
    // The superproject need not contain the referenced submodule commit.
    let theirs = "0123456789abcdef0123456789abcdef01234567".to_string();
    let marker = "sub";
    set_unmerged_index(
        p,
        marker,
        &[
            (1, &base, 0o160000),
            (2, &ours, 0o160000),
            (3, &theirs, 0o160000),
        ],
    );
    fs::write(p.join(marker), "untouched worktree\n").unwrap();
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, marker)
        .await
        .unwrap();
    assert!(file.theirs.present && file.theirs.size.is_none());
    assert!(
        resolve_conflict_current(
            &runner,
            &handle,
            p,
            &git_dir,
            marker,
            &file.snapshot.snapshot_id,
            true
        )
        .await
        .is_err()
    );
    assert_eq!(file.content_kind, ConflictContentKind::Special);
    assert!(!file.can_text_merge);
    assert!(file.unsupported_reason.is_some());
    let err = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: marker.into(),
            snapshot_id: file.snapshot.snapshot_id.clone(),
            content: "overwrite\n".into(),
            mark_resolved: false,
            confirm_unresolved: false,
        },
    )
    .await;
    assert!(err.is_err());
    assert_eq!(
        fs::read_to_string(p.join(marker)).unwrap(),
        "untouched worktree\n"
    );
    let side = resolve_conflict_with_side(
        &runner,
        &handle,
        p,
        &git_dir,
        marker,
        &file.snapshot.snapshot_id,
        ConflictSide::Ours,
    )
    .await;
    assert!(matches!(side, Err(GitError::InvalidInput { .. })));
}

type ConflictFixtureCase<'a> = (
    &'a str,
    ConflictKind,
    Vec<(u8, &'a str, u32)>,
    Option<&'a [u8]>,
);

#[tokio::test]
async fn all_seven_conflict_kinds_are_classified_from_real_index_fixtures() {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("seed.txt"), "seed\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "seed"]);
    let base = hash_blob(p, "base\n");
    let ours = hash_blob(p, "ours\n");
    let theirs = hash_blob(p, "theirs\n");
    let cases: Vec<ConflictFixtureCase<'_>> = vec![
        (
            "dd.txt",
            ConflictKind::BothDeleted,
            vec![(1, &base, 0o100644)],
            None,
        ),
        (
            "au.txt",
            ConflictKind::AddedByUs,
            vec![(2, &ours, 0o100644)],
            Some(b"ours\n"),
        ),
        (
            "ua.txt",
            ConflictKind::AddedByThem,
            vec![(3, &theirs, 0o100644)],
            Some(b"theirs\n"),
        ),
        (
            "ud.txt",
            ConflictKind::DeletedByThem,
            vec![(1, &base, 0o100644), (2, &ours, 0o100644)],
            Some(b"ours\n"),
        ),
        (
            "du.txt",
            ConflictKind::DeletedByUs,
            vec![(1, &base, 0o100644), (3, &theirs, 0o100644)],
            Some(b"theirs\n"),
        ),
        (
            "aa.txt",
            ConflictKind::BothAdded,
            vec![(2, &ours, 0o100644), (3, &theirs, 0o100644)],
            Some(b"<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> side\n"),
        ),
        (
            "uu.txt",
            ConflictKind::BothModified,
            vec![
                (1, &base, 0o100644),
                (2, &ours, 0o100644),
                (3, &theirs, 0o100644),
            ],
            Some(b"<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> side\n"),
        ),
    ];
    for (path, _kind, stages, worktree) in &cases {
        set_unmerged_index(p, path, stages);
        match worktree {
            Some(bytes) => fs::write(p.join(path), bytes).unwrap(),
            None => {
                let _ = fs::remove_file(p.join(path));
            }
        }
    }
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    for (path, kind, stages, _) in &cases {
        let file = get_conflict_file(&runner, &handle, p, &git_dir, path)
            .await
            .unwrap();
        assert_eq!(file.conflict_kind, *kind, "path {path}");
        let stage_set: Vec<u8> = stages.iter().map(|(s, _, _)| *s).collect();
        assert_eq!(file.base.present, stage_set.contains(&1), "{path}");
        assert_eq!(file.ours.present, stage_set.contains(&2), "{path}");
        assert_eq!(file.theirs.present, stage_set.contains(&3), "{path}");
        if *kind == ConflictKind::BothDeleted {
            assert!(!file.worktree.exists);
            let resolved = resolve_conflict_as_deleted(
                &runner,
                &handle,
                p,
                &git_dir,
                path,
                &file.snapshot.snapshot_id,
            )
            .await
            .unwrap();
            assert!(resolved.resolved);
        }
    }
    // After resolving DD its index entry is gone and no longer unmerged.
    let status = get_status(&runner, p).await.unwrap();
    assert!(!status.conflicted.iter().any(|c| c.path == "dd.txt"));
}

#[tokio::test]
async fn staging_failure_after_save_preserves_written_result_and_reports_state() {
    let dir = make_merge_conflict();
    let p = dir.path();
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "f.txt")
        .await
        .unwrap();
    fs::write(p.join(".git/index.lock"), "locked").unwrap();
    let result = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: "written despite lock\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(result.saved);
    assert!(!result.resolved);
    assert!(result.stage_error.is_some(), "{result:?}");
    assert_eq!(
        fs::read_to_string(p.join("f.txt")).unwrap(),
        "written despite lock\n"
    );
    assert_eq!(git(p, &["ls-files", "-u"]).lines().count(), 3);
    fs::remove_file(p.join(".git/index.lock")).unwrap();
    let retry = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: result.snapshot.snapshot_id,
            content: "written despite lock\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(retry.resolved);
    assert_eq!(git(p, &["ls-files", "-u"]), "");
}

#[tokio::test]
async fn unresolved_markers_require_explicit_confirmation_and_allow_legit_marker_code() {
    let dir = make_merge_conflict();
    let p = dir.path();
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "f.txt")
        .await
        .unwrap();
    let original_doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, "f.txt", true)
        .await
        .unwrap();
    // Save without resolving is allowed while markers remain.
    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: original_doc.result_text.clone(),
            mark_resolved: false,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.saved && !saved.resolved);
    // Mark resolved without confirm is rejected while marker blocks remain.
    let err = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: saved.snapshot.snapshot_id.clone(),
            content: original_doc.result_text.clone(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await;
    match err {
        Err(GitError::UnresolvedConflicts { message }) => assert!(message.contains("1")),
        other => panic!("unexpected: {other:?}"),
    }
    assert_eq!(git(p, &["ls-files", "-u"]).lines().count(), 3);
    // Explicit confirmation works.
    let confirmed = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: saved.snapshot.snapshot_id.clone(),
            content: original_doc.result_text.clone(),
            mark_resolved: true,
            confirm_unresolved: true,
        },
    )
    .await
    .unwrap();
    assert!(confirmed.resolved);
}

#[tokio::test]
async fn legitimate_marker_text_without_full_block_can_be_marked_resolved() {
    let dir = make_merge_conflict();
    let p = dir.path();
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "f.txt")
        .await
        .unwrap();
    let legitimate = "const marker = \"<<<<<<< not a conflict\";\n";
    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: legitimate.into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    assert_eq!(fs::read_to_string(p.join("f.txt")).unwrap(), legitimate);
}

#[tokio::test]
async fn large_file_limit_degrades_to_whole_file_actions() {
    let dir = init_repo();
    let p = dir.path();
    let big_line = "x".repeat(1024);
    let mut big = String::new();
    for _ in 0..2200 {
        big.push_str(&big_line);
        big.push('\n');
    }
    fs::write(p.join("big.txt"), &big).unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    fs::write(p.join("big.txt"), format!("{big}theirs\n")).unwrap();
    git(p, &["commit", "-qam", "theirs"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("big.txt"), format!("{big}ours\n")).unwrap();
    git(p, &["commit", "-qam", "ours"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "big.txt")
        .await
        .unwrap();
    assert!(file.is_large);
    assert!(!file.can_text_merge);
    assert!(file.unsupported_reason.is_some());
    let guard = tine_git::conflict::ensure_no_unresolved_marker_blocks(&runner, p, "big.txt").await;
    assert!(matches!(guard, Err(GitError::UnresolvedConflicts { .. })));
    let keep = resolve_conflict_current(
        &runner,
        &handle,
        p,
        &git_dir,
        "big.txt",
        &file.snapshot.snapshot_id,
        false,
    )
    .await;
    assert!(matches!(keep, Err(GitError::UnresolvedConflicts { .. })));
    assert!(!git(p, &["ls-files", "-u"]).is_empty());
    let original = fs::metadata(p.join("big.txt")).unwrap().len();
    assert!(
        save_conflict_result(
            &runner,
            &handle,
            p,
            &git_dir,
            &SaveConflictRequest {
                path: "big.txt".into(),
                snapshot_id: file.snapshot.snapshot_id,
                content: "overwrite".into(),
                mark_resolved: true,
                confirm_unresolved: false,
            },
        )
        .await
        .is_err()
    );
    assert_eq!(fs::metadata(p.join("big.txt")).unwrap().len(), original);
}

#[tokio::test]
async fn conflicts_with_empty_files_and_no_trailing_newline_are_handled() {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("f.txt"), "").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    fs::write(p.join("f.txt"), "theirs").unwrap();
    git(p, &["commit", "-qam", "theirs"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("f.txt"), "ours").unwrap();
    git(p, &["commit", "-qam", "ours"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, "f.txt", true)
        .await
        .unwrap();
    assert_eq!(doc.blocks.len(), 1);
    assert_eq!(doc.blocks[0].base_text.as_deref(), Some(""));
    assert_eq!(doc.blocks[0].ours_text, "ours");
    assert_eq!(doc.blocks[0].theirs_text, "theirs");
    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: doc.file.snapshot.snapshot_id,
            content: "chosen no newline".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    assert_eq!(fs::read(p.join("f.txt")).unwrap(), b"chosen no newline");
}

#[tokio::test]
async fn git_diff_target_path_rejects_non_conflicts_and_traversal() {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("ok.txt"), "ok\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let err = get_conflict_file(&runner, &handle, p, &git_dir, "ok.txt").await;
    assert!(err.is_err());
    for bad in ["../outside", "/etc/passwd", ".git/config", ""] {
        let err = get_conflict_file(&runner, &handle, p, &git_dir, bad).await;
        assert!(err.is_err(), "{bad}");
    }
}

#[tokio::test]
async fn partial_save_is_preserved_on_reopen() {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("f.txt"), "a\nb\nc\nd\ne\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    fs::write(p.join("f.txt"), "X\nb\nc\nd\nY\n").unwrap();
    git(p, &["commit", "-qam", "theirs"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("f.txt"), "A\nb\nc\nd\nD\n").unwrap();
    git(p, &["commit", "-qam", "ours"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, "f.txt", true)
        .await
        .unwrap();
    assert_eq!(doc.blocks.len(), 2);
    let first = doc.blocks[0].result_range.unwrap();
    let manual = replace_block_lines(&doc.result_text, first, "manual first\n").unwrap();
    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: doc.file.snapshot.snapshot_id,
            content: manual.clone(),
            mark_resolved: false,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.saved && !saved.resolved);
    let reopened = get_conflict_merge_document(&runner, &handle, p, &git_dir, "f.txt", true)
        .await
        .unwrap();
    assert_eq!(reopened.result_text, manual);
    assert_eq!(reopened.mapping, DocumentMapping::Worktree);
    assert_eq!(reopened.blocks.len(), 2);
    assert!(reopened.blocks[0].assumed_resolved);
    assert!(!reopened.blocks[1].assumed_resolved);
    assert!(reopened.blocks[1].result_range.is_some());
    assert_eq!(count_conflict_marker_blocks(&reopened.result_text, 7), 1);
    // Reset to generated merge keeps all blocks mapped.
    let regenerated = get_conflict_merge_document(&runner, &handle, p, &git_dir, "f.txt", false)
        .await
        .unwrap();
    assert_eq!(regenerated.mapping, DocumentMapping::Generated);
    assert_eq!(regenerated.blocks.len(), 2);
    assert!(regenerated.blocks.iter().all(|b| b.result_range.is_some()));
}

#[tokio::test]
async fn merge_document_reset_flag_ignores_existing_manual_worktree() {
    let dir = make_merge_conflict();
    let p = dir.path();
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    fs::write(p.join("f.txt"), "manually resolved\n").unwrap();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "f.txt")
        .await
        .unwrap();
    assert_eq!(file.content_kind, ConflictContentKind::Text);
    let doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, "f.txt", false)
        .await
        .unwrap();
    assert_eq!(doc.mapping, DocumentMapping::Generated);
    assert!(doc.result_text.contains("<<<<<<< Ours"));
    assert_eq!(doc.worktree_text, "manually resolved\n");
    assert_eq!(doc.file.snapshot.snapshot_id, file.snapshot.snapshot_id);
}

#[tokio::test]
async fn binary_sniffing_and_byte_preservation_for_merge_document() {
    // Pure helper sanity for BOM + LF/CRLF distinction through merge doc.
    let file = {
        let dir = make_merge_conflict();
        let p = dir.path();
        let runner = test_runner();
        let handle = test_handle(p);
        let git_dir = handle.git_dir().to_path_buf();
        get_conflict_file(&runner, &handle, p, &git_dir, "f.txt")
            .await
            .unwrap()
    };
    // build_merge_document with BOM stages keeps BOM metadata and normalized LF text.
    let doc = build_merge_document(
        file,
        MergeRawInputs {
            base_raw: Some("one\r\n"),
            ours_raw: "one\r\nours\r\n",
            theirs_raw: "one\r\ntheirs\r\n",
            worktree_raw: None,
            use_worktree: true,
            base_bom: true,
            ours_bom: true,
            theirs_bom: true,
            worktree_bom: true,
            conflict_style: ConflictStyleConfig::Merge,
        },
    )
    .unwrap();
    assert!(doc.bom);
    assert_eq!(doc.base.as_ref().unwrap().text, "one\n");
    assert!(doc.result_text.contains("ours\n"));
    assert!(!doc.result_text.contains('\r'));
}

#[tokio::test]
async fn diff3_conflict_style_maps_real_git_markers_with_base_sections() {
    let dir = init_repo();
    let p = dir.path();
    git(p, &["config", "merge.conflictStyle", "diff3"]);
    fs::write(p.join("f.txt"), "a\nm1\nm2\ne\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    fs::write(p.join("f.txt"), "X\nm1\nm2\nY\n").unwrap();
    git(p, &["commit", "-qam", "theirs"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("f.txt"), "A\nm1\nm2\nD\n").unwrap();
    git(p, &["commit", "-qam", "ours"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    let worktree = fs::read_to_string(p.join("f.txt")).unwrap();
    assert!(worktree.contains("|||||||"), "{worktree}");

    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, "f.txt", true)
        .await
        .unwrap();
    assert_eq!(doc.mapping, DocumentMapping::Worktree);
    assert_eq!(doc.blocks.len(), 2);
    assert!(doc.blocks.iter().all(|block| block.result_range.is_some()));
    let first_range = doc.blocks[0].result_range.unwrap();
    let saved_text =
        replace_block_lines(&doc.result_text, first_range, "resolved first\n").unwrap();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "f.txt")
        .await
        .unwrap();
    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: saved_text.clone(),
            mark_resolved: false,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.saved);
    let reopened = get_conflict_merge_document(&runner, &handle, p, &git_dir, "f.txt", true)
        .await
        .unwrap();
    assert_eq!(reopened.result_text, saved_text);
    assert!(reopened.blocks[0].assumed_resolved);
    assert!(!reopened.blocks[1].assumed_resolved);
    assert!(reopened.blocks[1].result_range.is_some());
}

#[tokio::test]
async fn invalid_utf8_conflict_is_classified_and_never_written_as_text() {
    let dir = init_repo();
    let p = dir.path();
    let base = [0xffu8, 0xfe, b'\n', b'x', b'\n'];
    let ours = [0xffu8, 0xfe, b'\n', b'O', b'\n'];
    let theirs = [0xffu8, 0xfe, b'\n', b'T', b'\n'];
    fs::write(p.join("raw.txt"), base).unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    fs::write(p.join("raw.txt"), theirs).unwrap();
    git(p, &["commit", "-qam", "theirs"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("raw.txt"), ours).unwrap();
    git(p, &["commit", "-qam", "ours"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "raw.txt")
        .await
        .unwrap();
    assert_eq!(file.content_kind, ConflictContentKind::NonUtf8);
    assert!(!file.can_text_merge);
    let before = fs::read(p.join("raw.txt")).unwrap();
    let err = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "raw.txt".into(),
            snapshot_id: file.snapshot.snapshot_id.clone(),
            content: "lossy overwrite\n".into(),
            mark_resolved: false,
            confirm_unresolved: false,
        },
    )
    .await;
    assert!(err.is_err());
    assert_eq!(fs::read(p.join("raw.txt")).unwrap(), before);
    // Binary/raw side adoption works through Git checkout without decoding.
    let resolved = resolve_conflict_with_side(
        &runner,
        &handle,
        p,
        &git_dir,
        "raw.txt",
        &file.snapshot.snapshot_id,
        ConflictSide::Ours,
    )
    .await
    .unwrap();
    assert!(resolved.resolved);
    assert_eq!(fs::read(p.join("raw.txt")).unwrap(), ours);
}

#[cfg(unix)]
#[tokio::test]
async fn symlink_conflict_is_special_and_never_overwritten_as_text() {
    use std::os::unix::fs::symlink;
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("seed.txt"), "seed\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "seed"]);
    let base = hash_blob(p, "target-base\n");
    let ours = hash_blob(p, "target-ours\n");
    let theirs = hash_blob(p, "target-theirs\n");
    set_unmerged_index(
        p,
        "link",
        &[
            (1, &base, 0o120000),
            (2, &ours, 0o120000),
            (3, &theirs, 0o120000),
        ],
    );
    symlink("target-ours", p.join("link")).unwrap();
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "link")
        .await
        .unwrap();
    assert_eq!(file.content_kind, ConflictContentKind::Special);
    assert!(!file.can_text_merge);
    assert!(file.worktree.is_symlink);
    let err = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "link".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: "plain file overwrite\n".into(),
            mark_resolved: false,
            confirm_unresolved: false,
        },
    )
    .await;
    assert!(err.is_err());
    assert!(
        fs::symlink_metadata(p.join("link"))
            .unwrap()
            .file_type()
            .is_symlink()
    );
    assert_eq!(
        fs::read_link(p.join("link")).unwrap(),
        Path::new("target-ours")
    );
}

#[tokio::test]
async fn rebase_abort_invalidates_old_snapshot_before_save() {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("c.txt"), "base\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    fs::write(p.join("c.txt"), "A\n").unwrap();
    git(p, &["commit", "-qam", "edit A"]);
    fs::write(p.join("c.txt"), "B\n").unwrap();
    git(p, &["commit", "-qam", "edit B"]);
    let base = git(p, &["rev-parse", "HEAD~2"]).trim().to_string();
    let runner = test_runner();
    let handle = test_handle(p);
    let config = RebaseSessionConfig::new(
        runner.clone(),
        handle.clone(),
        p.to_path_buf(),
        EditorHelperCommand::new(env!("CARGO_BIN_EXE_tine-editor-helper")),
    );
    let (session, started) = RebaseSession::start(config, &base).await.unwrap();
    let entries = started.plan.entries;
    session
        .submit_plan(RebasePlanSubmission {
            entries: vec![
                RebasePlanItem {
                    oid: entries[1].oid.clone(),
                    action: RebaseTodoAction::Pick,
                },
                RebasePlanItem {
                    oid: entries[0].oid.clone(),
                    action: RebaseTodoAction::Drop,
                },
            ],
        })
        .await
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        assert!(Instant::now() < deadline);
        if session.snapshot().operation.and_then(|op| op.pause_reason)
            == Some(OperationPauseReason::Conflict)
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "c.txt")
        .await
        .unwrap();
    session.abort_rebase().await.unwrap();
    let err = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "c.txt".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: "overwrite after abort\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await;
    assert!(
        matches!(err, Err(GitError::StaleSnapshot { .. })),
        "{err:?}"
    );
    assert_eq!(fs::read_to_string(p.join("c.txt")).unwrap(), "B\n");
    assert_eq!(git(p, &["status", "--porcelain"]), "");
}

#[tokio::test]
async fn lfs_and_custom_filter_attributes_degrade_to_whole_file_actions() {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("seed.txt"), "seed\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "seed"]);
    fs::write(
        p.join(".git/info/attributes"),
        "asset.lfs filter=lfs diff=lfs merge=lfs -text\nencoded.txt working-tree-encoding=UTF-16\n",
    )
    .unwrap();
    let base = hash_blob(p, "base\n");
    let ours = hash_blob(p, "ours\n");
    let theirs = hash_blob(p, "theirs\n");
    for path in ["asset.lfs", "encoded.txt"] {
        set_unmerged_index(
            p,
            path,
            &[
                (1, &base, 0o100644),
                (2, &ours, 0o100644),
                (3, &theirs, 0o100644),
            ],
        );
        fs::write(p.join(path), "untouched\n").unwrap();
        let runner = test_runner();
        let handle = test_handle(p);
        let git_dir = handle.git_dir().to_path_buf();
        let file = get_conflict_file(&runner, &handle, p, &git_dir, path)
            .await
            .unwrap();
        assert_eq!(
            file.content_kind,
            ConflictContentKind::Unsupported,
            "{path}"
        );
        assert!(!file.can_text_merge);
        assert!(file.unsupported_reason.is_some());
        let err = save_conflict_result(
            &runner,
            &handle,
            p,
            &git_dir,
            &SaveConflictRequest {
                path: path.into(),
                snapshot_id: file.snapshot.snapshot_id,
                content: "overwrite\n".into(),
                mark_resolved: false,
                confirm_unresolved: false,
            },
        )
        .await;
        assert!(err.is_err());
        assert_eq!(fs::read_to_string(p.join(path)).unwrap(), "untouched\n");
    }
}

#[tokio::test]
async fn generic_marker_guard_blocks_unresolved_but_allows_resolved_content() {
    let dir = make_merge_conflict();
    let p = dir.path();
    let runner = test_runner();
    let guard = tine_git::conflict::ensure_no_unresolved_marker_blocks;
    let err = guard(&runner, p, "f.txt").await;
    assert!(
        matches!(err, Err(GitError::UnresolvedConflicts { .. })),
        "{err:?}"
    );
    // A lone marker-like string is not a well-formed conflict block.
    fs::write(
        p.join("f.txt"),
        "const marker = \"<<<<<<< not conflict\";\n",
    )
    .unwrap();
    guard(&runner, p, "f.txt").await.unwrap();
    // Non-conflicted paths are ignored by the guard.
    fs::write(p.join("other.txt"), "ok\n").unwrap();
    guard(&runner, p, "other.txt").await.unwrap();
    // A full marker-like triple still requires confirmation in the conflict flow,
    // but the generic guard detects it conservatively.
    fs::write(
        p.join("f.txt"),
        "<<<<<<< fake\nours\n=======\ntheirs\n>>>>>>> fake\n",
    )
    .unwrap();
    let err = guard(&runner, p, "f.txt").await;
    assert!(matches!(err, Err(GitError::UnresolvedConflicts { .. })));
}

#[tokio::test]
async fn cherry_pick_conflict_labels_current_branch_and_picked_commit() {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("f.txt"), "base\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "topic"]);
    fs::write(p.join("f.txt"), "topic change\n").unwrap();
    git(p, &["commit", "-qam", "topic commit"]);
    let picked = git(p, &["rev-parse", "HEAD"]).trim().to_string();
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("f.txt"), "main change\n").unwrap();
    git(p, &["commit", "-qam", "main commit"]);
    let out = git_run(p, &["cherry-pick", &picked], &[]);
    assert!(!out.status.success());
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "f.txt")
        .await
        .unwrap();
    assert_eq!(
        file.sources.operation_kind,
        Some(RepoOperationKind::CherryPick)
    );
    assert!(file.sources.ours.title.contains("Current branch"));
    assert!(file.sources.theirs.title.contains("Cherry-picked commit"));
    let doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, "f.txt", true)
        .await
        .unwrap();
    assert_eq!(doc.blocks.len(), 1);
    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "f.txt".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: "cherry resolved\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    let after = tine_git::rebase::apply_operation_action(
        &runner,
        p,
        &git_dir,
        Some(&handle),
        tine_git::rebase::OperationAction::Continue,
    )
    .await
    .unwrap();
    assert!(after.is_none());
    assert_eq!(git(p, &["status", "--porcelain"]), "");
    assert_eq!(
        fs::read_to_string(p.join("f.txt")).unwrap(),
        "cherry resolved\n"
    );
}

#[tokio::test]
async fn utf8_bom_is_preserved_when_saving_normalized_text() {
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("bom.txt"), b"\xEF\xBB\xBFbase\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    fs::write(p.join("bom.txt"), b"\xEF\xBB\xBFtheirs\n").unwrap();
    git(p, &["commit", "-qam", "theirs"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("bom.txt"), b"\xEF\xBB\xBFours\n").unwrap();
    git(p, &["commit", "-qam", "ours"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let doc = get_conflict_merge_document(&runner, &handle, p, &git_dir, "bom.txt", true)
        .await
        .unwrap();
    assert!(doc.bom);
    assert!(!doc.result_text.starts_with('\u{feff}'));
    assert_eq!(doc.blocks[0].ours_text, "ours\n");
    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "bom.txt".into(),
            snapshot_id: doc.file.snapshot.snapshot_id,
            content: "resolved bom\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    assert_eq!(
        fs::read(p.join("bom.txt")).unwrap(),
        b"\xEF\xBB\xBFresolved bom\n"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn executable_mode_is_preserved_when_saving_manual_resolution() {
    use std::os::unix::fs::PermissionsExt;
    let dir = init_repo();
    let p = dir.path();
    fs::write(p.join("run.sh"), "#!/bin/sh\necho base\n").unwrap();
    fs::set_permissions(p.join("run.sh"), fs::Permissions::from_mode(0o755)).unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-qm", "base"]);
    git(p, &["checkout", "-qb", "side"]);
    fs::write(p.join("run.sh"), "#!/bin/sh\necho theirs\n").unwrap();
    git(p, &["commit", "-qam", "theirs"]);
    git(p, &["checkout", "-q", "main"]);
    fs::write(p.join("run.sh"), "#!/bin/sh\necho ours\n").unwrap();
    git(p, &["commit", "-qam", "ours"]);
    let out = git_run(p, &["merge", "side"], &[]);
    assert!(!out.status.success());
    let runner = test_runner();
    let handle = test_handle(p);
    let git_dir = handle.git_dir().to_path_buf();
    let file = get_conflict_file(&runner, &handle, p, &git_dir, "run.sh")
        .await
        .unwrap();
    assert!(file.ours.executable);
    assert_eq!(file.ours.mode, Some(0o100755));
    let saved = save_conflict_result(
        &runner,
        &handle,
        p,
        &git_dir,
        &SaveConflictRequest {
            path: "run.sh".into(),
            snapshot_id: file.snapshot.snapshot_id,
            content: "#!/bin/sh\necho resolved\n".into(),
            mark_resolved: true,
            confirm_unresolved: false,
        },
    )
    .await
    .unwrap();
    assert!(saved.resolved);
    let mode = fs::metadata(p.join("run.sh")).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode & 0o111, 0o111, "mode {mode:o}");
    let ls = git(p, &["ls-files", "-s", "--", "run.sh"]);
    assert!(ls.starts_with("100755 "), "{ls}");
}

#[tokio::test]
async fn bulk_staging_keeps_unmerged_stages_and_merge_state() {
    use tine_git::cli::write::{stage_all, unstage_all};
    let dir = make_merge_conflict();
    let p = dir.path();
    let runner = test_runner();
    let stages = git(p, &["ls-files", "-u"]);
    assert!(!stages.is_empty());
    stage_all(&runner, p).await.unwrap();
    unstage_all(&runner, p, true).await.unwrap();
    assert_eq!(git(p, &["ls-files", "-u"]), stages);
    fs::write(p.join("[f].txt"), "literal\n").unwrap();
    fs::write(p.join("separate.txt"), "separate\n").unwrap();
    stage_all(&runner, p).await.unwrap();
    assert_eq!(git(p, &["ls-files", "-u"]), stages);
    assert_eq!(git(p, &["show", ":separate.txt"]), "separate\n");
    assert_eq!(git(p, &["show", ":[f].txt"]), "literal\n");
    unstage_all(&runner, p, true).await.unwrap();
    assert!(git(p, &["ls-files", "--", "separate.txt"]).is_empty());
    assert_eq!(git(p, &["ls-files", "-u"]), stages);
    assert!(p.join(".git/MERGE_HEAD").is_file());
    fs::write(p.join("f.txt"), "solved\n").unwrap();
    git(p, &["add", "--", "f.txt"]);
    unstage_all(&runner, p, true).await.unwrap();
    assert!(p.join(".git/MERGE_HEAD").is_file());
}
