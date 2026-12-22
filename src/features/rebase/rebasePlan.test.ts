import { describe, expect, it } from "vitest";
import type { RebasePlanEntry, RepoOperationState } from "@/lib/types";
import {
  availableOperationActions,
  canContinueOperation,
  formatOperationProgress,
  moveEntry,
  pauseReasonText,
  planCounts,
  setEntryAction,
  validateRebasePlan,
} from "./rebasePlan";

const entries: RebasePlanEntry[] = [
  { oid: "a1", shortOid: "a1", subject: "first", action: "pick" },
  { oid: "b2", shortOid: "b2", subject: "second", action: "pick" },
  { oid: "c3", shortOid: "c3", subject: "third", action: "pick" },
];

describe("rebase plan editing", () => {
  it("reorders entries by drag/move operations without mutating input", () => {
    const moved = moveEntry(entries, 0, 2);
    expect(moved.map((entry) => entry.oid)).toEqual(["b2", "c3", "a1"]);
    expect(entries.map((entry) => entry.oid)).toEqual(["a1", "b2", "c3"]);
    expect(moveEntry(entries, 2, 0).map((entry) => entry.oid)).toEqual(["c3", "a1", "b2"]);
    // Out-of-range moves are no-ops.
    expect(moveEntry(entries, -1, 1).map((entry) => entry.oid)).toEqual(["a1", "b2", "c3"]);
    expect(moveEntry(entries, 1, 9).map((entry) => entry.oid)).toEqual(["a1", "b2", "c3"]);
  });

  it("updates a single commit action and counts all six operations", () => {
    let next = setEntryAction(entries, "b2", "reword");
    next = setEntryAction(next, "c3", "drop");
    expect(next[0].action).toBe("pick");
    expect(next[1].action).toBe("reword");
    expect(next[2].action).toBe("drop");
    const counts = planCounts(next);
    expect(counts).toMatchObject({ pick: 1, reword: 1, drop: 1, edit: 0, squash: 0, fixup: 0 });
  });

  it("validates first non-drop squash/fixup, all drop and empty plans", () => {
    const leadingSquash = setEntryAction(entries, "a1", "squash");
    expect(validateRebasePlan(leadingSquash)).toMatchObject({
      valid: false,
      errors: ["The first kept commit cannot be Squash or Fixup."],
    });
    const leadingDropThenSquash = [
      { ...entries[0], action: "drop" as const },
      { ...entries[1], action: "fixup" as const },
      { ...entries[2], action: "pick" as const },
    ];
    expect(validateRebasePlan(leadingDropThenSquash).valid).toBe(false);
    const allDropped = entries.map((entry) => ({ ...entry, action: "drop" as const }));
    expect(validateRebasePlan(allDropped).valid).toBe(false);
    expect(validateRebasePlan(allDropped).errors.join(" ")).toContain("At least one commit");
    expect(validateRebasePlan([]).valid).toBe(false);
  });

  it("accepts a valid reordered plan and warns about dropped commits", () => {
    const reordered = moveEntry(entries, 1, 0);
    const withActions = setEntryAction(setEntryAction(reordered, "b2", "reword"), "c3", "fixup");
    const result = validateRebasePlan(withActions);
    expect(result.valid).toBe(true);
    expect(result.warnings).toEqual([]);

    const withDrop = setEntryAction(entries, "a1", "drop");
    const dropResult = validateRebasePlan(withDrop);
    expect(dropResult.valid).toBe(true);
    expect(dropResult.droppedCount).toBe(1);
    expect(dropResult.warnings[0]).toContain("permanently removed");
  });
});

describe("operation status banner helpers", () => {
  const baseState: RepoOperationState = {
    kind: "rebase",
    interactive: true,
    pauseReason: "conflict",
    progressCurrent: 2,
    progressTotal: 5,
    stoppedOid: "abc",
    stoppedShortOid: "abc",
    stoppedSubject: "step",
    headBranch: "main",
    canContinue: true,
    canSkip: true,
    canAbort: true,
    conflictCount: 1,
  };

  it("formats rebase progress and operation labels", () => {
    expect(formatOperationProgress(baseState)).toBe("Interactive Rebasing 2/5");
    expect(formatOperationProgress({ ...baseState, kind: "cherryPick", interactive: false })).toBe(
      "Cherry-pick",
    );
  });

  it("hides unsupported buttons and blocks continue on conflicts", () => {
    expect(availableOperationActions(baseState)).toEqual({
      continue: true,
      skip: true,
      abort: true,
    });
    expect(
      availableOperationActions({
        ...baseState,
        kind: "merge",
        interactive: false,
        canSkip: false,
      }),
    ).toEqual({ continue: true, skip: false, abort: true });
    expect(canContinueOperation(baseState, 1)).toBe(false);
    expect(canContinueOperation({ ...baseState, conflictCount: 0 }, 0)).toBe(true);
    expect(canContinueOperation({ ...baseState, canContinue: false, conflictCount: 0 }, 0)).toBe(
      false,
    );
  });

  it("explains conflict and edit pauses", () => {
    expect(pauseReasonText(baseState, 1)).toContain("Resolve them");
    expect(pauseReasonText(baseState, 0)).toContain("resolved and staged");
    expect(
      pauseReasonText({ ...baseState, pauseReason: "edit", conflictCount: 0 }, 0),
    ).toContain("Amend the commit");
  });
});
