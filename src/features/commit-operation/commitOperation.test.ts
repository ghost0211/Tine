import { describe, expect, it } from "vitest";
import type {
  AppError,
  CommitOperationBlocker,
  CommitOperationPreview,
  CommitOperationRequest,
  CommitOperationResult,
  RepoOperationState,
} from "@/lib/types";
import {
  buildExecuteRequest,
  samePreviewDestination,
  buildPreviewRequest,
  canSubmitCommitOperation,
  classifyCommitOperationError,
  describeCommitOperationResult,
  effectiveCommitOperationBlockers,
  isEmptyResult,
  isPausedConflictResult,
  makeOperationTarget,
  operationKindLabel,
  sameOperationTarget,
  shouldAcceptPreviewResponse,
  shouldReportResultForCurrentRepo,
  SubmitGate,
  validateMainlineSelection,
  type OperationTarget,
} from "./commitOperation";
import {
  availableOperationActions,
  canContinueOperation,
  pauseReasonLabel,
  pauseReasonText,
} from "@/features/rebase/rebasePlan";

function previewOf(
  overrides: Partial<CommitOperationPreview> = {},
): CommitOperationPreview {
  return {
    repoIdentity: "/repos/one/.git",
    kind: "cherryPick",
    sourceOid: "1111111111111111111111111111111111111111",
    sourceShortOid: "1111111",
    sourceSubject: "Add feature",
    sourceBody: "",
    sourceAuthorName: "Alice",
    sourceAuthorEmail: "alice@example.com",
    sourceAuthorTime: 1700000000,
    sourceCommitTime: 1700000100,
    targetBranch: "main",
    targetHeadOid: "2222222222222222222222222222222222222222",
    targetHeadShortOid: "2222222",
    isBare: false,
    isRoot: false,
    isMerge: false,
    requiresMainlineParent: false,
    parents: [
      {
        number: 1,
        oid: "3333333333333333333333333333333333333333",
        shortOid: "3333333",
        subject: "Base",
        refs: [],
      },
    ],
    changedFiles: [
      {
        path: "src/app.ts",
        origPath: null,
        status: "modified",
        additions: 5,
        deletions: 2,
        isBinary: false,
      },
    ],
    additions: 5,
    deletions: 2,
    blockers: [],
    canExecute: true,
    supportsRecordSource: true,
    ...overrides,
  };
}

function mergePreview(
  overrides: Partial<CommitOperationPreview> = {},
): CommitOperationPreview {
  return previewOf({
    isMerge: true,
    requiresMainlineParent: true,
    parents: [
      {
        number: 1,
        oid: "3333333333333333333333333333333333333333",
        shortOid: "3333333",
        subject: "Mainline work",
        refs: [{ name: "main", fullName: "refs/heads/main", targetOid: "3333333333333333333333333333333333333333", kind: "localBranch", isHead: true }],
      },
      {
        number: 2,
        oid: "4444444444444444444444444444444444444444",
        shortOid: "4444444",
        subject: "Feature work",
        refs: [{ name: "feature", fullName: "refs/heads/feature", targetOid: "4444444444444444444444444444444444444444", kind: "localBranch", isHead: false }],
      },
    ],
    blockers: [
      {
        code: "mainlineRequired",
        message: "Select a mainline parent before applying this merge commit.",
      },
    ],
    canExecute: false,
    ...overrides,
  });
}

const emptyPauseState: RepoOperationState = {
  kind: "cherryPick",
  interactive: false,
  pauseReason: "empty",
  progressCurrent: null,
  progressTotal: null,
  stoppedOid: "1111111111111111111111111111111111111111",
  stoppedShortOid: "1111111",
  stoppedSubject: "Add feature",
  headBranch: "main",
  canContinue: false,
  canSkip: true,
  canAbort: true,
  conflictCount: 0,
};

const conflictPauseState: RepoOperationState = {
  ...emptyPauseState,
  pauseReason: "conflict",
  canContinue: true,
  conflictCount: 1,
};

describe("commit operation preview and request construction", () => {
  it("builds preview requests and labels operations", () => {
    expect(
      buildPreviewRequest({ kind: "cherryPick", sourceOid: "abcdef" }),
    ).toEqual({ kind: "cherryPick", sourceOid: "abcdef", mainlineParent: null });
    expect(operationKindLabel("cherryPick")).toBe("Cherry-pick");
    expect(operationKindLabel("revert")).toBe("Revert");
  });

  it("previews the same mainline that will be applied", () => {
    const merge = mergePreview();
    for (const parent of [1, 2]) {
      expect(buildPreviewRequest(merge, parent).mainlineParent).toBe(
        buildExecuteRequest(merge, parent, false).mainlineParent,
      );
    }
  });

  it("does not silently change the target when selecting a parent", () => {
    const previous = mergePreview();
    expect(samePreviewDestination(previous, { ...previous, additions: 8 })).toBe(true);
    for (const change of [
      { targetBranch: "different-branch" },
      { targetHeadOid: "a".repeat(40) },
      { repoIdentity: "/other/.git" },
    ]) {
      expect(samePreviewDestination(previous, { ...previous, ...change })).toBe(false);
    }
  });

  it("builds execute requests with expected repository state and optional -x", () => {
    const preview = previewOf();
    const plain = buildExecuteRequest(preview, null, false);
    expect(plain).toEqual({
      kind: "cherryPick",
      sourceOid: preview.sourceOid,
      mainlineParent: null,
      recordSource: false,
      expectedRepoIdentity: preview.repoIdentity,
      expectedHeadOid: preview.targetHeadOid,
      expectedBranch: preview.targetBranch,
    });
    const withX = buildExecuteRequest(preview, null, true);
    expect(withX.recordSource).toBe(true);
    // A non-merge commit never forwards a mainline parent even if one is passed.
    expect(buildExecuteRequest(preview, 2, true).mainlineParent).toBeNull();
  });

  it("forwards selected mainline parent for merge commits and ignores -x on revert", () => {
    const cherryMerge = mergePreview();
    expect(buildExecuteRequest(cherryMerge, 2, true)).toMatchObject({
      mainlineParent: 2,
      recordSource: true,
    });
    const revertPreview = previewOf({
      kind: "revert",
      supportsRecordSource: false,
    });
    expect(buildExecuteRequest(revertPreview, null, true).recordSource).toBe(
      false,
    );
  });

  it("validates mainline selection for merges, normal commits and root commits", () => {
    const merge = mergePreview();
    expect(validateMainlineSelection(merge, null)).toMatchObject({
      code: "mainlineRequired",
    });
    expect(validateMainlineSelection(merge, 0)).toMatchObject({
      code: "invalidMainline",
      message: "Mainline parent must be between 1 and 2.",
    });
    expect(validateMainlineSelection(merge, 3)).toMatchObject({
      code: "invalidMainline",
    });
    expect(validateMainlineSelection(merge, 1.5)).toMatchObject({
      code: "invalidMainline",
    });
    expect(validateMainlineSelection(merge, 1)).toBeNull();
    expect(validateMainlineSelection(merge, 2)).toBeNull();

    const normal = previewOf();
    expect(validateMainlineSelection(normal, null)).toBeNull();
    expect(validateMainlineSelection(normal, 1)).toMatchObject({
      code: "invalidMainline",
      message: "A mainline parent is only valid for merge commits.",
    });

    const root = previewOf({
      isRoot: true,
      parents: [],
      requiresMainlineParent: false,
      blockers: [],
      canExecute: true,
    });
    expect(validateMainlineSelection(root, null)).toBeNull();
    expect(effectiveCommitOperationBlockers(root, null)).toEqual([]);
  });

  it("replaces the backend mainline blocker as the selection becomes valid", () => {
    const merge = mergePreview();
    expect(effectiveCommitOperationBlockers(merge, null)).toEqual([
      expect.objectContaining({ code: "mainlineRequired" }),
    ]);
    expect(effectiveCommitOperationBlockers(merge, 1)).toEqual([]);
    expect(effectiveCommitOperationBlockers(merge, 2)).toEqual([]);
    expect(effectiveCommitOperationBlockers(merge, 9)).toEqual([
      expect.objectContaining({ code: "invalidMainline" }),
    ]);

    const dirtyMerge = mergePreview({
      blockers: [
        ...merge.blockers,
        ({ code: "stagedChanges", message: "Staged changes are present." } satisfies CommitOperationBlocker),
      ],
    });
    expect(effectiveCommitOperationBlockers(dirtyMerge, 1)).toEqual([
      { code: "stagedChanges", message: "Staged changes are present." },
    ]);
  });

  it("disables execution for blockers, missing mainline and busy states", () => {
    const merge = mergePreview();
    expect(canSubmitCommitOperation(merge, 1, false)).toBe(true);
    expect(canSubmitCommitOperation(merge, null, false)).toBe(false);
    expect(canSubmitCommitOperation(merge, 1, true)).toBe(false);
    expect(canSubmitCommitOperation(null, null, false)).toBe(false);
    expect(
      canSubmitCommitOperation(
        previewOf({
          blockers: [
            { code: "stagedChanges", message: "Staged changes are present." },
          ],
        }),
        null,
        false,
      ),
    ).toBe(false);
    expect(
      canSubmitCommitOperation(
        previewOf({ blockers: [], kind: "revert" }),
        null,
        false,
      ),
    ).toBe(true);
  });
});

describe("commit operation result classification and error handling", () => {
  const resultBase = {
    kind: "cherryPick" as const,
    message: "done",
    headOid: "3333333333333333333333333333333333333333",
    newCommitOid: null,
    newCommitShortOid: null,
    newCommitSubject: null,
    operation: null,
    conflictCount: 0,
  };

  it("classifies completed results with new commit selection", () => {
    const result: CommitOperationResult = {
      ...resultBase,
      outcome: "completed",
      message: "Cherry-pick completed as new commit 3333333.",
      newCommitOid: "3333333333333333333333333333333333333333",
      newCommitShortOid: "3333333",
    };
    const view = describeCommitOperationResult(result);
    expect(view).toMatchObject({
      outcome: "completed",
      tone: "success",
      title: "Cherry-pick completed",
      openLocalChanges: false,
      selectCommitOid: "3333333333333333333333333333333333333333",
      hasPausedState: false,
    });
    expect(isPausedConflictResult(result)).toBe(false);
    expect(isEmptyResult(result)).toBe(false);
  });

  it("classifies conflict pauses as warning with Local Changes guidance", () => {
    const result: CommitOperationResult = {
      ...resultBase,
      kind: "revert",
      outcome: "pausedConflict",
      message: "Revert paused with 2 conflicted files.",
      operation: conflictPauseState,
      conflictCount: 2,
    };
    const view = describeCommitOperationResult(result);
    expect(view).toMatchObject({
      outcome: "pausedConflict",
      tone: "warning",
      title: "Revert paused — conflicts need resolution",
      openLocalChanges: true,
      selectCommitOid: null,
      hasPausedState: true,
    });
    expect(view.pausedOperation?.pauseReason).toBe("conflict");
    expect(isPausedConflictResult(result)).toBe(true);
  });

  it("classifies empty results with and without retained Git state", () => {
    const paused: CommitOperationResult = {
      ...resultBase,
      outcome: "empty",
      message: "Cherry-pick produced no changes...",
      operation: emptyPauseState,
    };
    const view = describeCommitOperationResult(paused);
    expect(view).toMatchObject({
      outcome: "empty",
      tone: "warning",
      title: "Cherry-pick produced no changes",
      selectCommitOid: null,
      hasPausedState: true,
    });
    expect(isEmptyResult(paused)).toBe(true);

    const stateless: CommitOperationResult = {
      ...resultBase,
      kind: "revert",
      outcome: "empty",
      message: "Revert produced no changes...",
      operation: null,
    };
    expect(describeCommitOperationResult(stateless).hasPausedState).toBe(false);
  });

  it("classifies stale preview and other errors for retry/review behavior", () => {
    const baseError: AppError = {
      code: "staleSnapshot",
      message: "HEAD changed",
      command: null,
      exitCode: null,
      stderr: null,
      retryable: true,
    };
    expect(classifyCommitOperationError(baseError)).toMatchObject({
      kind: "stalePreview",
      refreshPreview: true,
      keepDialogOpen: true,
    });
    expect(
      classifyCommitOperationError({ ...baseError, code: "invalidInput", retryable: false }),
    ).toMatchObject({ kind: "blocked", refreshPreview: true });
    expect(
      classifyCommitOperationError({
        ...baseError,
        code: "commandFailed",
        retryable: false,
        command: "git cherry-pick ...",
      }),
    ).toMatchObject({
      kind: "commandFailed",
      title: "Git command failed",
      refreshPreview: false,
    });
    expect(
      classifyCommitOperationError({ ...baseError, code: "internalError" }),
    ).toMatchObject({ kind: "other", refreshPreview: false });
  });
});

describe("operation banner state for empty and conflict pauses", () => {
  it("offers Skip and Abort but no Continue when an empty pause is retained", () => {
    expect(availableOperationActions(emptyPauseState)).toEqual({
      continue: false,
      skip: true,
      abort: true,
    });
    expect(canContinueOperation(emptyPauseState, 0)).toBe(false);
    expect(pauseReasonLabel(emptyPauseState.pauseReason)).toBe("No changes");
    expect(pauseReasonText(emptyPauseState, 0)).toContain("No changes were produced");
    expect(pauseReasonText(emptyPauseState, 0)).toContain("Skip");
    expect(pauseReasonText(emptyPauseState, 0)).toContain("Abort");
  });

  it("keeps Continue blocked while conflicts remain and enabled once resolved", () => {
    expect(availableOperationActions(conflictPauseState)).toEqual({
      continue: true,
      skip: true,
      abort: true,
    });
    expect(canContinueOperation(conflictPauseState, 1)).toBe(false);
    expect(canContinueOperation(conflictPauseState, 0)).toBe(true);
    expect(pauseReasonLabel(conflictPauseState.pauseReason)).toBe("Conflicts");
    expect(pauseReasonText(conflictPauseState, 1)).toContain("conflicted file");
  });
});

describe("preview async guard, repo isolation and duplicate submissions", () => {
  const target: OperationTarget = makeOperationTarget(
    "repo-1",
    "cherryPick",
    "1111111111111111111111111111111111111111",
  );

  it("rejects stale or cross-repository preview responses", () => {
    const meta = { seq: 2, repoId: "repo-1", target };
    expect(shouldAcceptPreviewResponse(meta, 2, "repo-1", target)).toBe(true);
    // Older async response must not overwrite the current preview.
    expect(shouldAcceptPreviewResponse(meta, 3, "repo-1", target)).toBe(false);
    // Repository switched while the request was in flight.
    expect(shouldAcceptPreviewResponse(meta, 2, "repo-2", target)).toBe(false);
    // Target commit changed in the same repo.
    const otherOid = makeOperationTarget(
      "repo-1",
      "cherryPick",
      "9999999999999999999999999999999999999999",
    );
    expect(shouldAcceptPreviewResponse(meta, 2, "repo-1", otherOid)).toBe(false);
    // Different kind for the same commit.
    const otherKind = makeOperationTarget(
      "repo-1",
      "revert",
      "1111111111111111111111111111111111111111",
    );
    expect(shouldAcceptPreviewResponse(meta, 2, "repo-1", otherKind)).toBe(false);
    // A dialog belongs to one repository and never matches another repo's target.
    expect(shouldAcceptPreviewResponse(meta, 2, "repo-1", null)).toBe(false);
    expect(sameOperationTarget(otherOid, target)).toBe(false);
    expect(sameOperationTarget(target, { ...target })).toBe(true);
    expect(
      sameOperationTarget(target, makeOperationTarget("repo-2", "cherryPick", target.sourceOid)),
    ).toBe(false);
  });

  it("only applies result feedback to the repository that is still active", () => {
    expect(shouldReportResultForCurrentRepo("repo-1", "repo-1")).toBe(true);
    expect(shouldReportResultForCurrentRepo("repo-1", "repo-2")).toBe(false);
    expect(shouldReportResultForCurrentRepo("repo-1", null)).toBe(false);
  });

  it("prevents duplicate submissions until the in-flight call releases", () => {
    const gate = new SubmitGate();
    expect(gate.tryAcquire()).toBe(true);
    expect(gate.tryAcquire()).toBe(false);
    expect(gate.locked).toBe(true);
    gate.release();
    expect(gate.locked).toBe(false);
    expect(gate.tryAcquire()).toBe(true);
    gate.release();
  });

  it("keeps request values serializable and immutable", () => {
    const preview = previewOf();
    const request: CommitOperationRequest = buildExecuteRequest(
      preview,
      null,
      true,
    );
    expect(JSON.parse(JSON.stringify(request))).toEqual(request);
    expect(preview.repoIdentity).toBe("/repos/one/.git");
  });
});
