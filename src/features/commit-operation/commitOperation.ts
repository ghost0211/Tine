import { t, type TranslateFn } from "@/i18n";
import type {
  AppError,
  CommitOperationBlocker,
  CommitOperationKind,
  CommitOperationOutcomeKind,
  CommitOperationPreview,
  CommitOperationPreviewRequest,
  CommitOperationRequest,
  CommitOperationResult,
  RepoOperationState,
} from "@/lib/types";

export interface OperationTarget {
  repoId: string;
  kind: CommitOperationKind;
  sourceOid: string;
}

export interface PreviewRequestMeta {
  seq: number;
  repoId: string;
  target: OperationTarget;
}

export function makeOperationTarget(
  repoId: string,
  kind: CommitOperationKind,
  sourceOid: string,
): OperationTarget {
  return { repoId, kind, sourceOid };
}

export function sameOperationTarget(
  left: OperationTarget | null | undefined,
  right: OperationTarget | null | undefined,
): boolean {
  return (
    Boolean(left) &&
    Boolean(right) &&
    left!.repoId === right!.repoId &&
    left!.kind === right!.kind &&
    left!.sourceOid === right!.sourceOid
  );
}

export function buildPreviewRequest(
  target: Pick<OperationTarget, "kind" | "sourceOid">,
  mainlineParent: number | null = null,
): CommitOperationPreviewRequest {
  return { kind: target.kind, sourceOid: target.sourceOid, mainlineParent };
}

export function samePreviewDestination(
  previous: CommitOperationPreview,
  next: CommitOperationPreview,
): boolean {
  return (
    previous.repoIdentity === next.repoIdentity &&
    previous.targetBranch === next.targetBranch &&
    previous.targetHeadOid === next.targetHeadOid
  );
}

export function buildExecuteRequest(
  preview: CommitOperationPreview,
  mainlineParent: number | null,
  recordSource: boolean,
): CommitOperationRequest {
  return {
    kind: preview.kind,
    sourceOid: preview.sourceOid,
    mainlineParent: preview.requiresMainlineParent ? mainlineParent : null,
    recordSource:
      preview.kind === "cherryPick" && preview.supportsRecordSource
        ? recordSource
        : false,
    expectedRepoIdentity: preview.repoIdentity,
    expectedHeadOid: preview.targetHeadOid ?? "",
    expectedBranch: preview.targetBranch ?? "",
  };
}

export function validateMainlineSelection(
  preview: Pick<CommitOperationPreview, "requiresMainlineParent" | "parents">,
  mainlineParent: number | null,
  translate: TranslateFn = t,
): CommitOperationBlocker | null {
  if (!preview.requiresMainlineParent) {
    if (mainlineParent !== null) {
      return {
        code: "invalidMainline",
        message: translate("commitOpModel.invalidMainlineNonMerge"),
      };
    }
    return null;
  }
  if (mainlineParent === null) {
    return {
      code: "mainlineRequired",
      message: translate("commitOpModel.mainlineRequired"),
    };
  }
  if (
    !Number.isInteger(mainlineParent) ||
    mainlineParent < 1 ||
    mainlineParent > preview.parents.length
  ) {
    return {
      code: "invalidMainline",
      message: translate("commitOpModel.mainlineOutOfRange", {
        max: preview.parents.length,
      }),
    };
  }
  return null;
}

export function effectiveCommitOperationBlockers(
  preview: Pick<
    CommitOperationPreview,
    "blockers" | "requiresMainlineParent" | "parents"
  >,
  mainlineParent: number | null,
  translate: TranslateFn = t,
): CommitOperationBlocker[] {
  const blockers = preview.blockers.filter(
    (blocker) =>
      blocker.code !== "mainlineRequired" && blocker.code !== "invalidMainline",
  );
  const mainlineBlocker = validateMainlineSelection(
    preview,
    mainlineParent,
    translate,
  );
  if (mainlineBlocker) blockers.push(mainlineBlocker);
  return blockers;
}

export function canSubmitCommitOperation(
  preview: CommitOperationPreview | null,
  mainlineParent: number | null,
  busy: boolean,
): boolean {
  if (!preview || busy) return false;
  return effectiveCommitOperationBlockers(preview, mainlineParent).length === 0;
}

export function operationKindLabel(
  kind: CommitOperationKind,
  translate: TranslateFn = t,
): string {
  return kind === "cherryPick"
    ? translate("commitOp.cherryPick")
    : translate("commitOp.revert");
}

export interface CommitOperationResultView {
  outcome: CommitOperationOutcomeKind;
  title: string;
  message: string;
  tone: "success" | "warning";
  openLocalChanges: boolean;
  selectCommitOid: string | null;
  pausedOperation: RepoOperationState | null;
  hasPausedState: boolean;
}

export function describeCommitOperationResult(
  result: CommitOperationResult,
  translate: TranslateFn = t,
): CommitOperationResultView {
  const label = operationKindLabel(result.kind, translate);
  switch (result.outcome) {
    case "completed":
      return {
        outcome: result.outcome,
        title: translate("commitOpModel.outcome.completed", { operation: label }),
        message: result.message,
        tone: "success",
        openLocalChanges: false,
        selectCommitOid: result.newCommitOid,
        pausedOperation: null,
        hasPausedState: false,
      };
    case "pausedConflict":
      return {
        outcome: result.outcome,
        title: translate("commitOpModel.outcome.pausedConflict", { operation: label }),
        message: result.message,
        tone: "warning",
        openLocalChanges: true,
        selectCommitOid: null,
        pausedOperation: result.operation,
        hasPausedState: true,
      };
    case "empty":
      return {
        outcome: result.outcome,
        title: translate("commitOpModel.outcome.empty", { operation: label }),
        message: result.message,
        tone: "warning",
        openLocalChanges: false,
        selectCommitOid: null,
        pausedOperation: result.operation,
        hasPausedState: result.operation !== null,
      };
  }
}

export function isPausedConflictResult(result: CommitOperationResult): boolean {
  return result.outcome === "pausedConflict" && result.conflictCount > 0;
}

export function isEmptyResult(result: CommitOperationResult): boolean {
  return result.outcome === "empty";
}

export type CommitOperationErrorKind =
  | "stalePreview"
  | "blocked"
  | "commandFailed"
  | "other";

export interface CommitOperationErrorView {
  kind: CommitOperationErrorKind;
  title: string;
  message: string;
  refreshPreview: boolean;
  keepDialogOpen: boolean;
}

export function classifyCommitOperationError(
  error: AppError,
  translate: TranslateFn = t,
): CommitOperationErrorView {
  if (error.code === "staleSnapshot") {
    return {
      kind: "stalePreview",
      title: translate("commitOpModel.error.staleTitle"),
      message: translate("commitOpModel.error.staleMessage", {
        message: error.message,
      }),
      refreshPreview: true,
      keepDialogOpen: true,
    };
  }
  if (error.code === "invalidInput") {
    return {
      kind: "blocked",
      title: translate("commitOpModel.error.blockedTitle"),
      message: error.message,
      refreshPreview: true,
      keepDialogOpen: true,
    };
  }
  if (
    error.code === "commandFailed" ||
    error.code === "conflict" ||
    error.code === "unresolvedConflicts"
  ) {
    return {
      kind: "commandFailed",
      title: translate("commitOpModel.error.commandFailedTitle"),
      message: error.message,
      refreshPreview: false,
      keepDialogOpen: true,
    };
  }
  return {
    kind: "other",
    title: translate("commitOpModel.error.otherTitle"),
    message: error.message,
    refreshPreview: false,
    keepDialogOpen: true,
  };
}

export function shouldAcceptPreviewResponse(
  request: PreviewRequestMeta,
  latestSeq: number,
  activeRepoId: string | null,
  currentTarget: OperationTarget | null,
): boolean {
  return (
    request.seq === latestSeq &&
    request.repoId === activeRepoId &&
    request.target.repoId === request.repoId &&
    sameOperationTarget(request.target, currentTarget)
  );
}

export function shouldReportResultForCurrentRepo(
  resultRepoId: string,
  activeRepoId: string | null,
): boolean {
  return activeRepoId !== null && resultRepoId === activeRepoId;
}

export class SubmitGate {
  private active = false;

  get locked(): boolean {
    return this.active;
  }

  tryAcquire(): boolean {
    if (this.active) return false;
    this.active = true;
    return true;
  }

  release(): void {
    this.active = false;
  }
}
