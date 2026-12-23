import { describe, expect, it } from "vitest";
import type { OpenedRepo, WorktreeEntry } from "./types";
import {
  buildBranchOccupancyMap,
  buildWorktreeBadges,
  buildWorktreeTooltip,
  countPrunableOrMissing,
  isRepoStillActiveForAsync,
  resolveWorktreeOpenTab,
  validateCreateWorktreeClient,
  worktreePrimaryLabel,
  worktreeMoveDestination,
} from "./worktreeModel";

function makeEntry(overrides: Partial<WorktreeEntry> = {}): WorktreeEntry {
  const path = overrides.path ?? "/repos/wt-feat";
  return {
    path,
    rawPath: path,
    canonicalPath: path,
    gitDir: "/repos/main/.git/worktrees/wt-feat",
    commonDir: "/repos/main/.git",
    isMain: false,
    isCurrent: false,
    isBare: false,
    isLinked: true,
    isOpenInTine: false,
    headOid: "1111111222222233333333444444445555555566",
    shortOid: "1111111",
    headBranch: "feat/demo",
    branchRef: "refs/heads/feat/demo",
    isDetached: false,
    isUnborn: false,
    isLocked: false,
    lockReason: null,
    isPrunable: false,
    pruneReason: null,
    isMissing: false,
    isInaccessible: false,
    isCorrupt: false,
    hasStaged: false,
    hasUnstaged: false,
    hasUntracked: false,
    hasConflicts: false,
    isDirty: false,
    stagedCount: 0,
    unstagedCount: 0,
    untrackedCount: 0,
    conflictCount: 0,
    operationInProgress: null,
    unavailableReason: null,
    hasInvalidUtf8: false,
    unknownFields: [],
    flags: {
      main: false,
      current: false,
      bare: false,
      linked: true,
      detached: false,
      unborn: false,
      locked: false,
      prunable: false,
      missing: false,
      inaccessible: false,
      corrupt: false,
      dirty: false,
      staged: false,
      unstaged: false,
      untracked: false,
      conflicted: false,
      operationInProgress: false,
      unavailable: false,
    },
    actions: {
      openInTab: { enabled: true, reason: null },
      lock: { enabled: true, reason: null },
      unlock: { enabled: false, reason: "Not locked" },
      moveWorktree: { enabled: true, reason: null },
      remove: { enabled: true, reason: null },
      prune: { enabled: false, reason: "Not prunable" },
    },
    ...overrides,
  };
}

function makeOpened(repoId: string, rootPath: string): OpenedRepo {
  return {
    repoId,
    info: {
      rootPath,
      gitDir: `${rootPath}/.git`,
      commonDir: "/repos/main/.git",
      workdir: rootPath,
      name: "wt",
      isBare: false,
      headBranch: "main",
      headOid: null,
      isDetached: false,
      state: "clean",
    },
    refs: [],
  };
}

describe("worktreeModel", () => {
  it("combines worktree badges and formats labels and tooltips", () => {
    const main = makeEntry({
      path: "/repos/main",
      isMain: true,
      isLinked: false,
      isCurrent: true,
      headBranch: "main",
      isDirty: true,
      unstagedCount: 2,
      isLocked: true,
      lockReason: "usb drive",
    });
    const keys = buildWorktreeBadges(main).map((b) => b.key);
    expect(keys).toContain("main");
    expect(keys).toContain("current");
    expect(keys).toContain("locked");
    expect(keys).toContain("dirty");
    expect(keys).not.toContain("clean");

    const tooltip = buildWorktreeTooltip(main);
    expect(tooltip).toContain("/repos/main");
    expect(tooltip).toContain("Locked: usb drive");
    expect(tooltip).toContain("2 unstaged");

    expect(
      worktreePrimaryLabel(makeEntry({ isBare: true, headBranch: null })),
    ).toBe("(bare)");
    expect(
      worktreePrimaryLabel(
        makeEntry({ isDetached: true, headBranch: null, headOid: "abcdef123456" }),
      ),
    ).toBe("Detached @ abcdef1");
    expect(
      worktreePrimaryLabel(makeEntry({ isUnborn: true, headBranch: null, headOid: null })),
    ).toBe("unborn");
  });

  it("builds branch occupancy map with and without excluding current worktree", () => {
    const current = makeEntry({
      path: "/repos/main",
      isMain: true,
      isCurrent: true,
      headBranch: "main",
    });
    const other = makeEntry({
      path: "/repos/wt-side",
      headBranch: "feature/side",
    });
    const corrupt = makeEntry({
      path: "/repos/wt-bad",
      headBranch: "bad-br",
      isCorrupt: true,
    });

    const all = buildBranchOccupancyMap([current, other, corrupt]);
    expect(all.get("main")?.path).toBe("/repos/main");
    expect(all.get("feature/side")?.path).toBe("/repos/wt-side");
    expect(all.has("bad-br")).toBe(false);

    const elsewhere = buildBranchOccupancyMap([current, other, corrupt], {
      excludeCurrent: true,
    });
    expect(elsewhere.has("main")).toBe(false);
    expect(elsewhere.get("feature/side")?.path).toBe("/repos/wt-side");
  });

  it("validates create worktree forms across all modes", () => {
    const wts = [
      makeEntry({ path: "/repos/main", headBranch: "main" }),
      makeEntry({ path: "/repos/wt-a", headBranch: "feat/a" }),
    ];
    const branches = ["main", "feat/a", "feat/free"];

    expect(
      validateCreateWorktreeClient(
        {
          mode: "existingBranch",
          targetPath: "/repos/wt-free",
          branchName: "feat/free",
          startPoint: "",
        },
        branches,
        wts,
      ),
    ).toEqual([]);

    expect(
      validateCreateWorktreeClient(
        {
          mode: "existingBranch",
          targetPath: "/repos/wt-dup",
          branchName: "feat/a",
          startPoint: "",
        },
        branches,
        wts,
      )[0],
    ).toContain("already checked out");

    expect(
      validateCreateWorktreeClient(
        {
          mode: "newBranch",
          targetPath: "relative/path",
          branchName: "main",
          startPoint: "HEAD",
        },
        branches,
        wts,
      ),
    ).toEqual([
      "Target path must be an absolute path.",
      "Local branch 'main' already exists.",
    ]);

    expect(
      validateCreateWorktreeClient(
        {
          mode: "trackRemoteBranch",
          targetPath: "/repos/wt-a/",
          branchName: "-bad",
          startPoint: "origin/topic",
        },
        branches,
        wts,
      ),
    ).toEqual([
      "Target path is already used by an existing worktree.",
      "Branch name cannot start with '-'.",
    ]);

    expect(
      validateCreateWorktreeClient(
        {
          mode: "detached",
          targetPath: "/repos/wt-det",
          branchName: "",
          startPoint: "HEAD",
        },
        branches,
        wts,
      ),
    ).toEqual([]);
  });

  it("matches open tabs, counts stale entries, and guards stale async responses", () => {
    const open = [
      makeOpened("r1", "/repos/main"),
      makeOpened("r2", "/repos/wt-feat/"),
    ];
    const wt = makeEntry({ path: "/repos/wt-feat" });
    expect(resolveWorktreeOpenTab(wt, open)?.repoId).toBe("r2");
    expect(
      resolveWorktreeOpenTab(makeEntry({ path: "/repos/closed" }), open),
    ).toBeNull();

    expect(
      countPrunableOrMissing([
        wt,
        makeEntry({ isMissing: true }),
        makeEntry({ isPrunable: true }),
        makeEntry({ isCorrupt: true }),
      ]),
    ).toBe(3);

    expect(isRepoStillActiveForAsync("r2", 5, 5, open)).toBe(true);
    expect(isRepoStillActiveForAsync("r2", 4, 5, open)).toBe(false);
    expect(isRepoStillActiveForAsync("closed", 5, 5, open)).toBe(false);
  });
});

it("appends the worktree folder to the selected destination parent", () => {
  expect(worktreeMoveDestination("/repos/", "/src/中文 space")).toBe("/repos/中文 space");
  expect(worktreeMoveDestination("/", "/src/demo")).toBe("/demo");
  expect(worktreeMoveDestination("D:\\", "C:\\src\\demo")).toBe("D:\\demo");
  expect(worktreeMoveDestination("\\\\share\\repos", "C:/src/demo")).toBe("\\\\share\\repos\\demo");
});
