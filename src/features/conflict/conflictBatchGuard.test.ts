import { beforeEach, describe, expect, it } from "vitest";
import {
  guardConflictLeaveMany,
  useConflictGuardStore,
} from "./conflictGuard";

beforeEach(() => {
  useConflictGuardStore.setState({ dirty: {}, pendingLeave: null });
});

describe("batch unsaved conflict protection", () => {
  it("pre-checks every repository before closing a group of tabs", () => {
    const store = useConflictGuardStore.getState();
    store.setDirty("repo-a", "a.txt", true);
    store.setDirty("repo-b", "b.txt", true);
    let closed: string[] = [];
    const proceeded = guardConflictLeaveMany(
      ["repo-a", "repo-c", "repo-b"],
      "Close other repository tabs",
      () => {
        closed = ["repo-a", "repo-c", "repo-b"];
      },
    );
    expect(proceeded).toBe(false);
    expect(closed).toEqual([]);
    const pending = useConflictGuardStore.getState().pendingLeave!;
    expect(pending.entries).toEqual([
      { repoId: "repo-a", path: "a.txt" },
      { repoId: "repo-b", path: "b.txt" },
    ]);
    expect(pending.purpose).toBe("Close other repository tabs");
  });

  it("cancelling a batch leave closes nothing and preserves both dirty entries", () => {
    const store = useConflictGuardStore.getState();
    store.setDirty("repo-a", "a.txt", true);
    store.setDirty("repo-b", "b.txt", true);
    let proceeded = false;
    let cancelled = false;
    const result = guardConflictLeaveMany(
      ["repo-a", "repo-b"],
      "Close tabs to the right",
      () => {
        proceeded = true;
      },
      () => {
        cancelled = true;
      },
    );
    expect(result).toBe(false);
    useConflictGuardStore.getState().cancelLeave();
    expect(proceeded).toBe(false);
    expect(cancelled).toBe(true);
    expect(useConflictGuardStore.getState().dirty["repo-a"]).toEqual({
      path: "a.txt",
    });
    expect(useConflictGuardStore.getState().dirty["repo-b"]).toEqual({
      path: "b.txt",
    });
  });

  it("confirms once and leaves dirty cleanup to editor unmount", () => {
    const store = useConflictGuardStore.getState();
    store.setDirty("repo-a", "a.txt", true);
    let proceeded = 0;
    guardConflictLeaveMany(["repo-a", "repo-b"], "Close repository tabs", () => {
      proceeded += 1;
    });
    useConflictGuardStore.getState().confirmLeave();
    expect(proceeded).toBe(1);
    expect(useConflictGuardStore.getState().pendingLeave).toBeNull();
    // The store keeps the dirty flag until the editor cleanup clears it; a
    // failed close therefore cannot silently drop the unsaved edit.
    expect(useConflictGuardStore.getState().dirty["repo-a"]).toBeDefined();
    useConflictGuardStore.getState().setDirty("repo-a", "a.txt", false);
    expect(useConflictGuardStore.getState().dirty["repo-a"]).toBeUndefined();
  });

  it("does not block repositories without unsaved edits", () => {
    useConflictGuardStore.getState().setDirty("repo-a", "a.txt", true);
    let proceeded = false;
    expect(
      guardConflictLeaveMany(["repo-b", "repo-c"], "Close other tabs", () => {
        proceeded = true;
      }),
    ).toBe(true);
    expect(proceeded).toBe(true);
    expect(useConflictGuardStore.getState().pendingLeave).toBeNull();
  });
});
