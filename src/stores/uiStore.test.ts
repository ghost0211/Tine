import { beforeEach, describe, expect, it } from "vitest";
import type { OpenedRepo } from "@/lib/types";
import { createRepoWorkspace } from "@/lib/workspaceModel";
import { useUiStore } from "./uiStore";

function repo(repoId: string, path: string, name = "repo"): OpenedRepo {
  return {
    repoId,
    info: {
      rootPath: path,
      gitDir: `${path}/.git`,
      workdir: path,
      name,
      isBare: false,
      headBranch: "main",
      headOid: "a".repeat(40),
      isDetached: false,
      state: "clean",
    },
    refs: [],
    lifecycle: "suspended",
  };
}

beforeEach(() => {
  useUiStore.setState({
    openRepos: [],
    activeRepoId: null,
    workspaces: {},
    repoRuntime: {},
    repoErrors: {},
    commandLogOpen: false,
    lastError: null,
    quickSwitcherOpen: false,
    repoManagerOpen: false,
  });
});

describe("per-repository workspace isolation", () => {
  it("keeps drafts, selection, filters, diff mode and sidebar state separate", () => {
    const store = useUiStore.getState();
    store.upsertOpenedRepo(repo("a", "/tmp/a"));
    store.updateWorkspace("a", {
      commitMessage: "draft a",
      changesSelection: { section: "unstaged", path: "a.txt", origPath: null },
      graphScope: "currentBranch",
      graphSort: "topo",
      graphSearch: "fix",
      diffViewMode: "split",
      selectedCommitOid: "1".repeat(40),
      sidebarExpanded: { branches: false },
      graphScrollTop: 420,
      graphAnchorOid: "1".repeat(40),
    });
    store.upsertOpenedRepo(repo("b", "/tmp/b"));
    store.updateWorkspace("b", {
      commitMessage: "draft b",
      activeView: "changes",
      diffViewMode: "unified",
      changesSelection: { section: "staged", path: "b.txt", origPath: null },
    });

    store.setActiveRepoId("a");
    let a = useUiStore.getState().workspaces.a;
    expect(a.commitMessage).toBe("draft a");
    expect(a.changesSelection?.path).toBe("a.txt");
    expect(a.graphScope).toBe("currentBranch");
    expect(a.graphSort).toBe("topo");
    expect(a.graphSearch).toBe("fix");
    expect(a.diffViewMode).toBe("split");
    expect(a.selectedCommitOid).toBe("1".repeat(40));
    expect(a.sidebarExpanded).toEqual({ branches: false });
    expect(a.graphScrollTop).toBe(420);
    expect(a.graphAnchorOid).toBe("1".repeat(40));

    store.setActiveRepoId("b");
    let b = useUiStore.getState().workspaces.b;
    expect(b.commitMessage).toBe("draft b");
    expect(b.activeView).toBe("changes");
    expect(b.changesSelection?.path).toBe("b.txt");
    expect(b.graphScope).toBe("allRefs");
    expect(b.graphSearch).toBe("");

    // Selecting commit in A must not leak into B.
    store.setActiveRepoId("a");
    useUiStore.getState().setSelectedCommitOid("2".repeat(40));
    store.setActiveRepoId("b");
    b = useUiStore.getState().workspaces.b;
    expect(b.selectedCommitOid).toBeNull();
    a = useUiStore.getState().workspaces.a;
    expect(a.selectedCommitOid).toBe("2".repeat(40));
    // Active convenience setters only touch the active repository.
    useUiStore.getState().setGraphSearch("only-b");
    expect(useUiStore.getState().workspaces.a.graphSearch).toBe("fix");
    expect(useUiStore.getState().workspaces.b.graphSearch).toBe("only-b");
  });

  it("closing a non-active tab preserves active repo and selection", () => {
    const store = useUiStore.getState();
    store.upsertOpenedRepo(repo("a", "/tmp/a"));
    store.upsertOpenedRepo(repo("b", "/tmp/b"));
    store.updateWorkspace("a", {
      selectedCommitOid: "3".repeat(40),
      commitMessage: "keep me",
    });
    useUiStore.getState().setActiveRepoId("a");
    useUiStore.getState().removeOpenedRepo("b");
    expect(useUiStore.getState().activeRepoId).toBe("a");
    expect(useUiStore.getState().workspaces.a.selectedCommitOid).toBe(
      "3".repeat(40),
    );
    expect(useUiStore.getState().workspaces.b).toBeUndefined();
  });

  it("closing the active tab activates the right neighbor then falls back left", () => {
    const store = useUiStore.getState();
    store.upsertOpenedRepo(repo("a", "/tmp/a"));
    store.upsertOpenedRepo(repo("b", "/tmp/b"));
    store.upsertOpenedRepo(repo("c", "/tmp/c"));
    useUiStore.getState().setActiveRepoId("b");
    useUiStore.getState().removeOpenedRepo("b");
    expect(useUiStore.getState().activeRepoId).toBe("c");
    useUiStore.getState().removeOpenedRepo("c");
    expect(useUiStore.getState().activeRepoId).toBe("a");
    useUiStore.getState().removeOpenedRepo("a");
    expect(useUiStore.getState().activeRepoId).toBeNull();
  });

  it("restores a saved tab order without changing the active repository", () => {
    const store = useUiStore.getState();
    store.upsertOpenedRepo(repo("a", "/tmp/a"));
    store.upsertOpenedRepo(repo("b", "/tmp/b"));
    store.upsertOpenedRepo(repo("c", "/tmp/c"));
    useUiStore.getState().setActiveRepoId("b");
    useUiStore.getState().setOpenReposOrder(["c", "a", "b"]);
    expect(useUiStore.getState().openRepos.map((item) => item.repoId)).toEqual([
      "c",
      "a",
      "b",
    ]);
    expect(useUiStore.getState().activeRepoId).toBe("b");
    // Missing/unknown ids must not silently drop tabs.
    useUiStore.getState().setOpenReposOrder(["c", "a", "unknown"]);
    expect(useUiStore.getState().openRepos.map((item) => item.repoId)).toEqual([
      "c",
      "a",
      "b",
    ]);
  });

  it("reorders tabs by drag source/target while preserving workspaces", () => {
    const store = useUiStore.getState();
    store.upsertOpenedRepo(repo("a", "/tmp/a"));
    store.upsertOpenedRepo(repo("b", "/tmp/b"));
    store.upsertOpenedRepo(repo("c", "/tmp/c"));
    store.updateWorkspace("b", { commitMessage: "b draft" });
    store.reorderOpenRepos("a", "c");
    expect(useUiStore.getState().openRepos.map((item) => item.repoId)).toEqual([
      "b",
      "c",
      "a",
    ]);
    expect(useUiStore.getState().workspaces.b.commitMessage).toBe("b draft");
  });

  it("keeps errors and runtime indicators isolated per repository", () => {
    const store = useUiStore.getState();
    store.upsertOpenedRepo(repo("a", "/tmp/a"));
    store.upsertOpenedRepo(repo("b", "/tmp/b"));
    useUiStore.getState().setActiveRepoId("a");
    useUiStore.getState().setRepoError("b", {
      code: "commandFailed",
      message: "b failed",
      command: null,
      exitCode: 1,
      stderr: null,
      retryable: false,
    });
    expect(useUiStore.getState().lastError?.message).not.toBe("b failed");
    expect(useUiStore.getState().repoErrors.b.message).toBe("b failed");
    useUiStore.getState().updateRepoRuntime("b", {
      changesCount: 2,
      conflictCount: 1,
      taskLabel: "Fetch",
    });
    expect(useUiStore.getState().repoRuntime.a?.changesCount).toBe(0);
    expect(useUiStore.getState().repoRuntime.a?.taskLabel).toBeNull();
    useUiStore.getState().setActiveRepoId("b");
    expect(useUiStore.getState().lastError?.message).toBe("b failed");
    useUiStore.getState().setActiveRepoId("a");
    expect(useUiStore.getState().lastError).toBeNull();
  });

  it("ignores updates for closed repositories", () => {
    useUiStore.getState().upsertOpenedRepo(repo("a", "/tmp/a"));
    useUiStore.getState().removeOpenedRepo("a");
    useUiStore.getState().updateWorkspace("a", { commitMessage: "late" });
    useUiStore.getState().updateRepoRuntime("a", { changesCount: 5 });
    useUiStore.getState().setRepoError("a", {
      code: "commandFailed",
      message: "late error",
      command: null,
      exitCode: 1,
      stderr: null,
      retryable: false,
    });
    expect(useUiStore.getState().workspaces.a).toBeUndefined();
    expect(useUiStore.getState().repoRuntime.a).toBeUndefined();
    expect(useUiStore.getState().repoErrors.a).toBeUndefined();
  });

  it("allows restoring a persisted workspace before adding a tab", () => {
    useUiStore.getState().upsertOpenedRepo(repo("a", "/tmp/a"), {
      workspace: {
        ...createRepoWorkspace(),
        activeView: "changes",
        commitMessage: "local draft",
        selectedCommitOid: "4".repeat(40),
      },
    });
    const workspace = useUiStore.getState().workspaces.a;
    expect(workspace.activeView).toBe("changes");
    expect(workspace.commitMessage).toBe("local draft");
    expect(workspace.selectedCommitOid).toBe("4".repeat(40));
  });
});
