import type {
  OperationPauseReason,
  RebasePlanEntry,
  RebaseTodoAction,
  RepoOperationKind,
  RepoOperationState,
} from "@/lib/types";

export interface ActionMeta {
  label: string;
  shortLabel: string;
  description: string;
  badgeClass: string;
  rowAccentClass: string;
  risk: boolean;
}

export const REBASE_ACTIONS: RebaseTodoAction[] = [
  "pick",
  "reword",
  "edit",
  "squash",
  "fixup",
  "drop",
];

export const REBASE_ACTION_META: Record<RebaseTodoAction, ActionMeta> = {
  pick: {
    label: "Pick",
    shortLabel: "pick",
    description: "Keep this commit as-is",
    badgeClass: "border-success-border bg-success-soft text-success-text",
    rowAccentClass: "border-l-success-icon",
    risk: false,
  },
  reword: {
    label: "Reword",
    shortLabel: "reword",
    description: "Keep the changes, edit the commit message",
    badgeClass: "border-info-border bg-info-soft text-info-text",
    rowAccentClass: "border-l-info-icon",
    risk: false,
  },
  edit: {
    label: "Edit",
    shortLabel: "edit",
    description: "Pause after this commit so you can amend it",
    badgeClass: "border-purple-border bg-purple-soft text-purple-text",
    rowAccentClass: "border-l-purple-icon",
    risk: false,
  },
  squash: {
    label: "Squash",
    shortLabel: "squash",
    description: "Meld into the previous commit and edit the combined message",
    badgeClass: "border-warning-border bg-warning-soft text-warning-text",
    rowAccentClass: "border-l-warning-icon",
    risk: false,
  },
  fixup: {
    label: "Fixup",
    shortLabel: "fixup",
    description: "Meld into the previous commit, keeping its message",
    badgeClass: "border-orange-border bg-orange-soft text-orange-text",
    rowAccentClass: "border-l-orange-icon",
    risk: false,
  },
  drop: {
    label: "Drop",
    shortLabel: "drop",
    description: "Remove this commit from the rewritten history",
    badgeClass: "border-danger-border bg-danger-soft text-danger-text",
    rowAccentClass: "border-l-danger-icon",
    risk: true,
  },
};

export function moveEntry<T>(entries: readonly T[], from: number, to: number): T[] {
  if (
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= entries.length ||
    to >= entries.length
  ) {
    return [...entries];
  }
  const next = [...entries];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function setEntryAction<T extends { oid: string; action: RebaseTodoAction }>(
  entries: readonly T[],
  oid: string,
  action: RebaseTodoAction,
): T[] {
  return entries.map((entry) => (entry.oid === oid ? { ...entry, action } : entry));
}

export function resetActionsToPick(entries: readonly RebasePlanEntry[]): RebasePlanEntry[] {
  return entries.map((entry) => ({ ...entry, action: "pick" as const }));
}

export type ActionCounts = Record<RebaseTodoAction, number>;

export function planCounts(entries: readonly { action: RebaseTodoAction }[]): ActionCounts {
  const counts: ActionCounts = {
    pick: 0,
    reword: 0,
    edit: 0,
    squash: 0,
    fixup: 0,
    drop: 0,
  };
  for (const entry of entries) {
    counts[entry.action] += 1;
  }
  return counts;
}

export interface PlanValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  droppedCount: number;
  keptCount: number;
}

export function validateRebasePlan(
  entries: readonly { oid: string; action: RebaseTodoAction; subject?: string }[],
): PlanValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (entries.length === 0) {
    errors.push("This rebase plan has no commits to rewrite.");
  }
  const seen = new Set<string>();
  let hasKeptPredecessor = false;
  let keptCount = 0;
  let droppedCount = 0;
  let leadingSquash = false;
  for (const entry of entries) {
    if (seen.has(entry.oid)) {
      errors.push("The plan contains a duplicate commit.");
      continue;
    }
    seen.add(entry.oid);
    if (entry.action === "drop") {
      droppedCount += 1;
      continue;
    }
    if ((entry.action === "squash" || entry.action === "fixup") && !hasKeptPredecessor) {
      leadingSquash = true;
    }
    hasKeptPredecessor = true;
    keptCount += 1;
  }
  if (entries.length > 0 && keptCount === 0) {
    errors.push("At least one commit must be kept. Dropping every commit is not allowed.");
  }
  if (leadingSquash) {
    errors.push("The first kept commit cannot be Squash or Fixup.");
  }
  if (droppedCount > 0) {
    warnings.push(
      `${droppedCount} commit${droppedCount === 1 ? "" : "s"} will be permanently removed from this branch's rewritten history.`,
    );
  }
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    droppedCount,
    keptCount,
  };
}

export function operationTitle(kind: RepoOperationKind, interactive = false): string {
  switch (kind) {
    case "rebase":
      return interactive ? "Interactive Rebase" : "Rebase";
    case "merge":
      return "Merge";
    case "cherryPick":
      return "Cherry-pick";
    case "revert":
      return "Revert";
  }
}

export function formatOperationProgress(state: RepoOperationState): string {
  if (state.kind === "rebase") {
    const label = state.interactive ? "Interactive Rebasing" : "Rebasing";
    if (
      state.progressCurrent !== null &&
      state.progressTotal !== null &&
      state.progressTotal > 0
    ) {
      return `${label} ${state.progressCurrent}/${state.progressTotal}`;
    }
    return label;
  }
  return operationTitle(state.kind);
}

export function pauseReasonText(
  state: RepoOperationState,
  conflictCount: number,
): string {
  if (conflictCount > 0) {
    return `${conflictCount} conflicted file${conflictCount === 1 ? "" : "s"}. Resolve them in Local Changes or an external editor, stage the resolved files, then Continue.`;
  }
  if (state.kind === "rebase" && state.pauseReason === "edit") {
    return "Paused for editing. Amend the commit if needed, then Continue.";
  }
  if (state.kind === "rebase" && state.pauseReason === "conflict") {
    return "All conflicts are resolved and staged. Click Continue to proceed.";
  }
  if (state.pauseReason === "empty") {
    return "No changes were produced. Use Skip to discard this step or Abort to cancel the operation.";
  }
  if (state.pauseReason === "stopped") {
    return "Operation is paused. Choose Continue, Skip, or Abort.";
  }
  return "Operation in progress.";
}

export function availableOperationActions(state: RepoOperationState | null): {
  continue: boolean;
  skip: boolean;
  abort: boolean;
} {
  if (!state) return { continue: false, skip: false, abort: false };
  return {
    continue: state.canContinue,
    skip: state.canSkip,
    abort: state.canAbort,
  };
}

export function canContinueOperation(
  state: RepoOperationState | null,
  conflictCount: number,
): boolean {
  if (!state || !state.canContinue) return false;
  // The live status query is authoritative after the user stages conflict resolutions.
  return conflictCount === 0;
}

export function pauseReasonLabel(reason: OperationPauseReason | null): string | null {
  switch (reason) {
    case "conflict":
      return "Conflicts";
    case "edit":
      return "Edit pause";
    case "stopped":
      return "Paused";
    case "empty":
      return "No changes";
    default:
      return null;
  }
}
