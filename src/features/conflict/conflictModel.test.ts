import { beforeEach, describe, expect, it } from "vitest";
import type { ConflictFile } from "@/lib/types";
import {
  buildConflictModel,
  computeProgress,
  isStaleSnapshotError,
  isUnresolvedConflictsError,
  needsUnresolvedConfirmation,
  resolutionAvailability,
  unresolvedConfirmationMessage,
  type ConflictProgress,
} from "./conflictModel";
import { useConflictGuardStore } from "./conflictGuard";

function fileOf(overrides: Partial<ConflictFile> = {}): ConflictFile {
  const stage = (present: boolean, mode = 0o100644): ConflictFile["base"] => ({
    present,
    oid: present ? "abc" : null,
    mode: present ? mode : null,
    size: present ? 10 : null,
    executable: mode === 0o100755,
  });
  return {
    path: "f.txt",
    conflictKind: "bothModified",
    contentKind: "text",
    canTextMerge: true,
    editable: true,
    isBinary: false,
    isLarge: false,
    sizeLimit: 2 * 1024 * 1024,
    lineLimit: 50000,
    unsupportedReason: null,
    base: stage(true),
    ours: stage(true),
    theirs: stage(true),
    worktree: {
      exists: true,
      kind: "file",
      isRegularFile: true,
      isSymlink: false,
      isDir: false,
      size: 10,
      executable: false,
      mode: 0o644,
      sha256: "sha",
    },
    snapshot: {
      repoIdentity: "repo",
      path: "f.txt",
      conflictKind: "bothModified",
      baseOid: "a",
      oursOid: "b",
      theirsOid: "c",
      baseMode: 0o100644,
      oursMode: 0o100644,
      theirsMode: 0o100644,
      worktreeExists: true,
      worktreeKind: "file",
      worktreeSha256: "sha",
      operationContext: "ctx",
      snapshotId: "snap",
    },
    sources: {
      operationKind: null,
      operationLabel: "Conflict resolution",
      interactive: false,
      progressCurrent: null,
      progressTotal: null,
      ours: { stage: 2, short: "Ours", title: "Ours", description: "d", present: true },
      theirs: { stage: 3, short: "Theirs", title: "Theirs", description: "d", present: true },
      note: "note",
    },
    markerSize: 7,
    worktreeEol: { style: "lf", lfCount: 1, crlfCount: 0, noNewlineCount: 0, endsWithNewline: true },
    bom: false,
    ...overrides,
  };
}

describe("conflict resolution availability", () => {
  it("hides absent versions and protects submodules/directories", () => {
    const normal = resolutionAvailability(fileOf());
    expect(normal).toEqual({
      canUseOurs: true,
      canUseTheirs: true,
      canKeepWorktree: true,
      canDelete: true,
    });

    const duplicated = fileOf({
      conflictKind: "deletedByThem",
      theirs: { present: false, oid: null, mode: null, size: null, executable: false },
    });
    expect(resolutionAvailability(duplicated).canUseTheirs).toBe(false);
    expect(resolutionAvailability(duplicated).canUseOurs).toBe(true);

    const deletedByUs = fileOf({
      conflictKind: "deletedByUs",
      ours: { present: false, oid: null, mode: null, size: null, executable: false },
      worktree: { ...fileOf().worktree, exists: false, kind: "missing" },
    });
    expect(resolutionAvailability(deletedByUs)).toMatchObject({
      canUseOurs: false,
      canUseTheirs: true,
      canKeepWorktree: false,
      canDelete: true,
    });

    const special = fileOf({ contentKind: "special" });
    expect(Object.values(resolutionAvailability(special)).every((enabled) => !enabled)).toBe(true);

    const submodule = fileOf({
      conflictKind: "bothModified",
      ours: { ...fileOf().ours, mode: 0o160000 },
      worktree: { ...fileOf().worktree, isDir: true, kind: "directory" },
    });
    expect(resolutionAvailability(submodule)).toEqual({
      canUseOurs: false,
      canUseTheirs: false,
      canKeepWorktree: false,
      canDelete: false,
    });
  });

  it("classifies stale snapshot and unresolved error codes", () => {
    expect(isStaleSnapshotError({ code: "staleSnapshot" })).toBe(true);
    expect(isStaleSnapshotError({ code: "conflict" })).toBe(false);
    expect(isUnresolvedConflictsError({ code: "unresolvedConflicts" })).toBe(true);
    expect(isUnresolvedConflictsError(null)).toBe(false);
  });
});

describe("unresolved conflict completion protection", () => {
  const progress = (remaining: number, manual = false): ConflictProgress => ({
    total: 3,
    mapped: manual ? 0 : 3,
    resolved: manual ? 0 : 3 - remaining,
    remaining,
    assumedResolved: 0,
    manualMapping: manual,
    allResolved: !manual && remaining === 0,
  });

  it("requires confirmation while blocks or mapping remain unresolved", () => {
    expect(needsUnresolvedConfirmation("worktree", progress(2))).toBe(true);
    expect(needsUnresolvedConfirmation("worktree", progress(0))).toBe(false);
    expect(needsUnresolvedConfirmation("manual", progress(3, true))).toBe(true);
    expect(unresolvedConfirmationMessage("worktree", 3, progress(2))).toContain("2 conflict");
    expect(unresolvedConfirmationMessage("manual", 2, progress(2, true))).toContain(
      "mapping is unavailable",
    );
  });

  it("recognizes only mapped blocks in progress and keeps assumed-resolved progress", () => {
    const doc = {
      resultText: "a\n",
      resultLineCount: 1,
      mapping: "worktree",
      file: fileOf(),
      base: null,
      ours: { text: "", lineCount: 0, bytes: 0, eol: fileOf().worktreeEol, bom: false },
      theirs: { text: "", lineCount: 0, bytes: 0, eol: fileOf().worktreeEol, bom: false },
      worktreeText: "a\n",
      eol: fileOf().worktreeEol,
      bom: false,
      notices: [],
      blocks: [
        {
          id: "b1",
          index: 0,
          baseRange: null,
          oursRange: { start: 0, end: 0 },
          theirsRange: { start: 0, end: 0 },
          baseText: null,
          oursText: "",
          theirsText: "",
          resultRange: null,
          assumedResolved: true,
        },
        {
          id: "b2",
          index: 1,
          baseRange: null,
          oursRange: { start: 0, end: 0 },
          theirsRange: { start: 0, end: 0 },
          baseText: null,
          oursText: "",
          theirsText: "",
          resultRange: { start: 0, end: 1 },
          assumedResolved: false,
        },
      ],
    } as unknown as Parameters<typeof buildConflictModel>[0];
    const model = buildConflictModel(doc);
    expect(model.mappedBlockIds).toEqual(["b2"]);
    expect(computeProgress(model, {})).toMatchObject({
      total: 2,
      mapped: 1,
      resolved: 1,
      remaining: 1,
      assumedResolved: 1,
    });
    expect(computeProgress(model, { b2: "resolved" })).toMatchObject({
      resolved: 2,
      remaining: 0,
      allResolved: true,
    });
  });
});

describe("conflict unsaved guard store", () => {
  beforeEach(() => {
    useConflictGuardStore.setState({ dirty: {}, pendingLeave: null });
  });

  it("isolates dirty state per repository and confirms only the dirty repository", () => {
    const store = useConflictGuardStore.getState();
    store.setDirty("repo-a", "a.txt", true);
    store.setDirty("repo-b", "b.txt", true);
    let proceededA = false;
    let proceededB = false;
    expect(
      store.requestLeave("repo-a", "Switch repository", () => {
        proceededA = true;
        store.setDirty("repo-a", "a.txt", false);
      }),
    ).toBe(false);
    expect(proceededA).toBe(false);
    expect(useConflictGuardStore.getState().pendingLeave).toMatchObject({
      repoId: "repo-a",
      path: "a.txt",
      purpose: "Switch repository",
    });
    // A clean/other repository is not blocked by repo-a's pending state.
    expect(
      useConflictGuardStore
        .getState()
        .requestLeave("repo-c", "Switch repository", () => {
          proceededB = true;
        }),
    ).toBe(true);
    expect(proceededB).toBe(true);
    // The editor clears its own dirty flag when navigation unmounts it.
    useConflictGuardStore.getState().confirmLeave();
    expect(proceededA).toBe(true);
    expect(useConflictGuardStore.getState().pendingLeave).toBeNull();
    expect(useConflictGuardStore.getState().dirty["repo-a"]).toBeUndefined();
    expect(useConflictGuardStore.getState().dirty["repo-b"]).toEqual({
      path: "b.txt",
    });
    // Clearing repo-b does not affect others.
    useConflictGuardStore.getState().clearRepo("repo-b");
    expect(useConflictGuardStore.getState().dirty["repo-b"]).toBeUndefined();
  });

  it("still protects the mounted editor after a failed repository switch", () => {
    const store = useConflictGuardStore.getState();
    store.setDirty("repo-a", "conflict.txt", true);
    let attempts = 0;
    store.requestLeave("repo-a", "Open another repository", () => { attempts++; });
    store.confirmLeave();
    store.confirmLeave();
    expect(attempts).toBe(1);
    expect(store.requestLeave("repo-a", "Close tab", () => { attempts++; })).toBe(false);
    expect(attempts).toBe(1);
  });

  it("cancelling leave keeps the dirty state and skips the action", () => {
    const store = useConflictGuardStore.getState();
    store.setDirty("repo-a", "a.txt", true);
    let proceeded = false;
    expect(
      store.requestLeave("repo-a", "Close tab", () => {
        proceeded = true;
      }),
    ).toBe(false);
    useConflictGuardStore.getState().cancelLeave();
    expect(proceeded).toBe(false);
    expect(useConflictGuardStore.getState().pendingLeave).toBeNull();
    expect(useConflictGuardStore.getState().dirty["repo-a"]).toEqual({
      path: "a.txt",
    });
  });
});
