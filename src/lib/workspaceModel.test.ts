import { describe, expect, it } from "vitest";
import {
  afterCommit,
  createRepoWorkspace,
  duplicateRepoNames,
  getWorkspaceOrDefault,
  nextActiveAfterClose,
  normalizePersistedWorkspace,
  parentDirectoryLabel,
  reconcileAmendState,
  reconcileChangesSelection,
  reorderTabs,
  workspaceFromPersisted,
  workspaceToPersisted,
} from "./workspaceModel";

it("clears only the submitted message and keeps a newer draft across a remount", () => {
  const state = { ...createRepoWorkspace(), committing: true, commitMessage: "next" };
  expect(afterCommit(state, "old").commitMessage).toBe("next");
  expect(afterCommit(state, "next").commitMessage).toBe("");
  expect(workspaceToPersisted(state)).not.toHaveProperty("committing");
});

describe("tab ordering and close activation", () => {
  const tabs = [{ repoId: "a" }, { repoId: "b" }, { repoId: "c" }];

  it("moves dragged tabs to the target index", () => {
    expect(reorderTabs(tabs, "a", "c").map((t) => t.repoId)).toEqual([
      "b",
      "c",
      "a",
    ]);
    expect(reorderTabs(tabs, "c", "a").map((t) => t.repoId)).toEqual([
      "c",
      "a",
      "b",
    ]);
    expect(reorderTabs(tabs, "b", "b").map((t) => t.repoId)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(reorderTabs(tabs, "x", "a").map((t) => t.repoId)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("chooses a sane active tab when closing one or many tabs", () => {
    expect(nextActiveAfterClose(tabs, "b", ["b"])).toBe("c");
    expect(nextActiveAfterClose(tabs, "c", ["c"])).toBe("b");
    expect(nextActiveAfterClose(tabs, "a", ["a", "b"])).toBe("c");
    expect(nextActiveAfterClose(tabs, "a", ["b"])).toBe("a");
    expect(nextActiveAfterClose(tabs, "a", ["a", "b", "c"])).toBeNull();
    expect(nextActiveAfterClose(tabs, null, ["a"])).toBe("b");
    expect(nextActiveAfterClose([], "a", ["a"])).toBeNull();
  });

  it("disambiguates duplicate repository names with parent directories", () => {
    const repos = [
      { info: { name: "same" } },
      { info: { name: "same" } },
      { info: { name: "unique" } },
    ];
    expect([...duplicateRepoNames(repos)]).toEqual(["same"]);
    expect(parentDirectoryLabel("/home/alice/projects/app")).toBe("projects");
    expect(parentDirectoryLabel("C:\\work\\client\\app")).toBe("client");
    expect(parentDirectoryLabel("/")).toBe("/");
  });
});

describe("workspace persistence model", () => {
  it("round-trips navigation fields while dropping runtime-only draft and amend state", () => {
    const workspace = {
      ...createRepoWorkspace(),
      activeView: "changes" as const,
      selectedCommitOid: "a".repeat(40),
      graphScope: "currentBranch" as const,
      graphSort: "topo" as const,
      graphSearch: "bugfix",
      diffViewMode: "split" as const,
      changesSelection: {
        section: "unstaged" as const,
        path: "src/main.rs",
        origPath: null,
      },
      changesScrollTop: 120,
      graphScrollTop: 340,
      graphAnchorOid: "b".repeat(40),
      commitDetailSelectedPath: "src/main.rs",
      sidebarExpanded: { branches: false, tags: true },
      sidebarScrollTop: 45,
      historyPanelWidth: 320,
      historyPanelCollapsed: true,
      commitMessage: "transient draft",
      amend: true,
      amendHeadOid: "c".repeat(40),
      amendBranch: "main",
    };
    const persisted = workspaceToPersisted(workspace);
    expect(persisted.activeView).toBe("changes");
    expect(persisted.changesSelection?.path).toBe("src/main.rs");
    expect(persisted.sidebarExpanded).toEqual({ branches: false, tags: true });
    expect(persisted.historyPanelWidth).toBe(320);
    expect(persisted.historyPanelCollapsed).toBe(true);
    expect("commitMessage" in persisted).toBe(false);
    expect("amend" in persisted).toBe(false);

    const restored = workspaceFromPersisted(persisted);
    expect(restored.activeView).toBe("changes");
    expect(restored.selectedCommitOid).toBe("a".repeat(40));
    expect(restored.graphScope).toBe("currentBranch");
    expect(restored.graphSort).toBe("topo");
    expect(restored.graphSearch).toBe("bugfix");
    expect(restored.diffViewMode).toBe("split");
    expect(restored.changesSelection).toEqual({
      section: "unstaged",
      path: "src/main.rs",
      origPath: null,
    });
    expect(restored.changesScrollTop).toBe(120);
    expect(restored.graphAnchorOid).toBe("b".repeat(40));
    expect(restored.sidebarExpanded).toEqual({ branches: false, tags: true });
    expect(restored.historyPanelWidth).toBe(320);
    expect(restored.historyPanelCollapsed).toBe(true);
    // Runtime-only values are never restored from disk.
    expect(restored.commitMessage).toBe("");
    expect(restored.amend).toBe(false);
    expect(restored.amendHeadOid).toBeNull();
  });

  it("degrades malformed persisted values safely", () => {
    const restored = workspaceFromPersisted({
      activeView: "bogus",
      selectedCommitOid: "not-an-oid",
      graphScope: "nope",
      graphSort: 42,
      graphSearch: 123,
      diffViewMode: "sideways",
      changesSelection: { section: "weird", path: "x" },
      changesScrollTop: -10,
      graphScrollTop: Number.POSITIVE_INFINITY,
      sidebarExpanded: { branches: "yes", good: false, bad: 1 },
      historyPanelWidth: 9000,
      historyPanelCollapsed: "yes",
    });
    expect(restored.activeView).toBe("graph");
    expect(restored.selectedCommitOid).toBeNull();
    expect(restored.graphScope).toBe("allRefs");
    expect(restored.graphSort).toBe("commitTime");
    expect(restored.graphSearch).toBe("");
    expect(restored.diffViewMode).toBe("unified");
    expect(restored.changesSelection).toBeNull();
    expect(restored.changesScrollTop).toBe(0);
    expect(restored.graphScrollTop).toBe(0);
    expect(restored.sidebarExpanded).toEqual({ good: false });
    expect(restored.historyPanelWidth).toBe(440);
    expect(restored.historyPanelCollapsed).toBe(false);
    expect(normalizePersistedWorkspace(null)).toEqual({});
    expect(getWorkspaceOrDefault({}, null)).toEqual(createRepoWorkspace());
  });
});

describe("selection and amend reconciliation", () => {
  const items = [
    {
      section: "staged" as const,
      path: "a.txt",
      origPath: null,
    },
    {
      section: "unstaged" as const,
      path: "b.txt",
      origPath: null,
    },
  ];

  it("autoselects the first file and follows a file that moved sections", () => {
    expect(reconcileChangesSelection(null, items)).toEqual({
      selection: { section: "staged", path: "a.txt", origPath: null },
      missingSavedPath: null,
    });
    expect(
      reconcileChangesSelection(
        { section: "staged", path: "b.txt", origPath: null },
        items,
      ),
    ).toEqual({
      selection: { section: "unstaged", path: "b.txt", origPath: null },
      missingSavedPath: null,
    });
  });

  it("falls back with a missing-path notice when a saved file disappears", () => {
    const result = reconcileChangesSelection(
      { section: "unstaged", path: "gone.txt", origPath: null },
      items,
    );
    expect(result.selection?.path).toBe("a.txt");
    expect(result.missingSavedPath).toBe("gone.txt");
    expect(reconcileChangesSelection(null, [])).toEqual({
      selection: null,
      missingSavedPath: null,
    });
  });

  it("keeps a draft but turns Amend off when HEAD or branch changed", () => {
    const workspace = {
      amend: true,
      amendHeadOid: "a".repeat(40),
      amendBranch: "main",
    };
    expect(
      reconcileAmendState(workspace, "a".repeat(40), "main", true),
    ).toMatchObject({ amend: true, notice: null });
    expect(
      reconcileAmendState(workspace, "a".repeat(40), "main", false),
    ).toMatchObject({ amend: true, notice: null });
    const changedHead = reconcileAmendState(
      workspace,
      "b".repeat(40),
      "main",
      true,
    );
    expect(changedHead.amend).toBe(false);
    expect(changedHead.notice).toMatch(/HEAD changed/);
    const changedBranch = reconcileAmendState(
      workspace,
      "a".repeat(40),
      "feature",
      true,
    );
    expect(changedBranch.amend).toBe(false);
    // Drafts are not part of this function and remain untouched by callers.
  });
});
