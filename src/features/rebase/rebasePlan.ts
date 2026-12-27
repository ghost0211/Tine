import { t, type TranslateFn } from "@/i18n";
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

export function getRebaseActionMeta(
  action: RebaseTodoAction,
  translate: TranslateFn = t,
): ActionMeta {
  const base = REBASE_ACTION_META[action];
  switch (action) {
    case "pick":
      return {
        ...base,
        label: translate("rebase.action.pick"),
        description: translate("rebase.action.pickDesc"),
      };
    case "reword":
      return {
        ...base,
        label: translate("rebase.action.reword"),
        description: translate("rebase.action.rewordDesc"),
      };
    case "edit":
      return {
        ...base,
        label: translate("rebase.action.edit"),
        description: translate("rebase.action.editDesc"),
      };
    case "squash":
      return {
        ...base,
        label: translate("rebase.action.squash"),
        description: translate("rebase.action.squashDesc"),
      };
    case "fixup":
      return {
        ...base,
        label: translate("rebase.action.fixup"),
        description: translate("rebase.action.fixupDesc"),
      };
    case "drop":
      return {
        ...base,
        label: translate("rebase.action.drop"),
        description: translate("rebase.action.dropDesc"),
      };
  }
}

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
  translate: TranslateFn = t,
): PlanValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (entries.length === 0) {
    errors.push(translate("rebase.validation.empty"));
  }
  const seen = new Set<string>();
  let hasKeptPredecessor = false;
  let keptCount = 0;
  let droppedCount = 0;
  let leadingSquash = false;
  for (const entry of entries) {
    if (seen.has(entry.oid)) {
      errors.push(translate("rebase.validation.duplicate"));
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
    errors.push(translate("rebase.validation.allDropped"));
  }
  if (leadingSquash) {
    errors.push(translate("rebase.validation.leadingSquash"));
  }
  if (droppedCount > 0) {
    warnings.push(
      droppedCount === 1
        ? translate("rebase.validation.dropWarningOne")
        : translate("rebase.validation.dropWarningMany", { count: droppedCount }),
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

export function operationTitle(
  kind: RepoOperationKind,
  interactive = false,
  translate: TranslateFn = t,
): string {
  switch (kind) {
    case "rebase":
      return interactive
        ? translate("rebase.op.interactiveRebase")
        : translate("rebase.op.rebase");
    case "merge":
      return translate("rebase.op.merge");
    case "cherryPick":
      return translate("rebase.op.cherryPick");
    case "revert":
      return translate("rebase.op.revert");
  }
}

export function formatOperationProgress(
  state: RepoOperationState,
  translate: TranslateFn = t,
): string {
  if (state.kind === "rebase") {
    const label = state.interactive
      ? translate("rebase.banner.interactiveRebasing")
      : translate("rebase.banner.rebasing");
    if (
      state.progressCurrent !== null &&
      state.progressTotal !== null &&
      state.progressTotal > 0
    ) {
      return translate("rebase.banner.progress", {
        label,
        current: state.progressCurrent,
        total: state.progressTotal,
      });
    }
    return label;
  }
  return operationTitle(state.kind, false, translate);
}

export function pauseReasonText(
  state: RepoOperationState,
  conflictCount: number,
  translate: TranslateFn = t,
): string {
  if (conflictCount > 0) {
    return conflictCount === 1
      ? translate("rebase.banner.pauseConflictOne")
      : translate("rebase.banner.pauseConflictMany", { count: conflictCount });
  }
  if (state.kind === "rebase" && state.pauseReason === "edit") {
    return translate("rebase.banner.pauseEdit");
  }
  if (state.kind === "rebase" && state.pauseReason === "conflict") {
    return translate("rebase.banner.pauseResolved");
  }
  if (state.pauseReason === "empty") {
    return translate("rebase.banner.pauseEmpty");
  }
  if (state.pauseReason === "stopped") {
    return translate("rebase.banner.pauseStopped");
  }
  return translate("rebase.banner.pauseDefault");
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

export function pauseReasonLabel(
  reason: OperationPauseReason | null,
  translate: TranslateFn = t,
): string | null {
  switch (reason) {
    case "conflict":
      return translate("rebase.banner.reasonConflict");
    case "edit":
      return translate("rebase.banner.reasonEdit");
    case "stopped":
      return translate("rebase.banner.reasonStopped");
    case "empty":
      return translate("rebase.banner.reasonEmpty");
    default:
      return null;
  }
}
