mod common;

use std::fs;
use std::path::Path;
use std::time::Duration;

use tempfile::TempDir;
use tine_git::cli::proxy::{ProxyConfig, ProxyConfigResolution};
use tine_git::cli::write::{discard_files, stage_files, unstage_files};
use tine_git::error::GitError;
use tine_git::read::GixRepoHandle;
use tine_git::submodule::{
    ExplicitProxyEntry, SubmoduleAddRequest, SubmoduleBatchStatus, SubmoduleUpdateMode,
    add_submodule, batch_update_submodules, deinit_submodule, get_submodule_detail, init_submodule,
    list_nested_submodules, list_submodules, preview_sync_urls, remove_submodule, sync_submodules,
    update_submodule,
};

use common::{
    MockGitHttpServer, commit_file, configure_test_identity, init_bare_repo, init_work_repo,
    make_runner, run_git, run_git_status,
};

fn no_override(_: &Path) -> ExplicitProxyEntry {
    ExplicitProxyEntry::NotConfigured
}

fn direct_parent() -> ProxyConfigResolution {
    ProxyConfigResolution::Valid(ProxyConfig::disabled())
}

fn snapshot_repo_files(repo: &Path) -> Vec<String> {
    vec![
        run_git(repo, &["rev-parse", "--verify", "HEAD"]),
        run_git(repo, &["status", "--porcelain"]),
        run_git(repo, &["ls-files", "--stage"]),
    ]
}

#[tokio::test]
async fn empty_repo_and_unborn_head_list_no_submodules() {
    let tmp = TempDir::new().unwrap();
    let (runner, _) = make_runner();

    let unborn = tmp.path().join("unborn");
    init_work_repo(&unborn, false);
    let handle = GixRepoHandle::discover(&unborn).unwrap();
    let list = list_submodules(&runner, &handle, &direct_parent(), &no_override)
        .await
        .unwrap();
    assert!(list.is_empty());

    let normal = tmp.path().join("normal");
    init_work_repo(&normal, true);
    let handle2 = GixRepoHandle::discover(&normal).unwrap();
    let list2 = list_submodules(&runner, &handle2, &direct_parent(), &no_override)
        .await
        .unwrap();
    assert!(list2.is_empty());
}

#[tokio::test]
async fn full_lifecycle_add_init_update_sync_deinit_remove_and_three_distinct_oids() {
    let tmp = TempDir::new().unwrap();
    let remotes = tmp.path().join("remotes");
    let sub_bare = init_bare_repo(&remotes, "sub-one.git");
    let sub_bare_alt = init_bare_repo(&remotes, "sub-one-alt.git");
    let seed = tmp.path().join("seed");
    let c1 = init_work_repo(&seed, true).unwrap();
    run_git(&seed, &["push", "-u", sub_bare.to_str().unwrap(), "main"]);
    let c2 = commit_file(&seed, "v2.txt", "second\n", "second commit");
    run_git(&seed, &["push", sub_bare.to_str().unwrap(), "main"]);
    run_git(&seed, &["push", sub_bare_alt.to_str().unwrap(), "main"]);
    let c3 = commit_file(&seed, "v3.txt", "third\n", "third commit");
    run_git(&seed, &["push", sub_bare.to_str().unwrap(), "main"]);

    let server = MockGitHttpServer::start(remotes.clone());
    let (runner, _) = make_runner();
    let parent = tmp.path().join("parent");
    init_work_repo(&parent, true);

    // Add submodule with custom name != path, special Chinese + spaces + brackets, and branch=main.
    let sub_path = "libs/模块 [one]";
    let add_out = add_submodule(
        &runner,
        "repo-p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: server.url_for("sub-one.git"),
            path: sub_path.into(),
            name: Some("custom-mod-one".into()),
            branch: Some("main".into()),
        },
        &direct_parent(),
        &no_override,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(add_out.ok, "add failed: {add_out:?}");

    // Verify native staging semantics: .gitmodules and gitlink are staged, NOT committed.
    let status_after_add = run_git(&parent, &["status", "--porcelain"]);
    assert!(status_after_add.contains("A  .gitmodules"));
    assert!(status_after_add.contains("A  "));
    run_git(&parent, &["commit", "-qm", "add submodule at c3"]);

    // Verify name != path & pin parent HEAD to c1, Index to c2, actual submodule HEAD to c3!
    run_git(&parent.join(sub_path), &["checkout", "--detach", &c1]);
    stage_files(&runner, &parent, &[sub_path.to_string()])
        .await
        .unwrap();
    run_git(&parent, &["commit", "-qm", "record c1 in HEAD"]);
    run_git(&parent.join(sub_path), &["checkout", "--detach", &c2]);
    stage_files(&runner, &parent, &[sub_path.to_string()])
        .await
        .unwrap();
    run_git(&parent.join(sub_path), &["checkout", "--detach", &c3]);

    let handle = GixRepoHandle::discover(&parent).unwrap();
    let entries = list_submodules(&runner, &handle, &direct_parent(), &no_override)
        .await
        .unwrap();
    assert_eq!(entries.len(), 1);
    let e = &entries[0];
    assert_eq!(e.name, "custom-mod-one");
    assert_eq!(e.path, sub_path);
    assert_eq!(e.head_oid.as_deref(), Some(c1.as_str()));
    assert_eq!(e.index_oid.as_deref(), Some(c2.as_str()));
    assert_eq!(e.actual_head_oid.as_deref(), Some(c3.as_str()));
    assert!(e.flags.commit_changed);
    assert!(!e.flags.clean);
    assert!(e.is_git_file);
    assert!(e.actions.open_in_tab.enabled);

    // Verify unstaging gitlink pointer restores Index to c1 without modifying submodule HEAD (c3).
    unstage_files(&runner, &parent, &[sub_path.to_string()], true)
        .await
        .unwrap();
    let d_unstaged = get_submodule_detail(
        &runner,
        &handle,
        &[],
        sub_path,
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    assert_eq!(d_unstaged.entry.index_oid.as_deref(), Some(c1.as_str()));
    assert_eq!(
        d_unstaged.entry.actual_head_oid.as_deref(),
        Some(c3.as_str())
    );

    // Re-stage c3? No, re-stage c2 via git update-index, then verify Discard refuses gitlink!
    run_git(&parent.join(sub_path), &["checkout", "--detach", &c2]);
    stage_files(&runner, &parent, &[sub_path.to_string()])
        .await
        .unwrap();
    let err = discard_files(&runner, &parent, &[sub_path.to_string()], &[])
        .await
        .unwrap_err();
    assert!(err.to_string().contains("submodule"), "got: {err}");

    // Update to recorded Index commit (c2) when actual HEAD is c3.
    run_git(&parent.join(sub_path), &["checkout", "--detach", &c3]);
    let det_before_upd = get_submodule_detail(
        &runner,
        &handle,
        &[],
        sub_path,
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    let upd_res = update_submodule(
        &runner,
        "repo-p",
        &parent,
        &parent.join(".git"),
        sub_path,
        SubmoduleUpdateMode::CheckoutRecorded,
        false,
        &det_before_upd.snapshot,
        &direct_parent(),
        &no_override,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert_eq!(upd_res.new_actual_head_oid.as_deref(), Some(c2.as_str()));
    assert_eq!(run_git(&parent.join(sub_path), &["rev-parse", "HEAD"]), c2);

    // Update to Remote (moves submodule to c3, leaves parent unstaged without auto-commit).
    let det_before_rem = get_submodule_detail(
        &runner,
        &handle,
        &[],
        sub_path,
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    let rem_res = update_submodule(
        &runner,
        "repo-p",
        &parent,
        &parent.join(".git"),
        sub_path,
        SubmoduleUpdateMode::Remote,
        false,
        &det_before_rem.snapshot,
        &direct_parent(),
        &no_override,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert_eq!(rem_res.new_actual_head_oid.as_deref(), Some(c3.as_str()));
    assert!(rem_res.parent_gitlink_changed);
    assert_eq!(run_git(&parent.join(sub_path), &["rev-parse", "HEAD"]), c3);

    // Sync URL after changing .gitmodules URL.
    let alt_url = server.url_for("sub-one-alt.git");
    run_git(
        &parent,
        &[
            "config",
            "--file",
            ".gitmodules",
            "submodule.custom-mod-one.url",
            &alt_url,
        ],
    );
    let preview = preview_sync_urls(&runner, &handle, Some(sub_path), false)
        .await
        .unwrap();
    assert_eq!(preview.len(), 1);
    assert!(preview[0].will_change);
    let sync_res = sync_submodules(
        &runner,
        &parent,
        &parent.join(".git"),
        Some(sub_path),
        false,
    )
    .await
    .unwrap();
    assert!(sync_res.all_succeeded);
    assert_eq!(
        run_git(
            &parent,
            &["config", "--local", "submodule.custom-mod-one.url"]
        ),
        alt_url
    );
    assert_eq!(
        run_git(&parent.join(sub_path), &["remote", "get-url", "origin"]),
        alt_url
    );

    // Stage .gitmodules and commit so Remove can run cleanly later.
    run_git(&parent, &["add", ".gitmodules", sub_path]);
    run_git(&parent, &["commit", "-qm", "sync url and bump c3"]);

    // Deinit keeps .gitmodules, gitlink, and .git/modules/custom-mod-one.
    let det_deinit = get_submodule_detail(
        &runner,
        &handle,
        &[],
        sub_path,
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    deinit_submodule(
        &runner,
        &parent,
        &parent.join(".git"),
        sub_path,
        &det_deinit.snapshot,
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    assert!(parent.join(".git/modules/custom-mod-one").exists());
    let det_after_deinit = get_submodule_detail(
        &runner,
        &handle,
        &[],
        sub_path,
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    assert!(det_after_deinit.entry.flags.uninitialized);
    assert!(!det_after_deinit.entry.actions.open_in_tab.enabled);

    // Init ONLY registers config (does NOT clone or check out files).
    init_submodule(
        &runner,
        &parent,
        &parent.join(".git"),
        sub_path,
        &det_after_deinit.snapshot,
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    let det_after_init = get_submodule_detail(
        &runner,
        &handle,
        &[],
        sub_path,
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    assert!(det_after_init.entry.is_initialized);
    assert!(!det_after_init.entry.is_checked_out);
    assert!(!det_after_init.entry.actions.open_in_tab.enabled);

    // Init & Update checks out files again.
    update_submodule(
        &runner,
        "repo-p",
        &parent,
        &parent.join(".git"),
        sub_path,
        SubmoduleUpdateMode::CheckoutRecorded,
        false,
        &det_after_init.snapshot,
        &direct_parent(),
        &no_override,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(parent.join(sub_path).join("v3.txt").is_file());

    // Remove submodule cleanly without auto-commit and preserving .git/modules.
    let det_rm = get_submodule_detail(
        &runner,
        &handle,
        &[],
        sub_path,
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    remove_submodule(
        &runner,
        &parent,
        &parent.join(".git"),
        sub_path,
        &det_rm.snapshot,
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    assert!(parent.join(".git/modules/custom-mod-one").exists());
    let gm_after_rm = fs::read_to_string(parent.join(".gitmodules")).unwrap_or_default();
    assert!(!gm_after_rm.contains("custom-mod-one"));
    let st_rm = run_git(&parent, &["status", "--porcelain"]);
    assert!(st_rm.contains("D  "));
}

#[tokio::test]
async fn protects_dirty_worktree_untracked_files_local_commits_and_stale_snapshots() {
    let tmp = TempDir::new().unwrap();
    let remotes = tmp.path().join("remotes");
    let sub_bare = init_bare_repo(&remotes, "guard.git");
    let seed = tmp.path().join("seed");
    init_work_repo(&seed, true);
    run_git(&seed, &["push", "-u", sub_bare.to_str().unwrap(), "main"]);
    let c2 = commit_file(&seed, "two.txt", "two\n", "two");
    run_git(&seed, &["push", sub_bare.to_str().unwrap(), "main"]);

    let server = MockGitHttpServer::start(remotes);
    let (runner, _) = make_runner();
    let parent = tmp.path().join("parent");
    init_work_repo(&parent, true);
    add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: server.url_for("guard.git"),
            path: "deps/guard".into(),
            name: None,
            branch: Some("main".into()),
        },
        &direct_parent(),
        &no_override,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    run_git(&parent, &["commit", "-qm", "add guard"]);

    let handle = GixRepoHandle::discover(&parent).unwrap();
    let sub_dir = parent.join("deps/guard");

    // 1. Staged, unstaged, and untracked changes inside submodule block Update/Deinit/Remove without data loss.
    fs::write(sub_dir.join("readme.txt"), "dirty edit\n").unwrap();
    fs::write(sub_dir.join("untracked.tmp"), "precious\n").unwrap();
    let before_sub = snapshot_repo_files(&sub_dir);
    let before_parent = snapshot_repo_files(&parent);
    let det_dirty = get_submodule_detail(
        &runner,
        &handle,
        &[],
        "deps/guard",
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    assert!(det_dirty.entry.flags.modified);
    assert!(det_dirty.entry.flags.untracked);
    assert!(
        update_submodule(
            &runner,
            "p",
            &parent,
            &parent.join(".git"),
            "deps/guard",
            SubmoduleUpdateMode::Remote,
            false,
            &det_dirty.snapshot,
            &direct_parent(),
            &no_override,
            Duration::from_secs(30),
            None,
            |_| {},
        )
        .await
        .is_err()
    );
    assert!(
        deinit_submodule(
            &runner,
            &parent,
            &parent.join(".git"),
            "deps/guard",
            &det_dirty.snapshot,
            &direct_parent(),
            &no_override,
        )
        .await
        .is_err()
    );
    assert!(
        remove_submodule(
            &runner,
            &parent,
            &parent.join(".git"),
            "deps/guard",
            &det_dirty.snapshot,
            &direct_parent(),
            &no_override,
        )
        .await
        .is_err()
    );
    assert_eq!(snapshot_repo_files(&sub_dir), before_sub);
    assert_eq!(snapshot_repo_files(&parent), before_parent);
    assert_eq!(
        fs::read_to_string(sub_dir.join("readme.txt")).unwrap(),
        "dirty edit\n"
    );
    assert_eq!(
        fs::read_to_string(sub_dir.join("untracked.tmp")).unwrap(),
        "precious\n"
    );

    // Clean worktree files, then test detached unique local commit protection.
    run_git(&sub_dir, &["checkout", "--", "readme.txt"]);
    fs::remove_file(sub_dir.join("untracked.tmp")).unwrap();
    run_git(&sub_dir, &["checkout", "--detach", &c2]);
    configure_test_identity(&sub_dir);
    let unique_oid = commit_file(&sub_dir, "local.txt", "only local\n", "detached local");
    let before_unique = snapshot_repo_files(&sub_dir);
    let det_unique = get_submodule_detail(
        &runner,
        &handle,
        &[],
        "deps/guard",
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    assert!(det_unique.has_detached_unique_commit);
    assert!(det_unique.has_unpushed_local_commits);
    assert!(
        update_submodule(
            &runner,
            "p",
            &parent,
            &parent.join(".git"),
            "deps/guard",
            SubmoduleUpdateMode::CheckoutRecorded,
            false,
            &det_unique.snapshot,
            &direct_parent(),
            &no_override,
            Duration::from_secs(30),
            None,
            |_| {},
        )
        .await
        .is_err()
    );
    assert!(
        remove_submodule(
            &runner,
            &parent,
            &parent.join(".git"),
            "deps/guard",
            &det_unique.snapshot,
            &direct_parent(),
            &no_override,
        )
        .await
        .is_err()
    );
    assert_eq!(snapshot_repo_files(&sub_dir), before_unique);
    assert_eq!(run_git(&sub_dir, &["rev-parse", "HEAD"]), unique_oid);

    // Stale snapshot protection: take snapshot, mutate externally, confirm StaleSnapshot error.
    let stale_snap = det_unique.snapshot.clone();
    commit_file(&parent, "other.txt", "x\n", "move parent HEAD");
    let err = deinit_submodule(
        &runner,
        &parent,
        &parent.join(".git"),
        "deps/guard",
        &stale_snap,
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap_err();
    assert!(
        matches!(err, GitError::StaleSnapshot { .. }),
        "expected StaleSnapshot, got {err:?}"
    );
}

#[tokio::test]
async fn preserves_other_gitmodules_edits_on_remove_and_rejects_unstaged_gitmodules() {
    let tmp = TempDir::new().unwrap();
    let remotes = tmp.path().join("remotes");
    let bare1 = init_bare_repo(&remotes, "m1.git");
    let bare2 = init_bare_repo(&remotes, "m2.git");
    for (b, n) in [(bare1, "s1"), (bare2, "s2")] {
        let s = tmp.path().join(n);
        init_work_repo(&s, true);
        run_git(&s, &["push", "-u", b.to_str().unwrap(), "main"]);
    }
    let server = MockGitHttpServer::start(remotes);
    let (runner, _) = make_runner();
    let parent = tmp.path().join("parent");
    init_work_repo(&parent, true);
    for (repo, p) in [("m1.git", "libs/one"), ("m2.git", "libs/two")] {
        add_submodule(
            &runner,
            "p",
            &parent,
            &parent.join(".git"),
            &SubmoduleAddRequest {
                url: server.url_for(repo),
                path: p.into(),
                name: None,
                branch: None,
            },
            &direct_parent(),
            &no_override,
            Duration::from_secs(30),
            None,
            |_| {},
        )
        .await
        .unwrap();
    }
    run_git(&parent, &["commit", "-qm", "add two"]);
    let handle = GixRepoHandle::discover(&parent).unwrap();

    // Unstaged edit to .gitmodules blocks removal without losing edit.
    let gm_path = parent.join(".gitmodules");
    let orig_gm = fs::read_to_string(&gm_path).unwrap();
    fs::write(&gm_path, format!("{orig_gm}\tbranch = main\n")).unwrap();
    let det1 = get_submodule_detail(
        &runner,
        &handle,
        &[],
        "libs/one",
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    assert!(
        remove_submodule(
            &runner,
            &parent,
            &parent.join(".git"),
            "libs/one",
            &det1.snapshot,
            &direct_parent(),
            &no_override,
        )
        .await
        .is_err()
    );
    assert!(fs::read_to_string(&gm_path).unwrap().contains("libs/one"));
    assert!(
        fs::read_to_string(&gm_path)
            .unwrap()
            .contains("branch = main")
    );

    // Stage the unrelated edit, then remove libs/one: libs/two's staged edit MUST survive.
    run_git(&parent, &["add", ".gitmodules"]);
    let det2 = get_submodule_detail(
        &runner,
        &handle,
        &[],
        "libs/one",
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    remove_submodule(
        &runner,
        &parent,
        &parent.join(".git"),
        "libs/one",
        &det2.snapshot,
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    let gm_after = fs::read_to_string(&gm_path).unwrap();
    assert!(!gm_after.contains("libs/one"));
    assert!(gm_after.contains("libs/two"));
    assert!(gm_after.contains("branch = main"));
}

#[tokio::test]
async fn nested_submodules_lazy_discovery_and_batch_partial_failure() {
    let tmp = TempDir::new().unwrap();
    let remotes = tmp.path().join("remotes");
    let leaf_bare = init_bare_repo(&remotes, "leaf.git");
    let mid_bare = init_bare_repo(&remotes, "mid.git");
    let dirty_bare = init_bare_repo(&remotes, "dirty.git");

    let leaf_seed = tmp.path().join("leaf_seed");
    init_work_repo(&leaf_seed, true);
    run_git(
        &leaf_seed,
        &["push", "-u", leaf_bare.to_str().unwrap(), "main"],
    );

    let dirty_seed = tmp.path().join("dirty_seed");
    init_work_repo(&dirty_seed, true);
    run_git(
        &dirty_seed,
        &["push", "-u", dirty_bare.to_str().unwrap(), "main"],
    );

    let server = MockGitHttpServer::start(remotes);
    let (runner, _) = make_runner();

    let mid_seed = tmp.path().join("mid_seed");
    init_work_repo(&mid_seed, true);
    add_submodule(
        &runner,
        "mid",
        &mid_seed,
        &mid_seed.join(".git"),
        &SubmoduleAddRequest {
            url: server.url_for("leaf.git"),
            path: "inner/leaf".into(),
            name: None,
            branch: Some("main".into()),
        },
        &direct_parent(),
        &no_override,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    run_git(&mid_seed, &["commit", "-qm", "add leaf"]);
    run_git(
        &mid_seed,
        &["push", "-u", mid_bare.to_str().unwrap(), "main"],
    );

    let parent = tmp.path().join("parent");
    init_work_repo(&parent, true);
    for (repo, p) in [("mid.git", "mods/mid"), ("dirty.git", "mods/dirty")] {
        add_submodule(
            &runner,
            "p",
            &parent,
            &parent.join(".git"),
            &SubmoduleAddRequest {
                url: server.url_for(repo),
                path: p.into(),
                name: None,
                branch: Some("main".into()),
            },
            &direct_parent(),
            &no_override,
            Duration::from_secs(30),
            None,
            |_| {},
        )
        .await
        .unwrap();
    }
    run_git(&parent, &["commit", "-qm", "add mods"]);

    // Level-1 listing does NOT recurse; only flags has_nested_submodules.
    let handle = GixRepoHandle::discover(&parent).unwrap();
    let top = list_submodules(&runner, &handle, &direct_parent(), &no_override)
        .await
        .unwrap();
    assert_eq!(top.len(), 2);
    let mid = top.iter().find(|e| e.path == "mods/mid").unwrap();
    assert!(mid.has_nested_submodules);

    // Lazy nested discovery returns inner/leaf (uninitialized until updated).
    let nested = list_nested_submodules(
        &runner,
        &handle,
        &["mods/mid".into()],
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    assert_eq!(nested.len(), 1);
    assert_eq!(nested[0].path, "inner/leaf");
    assert!(nested[0].flags.uninitialized);

    // Make mods/dirty dirty, then run recursive batch init & update:
    // mods/mid and mods/mid/inner/leaf succeed, mods/dirty is skipped -> never reports clean success with failures.
    fs::write(parent.join("mods/dirty/untracked.txt"), "keep\n").unwrap();
    let batch = batch_update_submodules(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        SubmoduleUpdateMode::CheckoutRecorded,
        true,
        true,
        &direct_parent(),
        &no_override,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(batch.succeeded >= 2, "batch={batch:?}");
    assert_eq!(batch.skipped, 1, "batch={batch:?}");
    assert!(
        batch
            .items
            .iter()
            .any(|i| i.path == "mods/dirty" && i.status == SubmoduleBatchStatus::Skipped)
    );
    assert!(
        batch
            .items
            .iter()
            .any(|i| i.path.contains("inner/leaf") && i.status == SubmoduleBatchStatus::Succeeded)
    );
    assert!(parent.join("mods/mid/inner/leaf/readme.txt").is_file());
    assert_eq!(
        fs::read_to_string(parent.join("mods/dirty/untracked.txt")).unwrap(),
        "keep\n"
    );
}

#[tokio::test]
async fn handles_branch_dot_missing_corrupt_gitmodules_gitlink_conflict_and_worktree() {
    let tmp = TempDir::new().unwrap();
    let remotes = tmp.path().join("remotes");
    let bare = init_bare_repo(&remotes, "dot.git");
    let seed = tmp.path().join("seed");
    init_work_repo(&seed, true);
    run_git(&seed, &["push", "-u", bare.to_str().unwrap(), "main"]);
    let main_c2 = commit_file(&seed, "main2.txt", "m2\n", "main2");
    run_git(&seed, &["push", bare.to_str().unwrap(), "main"]);
    run_git(&seed, &["checkout", "-qb", "feature"]);
    let feat_c = commit_file(&seed, "feat.txt", "f\n", "feat");
    run_git(&seed, &["push", "-u", bare.to_str().unwrap(), "feature"]);

    let server = MockGitHttpServer::start(remotes);
    let (runner, _) = make_runner();
    let parent = tmp.path().join("parent");
    init_work_repo(&parent, true);
    add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: server.url_for("dot.git"),
            path: "sub".into(),
            name: None,
            branch: None,
        },
        &direct_parent(),
        &no_override,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    run_git(
        &parent,
        &[
            "config",
            "--file",
            ".gitmodules",
            "submodule.sub.branch",
            ".",
        ],
    );
    run_git(&parent, &["add", ".gitmodules"]);
    run_git(&parent, &["commit", "-qm", "add dot branch"]);

    // On parent branch `feature`, `branch = .` updates to origin/feature!
    run_git(&parent, &["checkout", "-qb", "feature"]);
    let handle = GixRepoHandle::discover(&parent).unwrap();
    let det_feat =
        get_submodule_detail(&runner, &handle, &[], "sub", &direct_parent(), &no_override)
            .await
            .unwrap();
    assert_eq!(det_feat.resolved_remote_branch.as_deref(), Some("feature"));
    let res_feat = update_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        "sub",
        SubmoduleUpdateMode::Remote,
        false,
        &det_feat.snapshot,
        &direct_parent(),
        &no_override,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert_eq!(
        res_feat.new_actual_head_oid.as_deref(),
        Some(feat_c.as_str())
    );

    // On detached HEAD in parent, `branch = .` fails cleanly.
    run_git(&parent, &["checkout", "--detach", "HEAD"]);
    let det_detached =
        get_submodule_detail(&runner, &handle, &[], "sub", &direct_parent(), &no_override)
            .await
            .unwrap();
    assert!(
        update_submodule(
            &runner,
            "p",
            &parent,
            &parent.join(".git"),
            "sub",
            SubmoduleUpdateMode::Remote,
            false,
            &det_detached.snapshot,
            &direct_parent(),
            &no_override,
            Duration::from_secs(30),
            None,
            |_| {},
        )
        .await
        .is_err()
    );
    run_git(&parent, &["checkout", "-q", "main"]);
    let _ = main_c2;

    // Linked worktree works properly (shares main repo's .git/config, so entry is registered but not checked out yet).
    let wt_dir = tmp.path().join("linked-wt");
    run_git(
        &parent,
        &[
            "worktree",
            "add",
            "-qb",
            "wt-branch",
            wt_dir.to_str().unwrap(),
        ],
    );
    let wt_handle = GixRepoHandle::discover(&wt_dir).unwrap();
    let wt_subs = list_submodules(&runner, &wt_handle, &direct_parent(), &no_override)
        .await
        .unwrap();
    assert_eq!(wt_subs.len(), 1);
    assert!(wt_subs[0].is_initialized);
    assert!(!wt_subs[0].is_checked_out);
    assert!(!wt_subs[0].actions.open_in_tab.enabled);

    // Corrupt .gitmodules is flagged as invalid_configuration without crashing discovery.
    fs::write(wt_dir.join(".gitmodules"), "[broken syntax\n").unwrap();
    let wt_corrupt = list_submodules(&runner, &wt_handle, &direct_parent(), &no_override)
        .await
        .unwrap();
    assert_eq!(wt_corrupt.len(), 1);
    assert!(wt_corrupt[0].flags.invalid_configuration);

    // Missing .gitmodules still shows the gitlink as invalid_configuration.
    fs::remove_file(wt_dir.join(".gitmodules")).unwrap();
    let wt_missing_gm = list_submodules(&runner, &wt_handle, &direct_parent(), &no_override)
        .await
        .unwrap();
    assert_eq!(wt_missing_gm.len(), 1);
    assert!(wt_missing_gm[0].flags.invalid_configuration);
    assert!(!wt_missing_gm[0].has_gitmodules_entry);
}

#[tokio::test]
async fn detects_missing_directory_and_internal_submodule_conflict_and_parent_conflict() {
    let tmp = TempDir::new().unwrap();
    let remotes = tmp.path().join("remotes");
    let bare = init_bare_repo(&remotes, "conf.git");
    let seed = tmp.path().join("seed");
    let base = init_work_repo(&seed, true).unwrap();
    run_git(&seed, &["push", "-u", bare.to_str().unwrap(), "main"]);
    let branch_a = commit_file(&seed, "readme.txt", "from A\n", "A");
    run_git(&seed, &["push", bare.to_str().unwrap(), "main"]);
    run_git(&seed, &["checkout", "-qb", "side", &base]);
    let branch_b = commit_file(&seed, "readme.txt", "from B\n", "B");
    run_git(&seed, &["push", "-u", bare.to_str().unwrap(), "side"]);

    let server = MockGitHttpServer::start(remotes);
    let (runner, _) = make_runner();
    let parent = tmp.path().join("parent");
    init_work_repo(&parent, true);
    add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: server.url_for("conf.git"),
            path: "libs/conf".into(),
            name: None,
            branch: None,
        },
        &direct_parent(),
        &no_override,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    run_git(&parent, &["commit", "-qm", "add conf"]);

    let sub_dir = parent.join("libs/conf");
    configure_test_identity(&sub_dir);
    run_git(&sub_dir, &["checkout", "--detach", &branch_a]);
    let (success, stdout, stderr) = run_git_status(&sub_dir, &["merge", &branch_b]);
    assert!(
        !success && !run_git(&sub_dir, &["ls-files", "-u", "--", "readme.txt"]).is_empty(),
        "expected a merge conflict in readme.txt: {stdout} {stderr}"
    );

    let handle = GixRepoHandle::discover(&parent).unwrap();
    let list_conf = list_submodules(&runner, &handle, &direct_parent(), &no_override)
        .await
        .unwrap();
    assert!(list_conf[0].flags.conflicted);
    assert!(list_conf[0].has_conflicts);
    assert!(!list_conf[0].actions.update.enabled);

    // Abort internal merge, then delete directory externally and confirm `missing` flag.
    run_git(&sub_dir, &["merge", "--abort"]);
    fs::remove_dir_all(&sub_dir).unwrap();
    let list_missing = list_submodules(&runner, &handle, &direct_parent(), &no_override)
        .await
        .unwrap();
    assert!(list_missing[0].flags.missing);
    assert!(!list_missing[0].is_checked_out);
    assert!(!list_missing[0].actions.open_in_tab.enabled);

    // Verify Discard refuses even a deleted submodule gitlink!
    assert!(
        discard_files(&runner, &parent, &["libs/conf".to_string()], &[])
            .await
            .is_err()
    );
}

#[tokio::test]
async fn add_refuses_non_empty_dir_and_embedded_credentials_without_touching_files() {
    let tmp = TempDir::new().unwrap();
    let parent = tmp.path().join("parent");
    init_work_repo(&parent, true);
    let existing = parent.join("libs/existing");
    fs::create_dir_all(&existing).unwrap();
    fs::write(existing.join("keep.txt"), "do not touch\n").unwrap();
    let (runner, _) = make_runner();

    assert!(
        add_submodule(
            &runner,
            "p",
            &parent,
            &parent.join(".git"),
            &SubmoduleAddRequest {
                url: "https://example.com/repo.git".into(),
                path: "libs/existing".into(),
                name: None,
                branch: None,
            },
            &direct_parent(),
            &no_override,
            Duration::from_secs(10),
            None,
            |_| {},
        )
        .await
        .is_err()
    );
    assert_eq!(
        fs::read_to_string(existing.join("keep.txt")).unwrap(),
        "do not touch\n"
    );

    let err = add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: "https://alice:TOPSECRET@example.com/repo.git".into(),
            path: "libs/creds".into(),
            name: None,
            branch: None,
        },
        &direct_parent(),
        &no_override,
        Duration::from_secs(10),
        None,
        |_| {},
    )
    .await
    .unwrap_err();
    assert!(!err.to_string().contains("TOPSECRET"));
}

#[tokio::test]
async fn rejects_parent_gitlink_conflict_and_allows_non_matching_dash_path() {
    let tmp = TempDir::new().unwrap();
    let remotes = tmp.path().join("remotes");
    let bare = init_bare_repo(&remotes, "dash.git");
    let seed = tmp.path().join("seed");
    let c1 = init_work_repo(&seed, true).unwrap();
    run_git(&seed, &["push", "-u", bare.to_str().unwrap(), "main"]);
    let c2 = commit_file(&seed, "two.txt", "2\n", "c2");
    run_git(&seed, &["push", bare.to_str().unwrap(), "main"]);

    let server = MockGitHttpServer::start(remotes);
    let (runner, _) = make_runner();
    let parent = tmp.path().join("parent");
    init_work_repo(&parent, true);

    // Top-level leading-dash path is cleanly rejected before cloning (avoids Git's internal `git add` bug).
    let top_dash_err = add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: server.url_for("dash.git"),
            path: "-dash/sub".into(),
            name: Some("top-dash".into()),
            branch: None,
        },
        &direct_parent(),
        &no_override,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap_err();
    assert!(top_dash_err.to_string().contains("leading '-'"));
    assert!(!parent.join("-dash").exists());

    // Nested leading-dash path AND leading-dash module name both succeed cleanly.
    let add_out = add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: server.url_for("dash.git"),
            path: "libs/-dash".into(),
            name: Some("-dash-mod".into()),
            branch: None,
        },
        &direct_parent(),
        &no_override,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(add_out.ok, "nested dash add failed: {add_out:?}");
    run_git(&parent, &["commit", "-qm", "base with sub"]);

    // Create a gitlink conflict between main (c2) and side (c1) branches in parent.
    run_git(&parent, &["checkout", "-qb", "side"]);
    run_git(&parent.join("libs/-dash"), &["checkout", "--detach", &c1]);
    stage_files(&runner, &parent, &["libs/-dash".to_string()])
        .await
        .unwrap();
    run_git(&parent, &["commit", "-qm", "side pins sub to c1"]);
    run_git(&parent, &["checkout", "-q", "main"]);
    run_git(&parent.join("libs/-dash"), &["checkout", "--detach", &c2]);
    let _ = std::process::Command::new("git")
        .current_dir(&parent)
        .args(["update-index", "--index-info"])
        .stdin(std::process::Stdio::piped())
        .spawn()
        .and_then(|mut child| {
            use std::io::Write;
            let info = format!(
                "160000 {c1} 1\tlibs/-dash\n160000 {c1} 2\tlibs/-dash\n160000 {c2} 3\tlibs/-dash\n"
            );
            child
                .stdin
                .take()
                .unwrap()
                .write_all(info.as_bytes())
                .unwrap();
            child.wait()
        });
    let handle = GixRepoHandle::discover(&parent).unwrap();
    let list = list_submodules(&runner, &handle, &direct_parent(), &no_override)
        .await
        .unwrap();
    assert_eq!(list[0].path, "libs/-dash");
    assert_eq!(list[0].name, "-dash-mod");
    assert!(list[0].has_parent_gitlink_conflict);
    assert!(list[0].flags.conflicted);
    assert!(!list[0].actions.update.enabled);
    assert!(!list[0].actions.remove.enabled);
}

#[tokio::test]
async fn resolves_relative_urls_and_redacts_secrets_in_sync_preview_and_details() {
    let tmp = TempDir::new().unwrap();
    let remotes = tmp.path().join("remotes");
    let org_dir = remotes.join("org");
    let bare = init_bare_repo(&org_dir, "rel-sub.git");
    let seed = tmp.path().join("seed");
    init_work_repo(&seed, true);
    run_git(&seed, &["push", "-u", bare.to_str().unwrap(), "main"]);

    let server = MockGitHttpServer::start(remotes);
    let (runner, _) = make_runner();
    let parent = tmp.path().join("parent");
    init_work_repo(&parent, true);
    run_git(
        &parent,
        &["remote", "add", "origin", &server.url_for("org/parent.git")],
    );

    // Add via HTTP URL first, then switch .gitmodules to a relative URL `../rel-sub.git`.
    let out = add_submodule(
        &runner,
        "p",
        &parent,
        &parent.join(".git"),
        &SubmoduleAddRequest {
            url: server.url_for("org/rel-sub.git"),
            path: "libs/rel".into(),
            name: None,
            branch: None,
        },
        &direct_parent(),
        &no_override,
        Duration::from_secs(30),
        None,
        |_| {},
    )
    .await
    .unwrap();
    assert!(out.ok);
    run_git(&parent, &["commit", "-qm", "add rel"]);

    run_git(
        &parent,
        &[
            "config",
            "--file",
            ".gitmodules",
            "submodule.libs/rel.url",
            "../rel-sub.git",
        ],
    );
    let handle = GixRepoHandle::discover(&parent).unwrap();
    let preview = preview_sync_urls(&runner, &handle, Some("libs/rel"), false)
        .await
        .unwrap();
    assert_eq!(preview.len(), 1);
    assert_eq!(
        preview[0].target_url_display.as_deref(),
        Some(server.url_for("org/rel-sub.git").as_str())
    );

    // Put a simulated secret URL into .gitmodules and confirm preview & detail redact it!
    run_git(
        &parent,
        &[
            "config",
            "--file",
            ".gitmodules",
            "submodule.libs/rel.url",
            "https://alice:TOPSECRET_TOKEN@example.com/org/rel-sub.git?api_key=PRIVATE",
        ],
    );
    let preview_sec = preview_sync_urls(&runner, &handle, Some("libs/rel"), false)
        .await
        .unwrap();
    let tgt = preview_sec[0].target_url_display.as_deref().unwrap();
    assert!(!tgt.contains("TOPSECRET_TOKEN") && !tgt.contains("PRIVATE"));
    let det_sec = get_submodule_detail(
        &runner,
        &handle,
        &[],
        "libs/rel",
        &direct_parent(),
        &no_override,
    )
    .await
    .unwrap();
    let declared = det_sec.entry.declared_url.unwrap();
    assert!(!declared.contains("TOPSECRET_TOKEN") && !declared.contains("PRIVATE"));
}

#[tokio::test]
async fn destructive_actions_preserve_ignored_files_and_unverified_directories() {
    let tmp = TempDir::new().unwrap();
    let (runner, _) = make_runner();
    let parent = tmp.path().join("parent");
    let seed = tmp.path().join("seed");
    init_work_repo(&parent, true);
    init_work_repo(&seed, true);
    commit_file(
        &seed,
        ".gitignore",
        "private.env\n",
        "ignore local configuration",
    );
    let handle = GixRepoHandle::discover(&parent).unwrap();
    for (path, remove, broken) in [
        ("one", false, false),
        ("two", true, false),
        ("three", false, true),
        ("four", true, true),
    ] {
        run_git(
            &parent,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                "--",
                seed.to_str().unwrap(),
                path,
            ],
        );
        run_git(&parent, &["commit", "-qm", "record gitlink"]);
        let child = parent.join(path);
        let precious = child.join("private.env");
        fs::write(&precious, "keep").unwrap();
        if broken {
            fs::remove_file(child.join(".git")).unwrap();
        }
        let before = snapshot_repo_files(&parent);
        let detail =
            get_submodule_detail(&runner, &handle, &[], path, &direct_parent(), &no_override)
                .await
                .unwrap();
        let result = if remove {
            remove_submodule(
                &runner,
                &parent,
                handle.git_dir(),
                path,
                &detail.snapshot,
                &direct_parent(),
                &no_override,
            )
            .await
        } else {
            deinit_submodule(
                &runner,
                &parent,
                handle.git_dir(),
                path,
                &detail.snapshot,
                &direct_parent(),
                &no_override,
            )
            .await
        };
        assert!(result.is_err(), "{path}: {result:?}");
        assert_eq!(fs::read_to_string(precious).unwrap(), "keep");
        assert_eq!(snapshot_repo_files(&parent), before);
    }
}

#[tokio::test]
async fn recorded_update_preserves_current_branch_and_rejects_same_oid_switch() {
    let tmp = TempDir::new().unwrap();
    let (runner, _) = make_runner();
    let parent = tmp.path().join("parent");
    let seed = tmp.path().join("seed");
    init_work_repo(&parent, true);
    init_work_repo(&seed, true);
    run_git(
        &parent,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            "--",
            seed.to_str().unwrap(),
            "lib",
        ],
    );
    run_git(&parent, &["commit", "-qm", "record gitlink"]);
    let handle = GixRepoHandle::discover(&parent).unwrap();
    let child = parent.join("lib");
    let detail = get_submodule_detail(&runner, &handle, &[], "lib", &direct_parent(), &no_override)
        .await
        .unwrap();
    let proxy = direct_parent();
    let update = || {
        update_submodule(
            &runner,
            "p",
            &parent,
            handle.git_dir(),
            "lib",
            SubmoduleUpdateMode::CheckoutRecorded,
            false,
            &detail.snapshot,
            &proxy,
            &no_override,
            Duration::from_secs(15),
            None,
            |_| {},
        )
    };
    update().await.unwrap();
    assert_eq!(run_git(&child, &["branch", "--show-current"]), "main");
    run_git(&child, &["checkout", "-qb", "other"]);
    assert!(matches!(
        update().await,
        Err(GitError::StaleSnapshot { .. })
    ));
    assert_eq!(run_git(&child, &["branch", "--show-current"]), "other");
}
