import { beforeEach, describe, expect, it } from "vitest";
import type {
  BlameOptions,
  BlameResult,
  FileHistoryEntry,
  FileHistoryPage,
  HistoricalFileContent,
} from "@/lib/types";
import {
  DEFAULT_BLAME_OPTIONS,
  blameQueryKey,
  buildBlameRows,
  buildPreviousBlameRequest,
  createHistoryWorkspace,
  describeBlameStatus,
  describeDiffComparison,
  describeHistoricalFile,
  fileHistoryQueryKey,
  historicalDiffQueryKey,
  historicalFileQueryKey,
  historyEntryMatches,
  historyEntryPathLabel,
  mergeHistoryPages,
  previousBlameAvailability,
  resolveChangesBlameAccess,
  resolveChangesHistoryAccess,
  resolveCommitBlameAccess,
  resolveCommitHistoryAccess,
  shouldApplyAsyncResult,
  type HistorySourceContext,
  type OpenHistoryInput,
} from "./historyModel";
import { useHistoryStore } from "./historyStore";

function historyEntry(overrides: Partial<FileHistoryEntry> = {}): FileHistoryEntry {
  return {
    oid: "1111111111111111111111111111111111111111",
    shortOid: "1111111",
    parents: [],
    authorName: "Alice",
    authorEmail: "alice@example.com",
    authorTime: 1700000000,
    commitTime: 1700000000,
    subject: "edit file",
    path: "src/a.ts",
    origPath: null,
    status: "modified",
    additions: 3,
    deletions: 1,
    isBinary: false,
    fileExists: true,
    ...overrides,
  };
}

const source: HistorySourceContext = {
  repoId: "repo-a",
  view: "graph",
  selectedCommitOid: "1111111111111111111111111111111111111111",
  selectedFile: "src/a.ts",
  diffViewMode: "unified",
};

function openInput(overrides: Partial<OpenHistoryInput> = {}): OpenHistoryInput {
  return {
    repoId: "repo-a",
    source,
    displayPath: "src/a.ts",
    historyPath: "src/a.ts",
    start: { kind: "head", oid: "1111111111111111111111111111111111111111" },
    fromHead: true,
    worktreeDirty: false,
    renameNotice: null,
    initialTab: "changes",
    ...overrides,
  };
}

beforeEach(() => {
  useHistoryStore.getState().clear();
});

describe("file history access", () => {
  it("enables committed tracked files and explains untracked/new files", () => {
    const modified = resolveChangesHistoryAccess(
      {
        path: "src/a.ts",
        origPath: null,
        indexStatus: "unmodified",
        worktreeStatus: "modified",
      },
      "unstaged",
      true,
    );
    expect(modified.enabled).toBe(true);
    expect(modified.queryPath).toBe("src/a.ts");
    expect(modified.worktreeDirty).toBe(true);

    const untracked = resolveChangesHistoryAccess(
      {
        path: "new.txt",
        origPath: null,
        indexStatus: "untracked",
        worktreeStatus: "untracked",
      },
      "untracked",
      true,
    );
    expect(untracked.enabled).toBe(false);
    expect(untracked.reason).toMatch(/Untracked/);

    const stagedAdded = resolveChangesHistoryAccess(
      {
        path: "new.txt",
        origPath: null,
        indexStatus: "added",
        worktreeStatus: "modified",
      },
      "staged",
      true,
    );
    expect(stagedAdded.enabled).toBe(false);
    expect(stagedAdded.reason).toMatch(/newly staged/);

    const noHead = resolveChangesHistoryAccess(
      {
        path: "src/a.ts",
        origPath: null,
        indexStatus: "unmodified",
        worktreeStatus: "modified",
      },
      "unstaged",
      false,
    );
    expect(noHead.enabled).toBe(false);
    expect(noHead.reason).toMatch(/no commits/);
  });

  it("maps staged and worktree renames back to the HEAD path", () => {
    const stagedRename = resolveChangesHistoryAccess(
      {
        path: "src/renamed.ts",
        origPath: "src/original.ts",
        indexStatus: "renamed",
        worktreeStatus: "unmodified",
      },
      "staged",
      true,
    );
    expect(stagedRename.enabled).toBe(true);
    expect(stagedRename.queryPath).toBe("src/original.ts");
    expect(stagedRename.displayPath).toBe("src/renamed.ts");
    expect(stagedRename.renameNotice).toContain("src/original.ts");

    const unstagedRename = resolveChangesHistoryAccess(
      {
        path: "src/renamed.ts",
        origPath: "src/original.ts",
        indexStatus: "unmodified",
        worktreeStatus: "renamed",
      },
      "unstaged",
      true,
    );
    expect(unstagedRename.enabled).toBe(true);
    expect(unstagedRename.queryPath).toBe("src/original.ts");
  });

  it("handles deleted files, blame availability and commit detail files", () => {
    const deleted = resolveChangesHistoryAccess(
      {
        path: "src/deleted.ts",
        origPath: null,
        indexStatus: "unmodified",
        worktreeStatus: "deleted",
      },
      "unstaged",
      true,
    );
    expect(deleted.enabled).toBe(true);
    expect(deleted.queryPath).toBe("src/deleted.ts");
    expect(deleted.renameNotice).toMatch(/Deleted/);

    const untrackedBlame = resolveChangesBlameAccess(
      {
        path: "new.txt",
        origPath: null,
        indexStatus: "untracked",
        worktreeStatus: "untracked",
      },
      "untracked",
      true,
    );
    expect(untrackedBlame.enabled).toBe(false);
    expect(untrackedBlame.reason).toMatch(/Untracked/);

    const stagedAddedBlame = resolveChangesBlameAccess(
      {
        path: "new.txt",
        origPath: null,
        indexStatus: "added",
        worktreeStatus: "unmodified",
      },
      "staged",
      true,
    );
    expect(stagedAddedBlame.enabled).toBe(false);

    const deletedCommitHistory = resolveCommitHistoryAccess(
      { path: "src/deleted.ts", origPath: null, status: "deleted" },
      "abc123",
    );
    expect(deletedCommitHistory.enabled).toBe(true);
    expect(deletedCommitHistory.queryPath).toBe("src/deleted.ts");

    const deletedCommitBlame = resolveCommitBlameAccess({
      path: "src/deleted.ts",
      status: "deleted",
    });
    expect(deletedCommitBlame.enabled).toBe(false);
    expect(deletedCommitBlame.reason).toMatch(/deleted/);

    const addedCommitBlame = resolveCommitBlameAccess({
      path: "src/new.ts",
      status: "added",
    });
    expect(addedCommitBlame.enabled).toBe(true);
  });
});

describe("file history entries, paging and rename paths", () => {
  it("formats rename paths and matches selected entries by oid and path", () => {
    const renamed = historyEntry({
      path: "src/lib/helper.ts",
      origPath: "src/a.ts",
      status: "renamed",
    });
    expect(historyEntryPathLabel(renamed)).toBe("src/a.ts → src/lib/helper.ts");
    expect(historyEntryPathLabel(historyEntry())).toBe("src/a.ts");
    expect(historyEntryMatches(renamed, renamed.oid, renamed.path)).toBe(true);
    expect(historyEntryMatches(renamed, renamed.oid, "src/a.ts")).toBe(false);
  });

  it("merges pages in order without duplicates and keeps rename entries intact", () => {
    const a = historyEntry({ oid: "a".repeat(40), path: "new.ts", origPath: "old.ts", status: "renamed" });
    const b = historyEntry({ oid: "b".repeat(40), path: "old.ts" });
    const page1: FileHistoryPage = {
      sessionId: "s1",
      entries: [a, b],
      nextCursor: "s1:2",
      hasMore: true,
      start: { oid: "c".repeat(40), shortOid: "ccccccc", path: "new.ts", fromHead: true },
    };
    const page2: FileHistoryPage = {
      sessionId: "s1",
      entries: [b, historyEntry({ oid: "c".repeat(40), path: "old.ts", status: "added" })],
      nextCursor: null,
      hasMore: false,
      start: page1.start,
    };
    const merged = mergeHistoryPages([page1, page2]);
    expect(merged.map((entry) => entry.oid)).toEqual([
      "a".repeat(40),
      "b".repeat(40),
      "c".repeat(40),
    ]);
    expect(merged[0].origPath).toBe("old.ts");
    expect(merged[2].path).toBe("old.ts");
    expect(mergeHistoryPages([])).toEqual([]);
  });

  it("isolates query keys by repository, start revision, path and options", () => {
    const startA = { kind: "commit" as const, oid: "a".repeat(40) };
    const startB = { kind: "commit" as const, oid: "b".repeat(40) };
    expect(fileHistoryQueryKey("repo-a", "ws1", startA, "a.ts")).not.toEqual(
      fileHistoryQueryKey("repo-b", "ws1", startA, "a.ts"),
    );
    expect(fileHistoryQueryKey("repo-a", "ws1", startA, "a.ts")).not.toEqual(
      fileHistoryQueryKey("repo-a", "ws1", startB, "a.ts"),
    );
    expect(fileHistoryQueryKey("repo-a", "ws1", startA, "a.ts")).not.toEqual(
      fileHistoryQueryKey("repo-a", "ws1", startA, "b.ts"),
    );
    expect(fileHistoryQueryKey("repo-a", "ws1", startA, "a.ts")).not.toEqual(
      fileHistoryQueryKey("repo-a", "ws1", { ...startA, kind: "head" }, "a.ts"),
    );

    const optsA: BlameOptions = { ...DEFAULT_BLAME_OPTIONS };
    const optsB: BlameOptions = { ...optsA, ignoreWhitespace: true };
    expect(
      blameQueryKey("repo-a", { mode: "commit", oid: "a".repeat(40), path: "a.ts" }, optsA, false, null),
    ).not.toEqual(
      blameQueryKey("repo-a", { mode: "commit", oid: "a".repeat(40), path: "a.ts" }, optsB, false, null),
    );
    expect(
      blameQueryKey("repo-a", { mode: "worktree", path: "a.ts" }, optsA, false, "head-a"),
    ).not.toEqual(
      blameQueryKey("repo-a", { mode: "worktree", path: "a.ts" }, optsA, false, "head-b"),
    );
    expect(
      blameQueryKey("repo-a", { mode: "worktree", path: "a.ts" }, optsA, false, "head-a"),
    ).not.toEqual(
      blameQueryKey("repo-a", { mode: "worktree", path: "b.ts" }, optsA, false, "head-a"),
    );
    expect(
      historicalFileQueryKey("repo-a", "a".repeat(40), "a.ts", false),
    ).not.toEqual(
      historicalFileQueryKey("repo-a", "a".repeat(40), "a.ts", true),
    );
    const diffBase = {
      oid: "a".repeat(40),
      path: "new.ts",
      oldPath: "old.ts",
      parentIndex: 1,
      forceLarge: false,
    };
    expect(historicalDiffQueryKey("repo-a", diffBase)).not.toEqual(
      historicalDiffQueryKey("repo-a", { ...diffBase, oldPath: "other.ts" }),
    );
    expect(historicalDiffQueryKey("repo-a", diffBase)).not.toEqual(
      historicalDiffQueryKey("repo-a", { ...diffBase, parentIndex: 2 }),
    );
    expect(historicalDiffQueryKey("repo-a", diffBase)).not.toEqual(
      historicalDiffQueryKey("repo-b", diffBase),
    );
  });

  it("discards stale async responses by sequence, repo and key", () => {
    const token = { seq: 2, repoId: "repo-a", key: "commit:a:a.ts" };
    expect(shouldApplyAsyncResult(token, { ...token })).toBe(true);
    expect(shouldApplyAsyncResult(token, { ...token, seq: 3 })).toBe(false);
    expect(shouldApplyAsyncResult(token, { ...token, repoId: "repo-b" })).toBe(false);
    expect(shouldApplyAsyncResult(token, { ...token, key: "commit:b:b.ts" })).toBe(false);
  });
});

describe("navigation state and repository isolation", () => {
  it("records source context, restores selection/scroll/tabs after suspend", () => {
    const store = useHistoryStore.getState();
    const ws = store.open(
      openInput({
        displayPath: "src/renamed.ts",
        historyPath: "src/original.ts",
        renameNotice: "Tracking src/original.ts at HEAD",
        worktreeDirty: true,
        start: { kind: "commit", oid: "c".repeat(40) },
        fromHead: false,
      }),
    );
    expect(ws.source).toEqual(source);
    expect(ws.historyPath).toBe("src/original.ts");
    expect(ws.renameNotice).toContain("src/original.ts");
    expect(ws.fromHead).toBe(false);

    useHistoryStore.getState().selectEntry("repo-a", ws.id, {
      oid: "a".repeat(40),
      path: "src/renamed.ts",
    });
    useHistoryStore.getState().patch("repo-a", ws.id, {
      activeTab: "blame",
      historyScrollTop: 420,
      blameTrail: [
        {
          target: { mode: "commit", oid: "b".repeat(40), path: "old.ts" },
          selectedLine: 7,
          scrollTop: 120,
          label: "commit b",
        },
      ],
      blameSelectedLine: 7,
      blameNotice: "approx",
      fileForceLarge: true,
    });
    const before = useHistoryStore.getState().workspace!;
    expect(before.source.selectedCommitOid).toBe(
      "1111111111111111111111111111111111111111",
    );
    expect(before.activeTab).toBe("blame");
    expect(before.historyScrollTop).toBe(420);
    expect(before.fileForceLarge).toBe(true);

    expect(useHistoryStore.getState().suspendForCommit("repo-a")).toBe(true);
    expect(useHistoryStore.getState().workspace).toBeNull();
    expect(useHistoryStore.getState().suspended?.id).toBe(ws.id);
    expect(useHistoryStore.getState().resume("repo-b")).toBe(false);
    expect(useHistoryStore.getState().resume("repo-a")).toBe(true);
    const restored = useHistoryStore.getState().workspace!;
    expect(restored.id).toBe(ws.id);
    expect(restored.selectedEntryOid).toBe("a".repeat(40));
    expect(restored.activeTab).toBe("blame");
    expect(restored.historyScrollTop).toBe(420);
    expect(restored.blameTrail).toHaveLength(1);
    expect(restored.blameNotice).toBe("approx");
    expect(restored.fileForceLarge).toBe(true);
  });

  it("resets overrides and blame trajectory when selecting another entry", () => {
    const store = useHistoryStore.getState();
    const ws = store.open(
      openInput({
        initialTab: "blame",
        initialBlameTarget: { mode: "worktree", path: "src/a.ts" },
      }),
    );
    // Auto-selection preserves an explicit initial worktree blame target.
    useHistoryStore.getState().autoSelectEntry("repo-a", ws.id, {
      oid: "a".repeat(40),
      path: "src/a.ts",
    });
    expect(useHistoryStore.getState().workspace?.blameTarget).toEqual({
      mode: "worktree",
      path: "src/a.ts",
    });
    useHistoryStore.getState().patch("repo-a", ws.id, {
      changesOverride: { oid: "b".repeat(40), path: "old.ts", oldPath: null, parentIndex: null },
      fileOverride: { oid: "b".repeat(40), path: "old.ts" },
      blameTrail: [
        {
          target: { mode: "commit", oid: "b".repeat(40), path: "old.ts" },
          selectedLine: null,
          scrollTop: 0,
          label: "x",
        },
      ],
      blameNotice: "note",
      blameForceLarge: true,
    });
    useHistoryStore.getState().selectEntry("repo-a", ws.id, {
      oid: "c".repeat(40),
      path: "src/c.ts",
    });
    const selected = useHistoryStore.getState().workspace!;
    expect(selected.selectedEntryOid).toBe("c".repeat(40));
    expect(selected.blameTarget).toEqual({
      mode: "commit",
      oid: "c".repeat(40),
      path: "src/c.ts",
    });
    expect(selected.blameTrail).toEqual([]);
    expect(selected.blameNotice).toBeNull();
    expect(selected.changesOverride).toBeNull();
    expect(selected.fileOverride).toBeNull();
    expect(selected.blameForceLarge).toBe(false);
  });

  it("ignores patches for other repositories and clears state on repo switch", () => {
    const store = useHistoryStore.getState();
    const ws = store.open(openInput());
    useHistoryStore.getState().patch("repo-b", ws.id, { activeTab: "blame" });
    expect(useHistoryStore.getState().workspace?.activeTab).toBe("changes");
    useHistoryStore.getState().patch("repo-a", "other-workspace", { activeTab: "blame" });
    expect(useHistoryStore.getState().workspace?.activeTab).toBe("changes");

    useHistoryStore.getState().suspendForCommit("repo-a");
    useHistoryStore.getState().clearExceptRepo("repo-b");
    expect(useHistoryStore.getState().workspace).toBeNull();
    expect(useHistoryStore.getState().suspended).toBeNull();

    const ws2 = useHistoryStore.getState().open(openInput());
    expect(ws2.repoId).toBe("repo-a");
    useHistoryStore.getState().resetForRepo("repo-a");
    expect(useHistoryStore.getState().workspace).toBeNull();
  });

  it("creates independent workspace snapshots with safe defaults", () => {
    const a = createHistoryWorkspace(openInput());
    const b = createHistoryWorkspace(openInput({ initialTab: "blame" }));
    expect(a.id).not.toBe(b.id);
    expect(a.activeTab).toBe("changes");
    expect(b.activeTab).toBe("blame");
    expect(a.blameOptions).toEqual(DEFAULT_BLAME_OPTIONS);
    expect(a.blameOptions).not.toBe(DEFAULT_BLAME_OPTIONS);
    expect(a.blameTarget).toBeNull();
    expect(a.sessionId).toBeNull();
  });
});

describe("blame grouping, previous revision and status degradation", () => {
  const oidA = "a".repeat(40);
  const oidB = "b".repeat(40);
  const commitA = {
    oid: oidA,
    shortOid: "aaaaaaa",
    authorName: "Alice",
    authorEmail: "alice@example.com",
    authorTime: 1700000000,
    authorTz: "+0000",
    committerName: "Alice",
    committerEmail: "alice@example.com",
    commitTime: 1700000000,
    committerTz: "+0000",
    summary: "first",
  };
  const commitB = {
    ...commitA,
    oid: oidB,
    shortOid: "bbbbbbb",
    authorName: "Bob",
    authorEmail: "bob@example.com",
    summary: "second",
  };
  const baseResult = (): BlameResult => ({
    scope: "commit",
    oid: oidB,
    headOid: null,
    path: "src/a.ts",
    options: { ...DEFAULT_BLAME_OPTIONS },
    status: "ok",
    reason: null,
    isBinary: false,
    isLarge: false,
    sizeBytes: 100,
    lineCount: 4,
    canForceLarge: false,
    commits: [commitA, commitB],
    groups: [
      { commitIndex: 0, path: "src/a.ts", previous: null, boundary: true },
      { commitIndex: 1, path: "src/a.ts", previous: { oid: oidA, path: "src/a.ts" }, boundary: false },
      { commitIndex: 0, path: "src/a.ts", previous: null, boundary: true },
    ],
    lines: [
      { finalLineNo: 1, originalLineNo: 1, groupIndex: 0, content: "alice line", eol: "\n" },
      { finalLineNo: 2, originalLineNo: 1, groupIndex: 1, content: "bob line", eol: "\n" },
      { finalLineNo: 3, originalLineNo: 2, groupIndex: 1, content: "", eol: "\n" },
      { finalLineNo: 4, originalLineNo: 2, groupIndex: 2, content: "alice again", eol: "" },
    ],
    uncommittedLines: 0,
    fallback: null,
  });

  it("groups contiguous lines by commit while showing continuation metadata compactly", () => {
    const rows = buildBlameRows(baseResult());
    expect(rows).toHaveLength(4);
    expect(rows[0].isGroupStart).toBe(true);
    expect(rows[0].authorLabel).toBe("Alice");
    expect(rows[0].dateLabel).toBe("2023-11-14");
    expect(rows[0].commitLabel).toBe("aaaaaaa");
    expect(rows[1].isGroupStart).toBe(true);
    expect(rows[2].isGroupStart).toBe(false);
    expect(rows[2].authorLabel).toBe("Bob");
    expect(rows[2].line.content).toBe("");
    expect(rows[2].commitLabel).toBe("bbbbbbb");
    expect(rows[1].isGroupEnd).toBe(false);
    expect(rows[2].isGroupEnd).toBe(true);
    expect(rows[3].isGroupStart).toBe(true);
    expect(rows[3].commitKey).toBe(oidA);
    expect(rows[0].index).toBe(0);
  });

  it("renders uncommitted rows without fake author, SHA or time", () => {
    const result = baseResult();
    result.lines.push({
      finalLineNo: 5,
      originalLineNo: 1,
      groupIndex: 3,
      content: "local only",
      eol: "\n",
    });
    result.groups.push({ commitIndex: null, path: "src/a.ts", previous: null, boundary: false });
    result.uncommittedLines = 1;
    const rows = buildBlameRows(result);
    const last = rows[4];
    expect(last.uncommitted).toBe(true);
    expect(last.commit).toBeNull();
    expect(last.commitKey).toBe("uncommitted");
    expect(last.authorLabel).toBe("");
    expect(last.dateLabel).toBe("");
    expect(last.commitLabel).toBe("uncommitted");
    expect(last.line.content).toBe("local only");
    expect(previousBlameAvailability(last)).toEqual({
      enabled: false,
      reason: "Uncommitted changes do not have a previous committed revision.",
    });
  });

  it("exposes Previous Revision only for mapped non-boundary lines", () => {
    const rows = buildBlameRows(baseResult());
    expect(previousBlameAvailability(rows[0])).toEqual({
      enabled: false,
      reason: "This line comes from the boundary commit (root or shallow history) and has no previous revision.",
    });
    expect(previousBlameAvailability(rows[1])).toEqual({ enabled: true, reason: null });
    expect(buildPreviousBlameRequest(rows[1])).toEqual({
      commitOid: oidB,
      previousOid: oidA,
      path: "src/a.ts",
      previousPath: "src/a.ts",
      originalLineNo: 1,
    });
    expect(buildPreviousBlameRequest(rows[0])).toBeNull();

    const noPrevious = buildBlameRows(baseResult());
    noPrevious[1].origin = {
      ...noPrevious[1].origin!,
      previous: null,
      boundary: false,
    };
    expect(previousBlameAvailability(noPrevious[1]).enabled).toBe(false);
    expect(previousBlameAvailability(noPrevious[1]).reason).toMatch(/did not record/);
    noPrevious[1].origin = {
      ...noPrevious[1].origin!,
      previous: { oid: "0".repeat(40), path: "src/a.ts" },
    };
    expect(previousBlameAvailability(noPrevious[1]).enabled).toBe(false);
  });

  it("explains large, binary, non-UTF-8 and deleted-file states with fallbacks", () => {
    const result = baseResult();
    const large = {
      ...result,
      status: "largeFile" as const,
      isLarge: true,
      canForceLarge: true,
      lines: [],
      reason: "over limit",
    };
    expect(describeBlameStatus(large)).toMatchObject({
      showLines: false,
      showForceLarge: true,
      title: "Large file protected",
    });
    const noForce = { ...large, canForceLarge: false, status: "outputTooLarge" as const };
    expect(describeBlameStatus(noForce).showForceLarge).toBe(false);
    expect(describeBlameStatus({ ...result, status: "binary", lines: [] }).showLines).toBe(false);
    expect(describeBlameStatus({ ...result, status: "nonUtf8", lines: [] }).title).toMatch(/Non-UTF-8/);
    const deleted = {
      ...result,
      status: "fileMissing" as const,
      lines: [],
      fallback: { oid: oidA, shortOid: "aaaaaaa", path: "src/a.ts", label: "parent" },
    };
    expect(describeBlameStatus(deleted).fallback?.oid).toBe(oidA);
    const worktreeMissing = {
      ...result,
      scope: "worktree" as const,
      status: "worktreeMissing" as const,
      fallback: { oid: oidA, shortOid: "aaaaaaa", path: "src/a.ts", label: "HEAD" },
    };
    expect(describeBlameStatus(worktreeMissing).fallback?.label).toBe("HEAD");
    const unsupported = { ...result, status: "unsupportedFile" as const };
    expect(describeBlameStatus(unsupported).title).toMatch(/cannot be blamed|File/);

    const baseFile: HistoricalFileContent = {
      oid: oidA,
      shortOid: "aaaaaaa",
      path: "src/a.ts",
      exists: true,
      kind: "text",
      sizeBytes: 10,
      lineCount: 1,
      isBinary: false,
      isLarge: false,
      isTruncated: false,
      canForceLarge: false,
      content: "hello\n",
      reason: null,
      fallback: null,
      executable: false,
      mode: 0o100644,
      objectOid: oidA,
      isLfsPointer: false,
      bom: false,
    };
    expect(describeHistoricalFile(baseFile).showText).toBe(true);
    expect(describeHistoricalFile({ ...baseFile, content: null, isLarge: true, canForceLarge: true, reason: "large" })).toMatchObject({
      showText: false,
      showForceLarge: true,
    });
    expect(describeHistoricalFile({ ...baseFile, content: null, kind: "binary", isBinary: true }).title).toBe("Binary file");
    expect(describeHistoricalFile({ ...baseFile, content: null, kind: "missing", exists: false, fallback: { oid: oidB, shortOid: "bbbbbbb", path: "src/a.ts", label: "parent" } }).fallback?.oid).toBe(oidB);
    expect(describeHistoricalFile({ ...baseFile, content: null, kind: "symlink", reason: "Symbolic link → x" }).showSymlink).toBe(false);
    expect(describeHistoricalFile({ ...baseFile, content: "target", kind: "symlink", reason: "Symbolic link → target" }).showSymlink).toBe(true);
    expect(describeHistoricalFile({ ...baseFile, content: "version https://git-lfs.github.com/spec/v1\n", isLfsPointer: true }).message).toMatch(/LFS/);
  });

  it("describes diff comparisons for root, normal and merge parents", () => {
    const mock = baseResult();
    const diff = {
      patchId: null,
      oldPath: null,
      newPath: "a.ts",
      status: "modified" as const,
      isBinary: false,
      isTruncated: false,
      totalBytes: 0,
      additions: 0,
      deletions: 0,
      hunks: [],
      rawHeaders: [],
    };
    expect(
      describeDiffComparison({
        oid: oidB,
        shortOid: "bbbbbbb",
        path: "a.ts",
        oldPath: null,
        status: "added",
        baseOid: null,
        baseShortOid: null,
        baseSubject: null,
        parentIndex: null,
        isMerge: false,
        parents: [],
        diff,
      }),
    ).toMatch(/Root commit/);
    expect(
      describeDiffComparison({
        oid: mock.oid!,
        shortOid: "bbbbbbb",
        path: "a.ts",
        oldPath: null,
        status: "modified",
        baseOid: oidA,
        baseShortOid: "aaaaaaa",
        baseSubject: "first",
        parentIndex: 2,
        isMerge: true,
        parents: [oidA, oidB],
        diff,
      }),
    ).toContain("Parent 2 aaaaaaa");
  });
});
