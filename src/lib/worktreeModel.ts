import type {
  OpenedRepo,
  RepoOperationKind,
  WorktreeCreateMode,
  WorktreeEntry,
} from "./types";

export type WorktreeBadgeTone = "emerald" | "sky" | "amber" | "rose" | "slate";

export interface WorktreeBadge {
  key: string;
  label: string;
  tone: WorktreeBadgeTone;
}

export function worktreesQueryKey(repoId: string) {
  return ["repo", repoId, "worktrees"] as const;
}

export function worktreeDetailQueryKey(repoId: string, path: string) {
  return ["repo", repoId, "worktreeDetail", path] as const;
}

export function formatWorktreeOid(oid: string | null | undefined, len = 7): string {
  if (!oid) return "None";
  return oid.slice(0, len);
}

export function worktreeFolderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** Git move requires a new path. The directory picker selects its parent. */
export function worktreeMoveDestination(parent: string, source: string): string {
  const separator = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  return parent.replace(/[\\/]+$/, "") + separator + worktreeFolderName(source);
}

export function operationLabel(kind: RepoOperationKind): string {
  switch (kind) {
    case "rebase":
      return "Rebase";
    case "merge":
      return "Merge";
    case "cherryPick":
      return "Cherry-pick";
    case "revert":
      return "Revert";
  }
}

export function buildWorktreeBadges(entry: WorktreeEntry): WorktreeBadge[] {
  const badges: WorktreeBadge[] = [];
  if (entry.isMain) {
    badges.push({ key: "main", label: "Main", tone: "sky" });
  } else if (entry.isLinked) {
    badges.push({ key: "linked", label: "Linked", tone: "slate" });
  }
  if (entry.isCurrent) {
    badges.push({ key: "current", label: "Current", tone: "emerald" });
  } else if (entry.isOpenInTine) {
    badges.push({ key: "open", label: "Open", tone: "sky" });
  }
  if (entry.isBare) {
    badges.push({ key: "bare", label: "Bare", tone: "slate" });
  }
  if (entry.isDetached) {
    badges.push({ key: "detached", label: "Detached", tone: "amber" });
  }
  if (entry.isUnborn) {
    badges.push({ key: "unborn", label: "Unborn", tone: "slate" });
  }
  if (entry.isLocked) {
    badges.push({ key: "locked", label: "Locked", tone: "amber" });
  }
  if (entry.isMissing) {
    badges.push({ key: "missing", label: "Missing", tone: "rose" });
  }
  if (entry.isPrunable) {
    badges.push({ key: "prunable", label: "Prunable", tone: "rose" });
  }
  if (entry.isInaccessible) {
    badges.push({ key: "inaccessible", label: "Inaccessible", tone: "rose" });
  }
  if (entry.isCorrupt) {
    badges.push({ key: "corrupt", label: "Corrupt", tone: "rose" });
  }
  if (entry.operationInProgress) {
    badges.push({
      key: "op",
      label: operationLabel(entry.operationInProgress),
      tone: "amber",
    });
  }
  if (entry.hasConflicts) {
    badges.push({ key: "conflict", label: "Conflict", tone: "rose" });
  } else if (entry.isDirty) {
    badges.push({ key: "dirty", label: "Dirty", tone: "amber" });
  }
  if (!entry.isBare && !entry.isMissing && !entry.isInaccessible && !entry.isCorrupt && !entry.isDirty && !entry.hasConflicts && !entry.operationInProgress) {
    badges.push({ key: "clean", label: "Clean", tone: "emerald" });
  }
  return badges;
}

export function worktreePrimaryLabel(entry: WorktreeEntry): string {
  if (entry.isBare) return "(bare)";
  if (entry.headBranch) return entry.headBranch;
  if (entry.isUnborn) return "unborn";
  if (entry.isDetached) return `Detached @ ${formatWorktreeOid(entry.headOid)}`;
  return worktreeFolderName(entry.path);
}

/**
 * Returns a map from local branch name to the worktree entry that currently has it
 * checked out. Optionally excludes the active/current worktree so callers can check
 * whether a branch is occupied *elsewhere*.
 */
export function buildBranchOccupancyMap(
  worktrees: readonly WorktreeEntry[],
  options?: { excludeCurrent?: boolean },
): Map<string, WorktreeEntry> {
  const map = new Map<string, WorktreeEntry>();
  for (const wt of worktrees) {
    if (!wt.headBranch || wt.isBare || wt.isCorrupt) continue;
    if (options?.excludeCurrent && wt.isCurrent) continue;
    map.set(wt.headBranch, wt);
  }
  return map;
}

export function normalizeClientPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed === "/" || trimmed === "\\" || /^[A-Za-z]:[\\/]$/.test(trimmed)) {
    return trimmed;
  }
  return trimmed.replace(/[\\/]+$/, "");
}

export function resolveWorktreeOpenTab(
  entry: Pick<WorktreeEntry, "path" | "canonicalPath" | "rawPath">,
  openRepos: readonly OpenedRepo[],
): OpenedRepo | null {
  const candidates = new Set(
    [entry.canonicalPath, entry.path, entry.rawPath]
      .filter((v): v is string => Boolean(v))
      .map(normalizeClientPath),
  );
  for (const repo of openRepos) {
    const repoPath = normalizeClientPath(repo.info.rootPath);
    if (candidates.has(repoPath)) return repo;
  }
  return null;
}

export function isAbsoluteClientPath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\\\") ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  );
}

export interface CreateWorktreeFormState {
  mode: WorktreeCreateMode;
  targetPath: string;
  branchName: string;
  startPoint: string;
}

export function validateCreateWorktreeClient(
  form: CreateWorktreeFormState,
  localBranches: readonly string[],
  worktrees: readonly WorktreeEntry[],
): string[] {
  const errors: string[] = [];
  const target = form.targetPath.trim();
  if (!target) {
    errors.push("Enter a target directory path.");
  } else if (!isAbsoluteClientPath(target)) {
    errors.push("Target path must be an absolute path.");
  } else {
    const normalized = normalizeClientPath(target);
    if (worktrees.some((w) => normalizeClientPath(w.canonicalPath ?? w.path) === normalized)) {
      errors.push("Target path is already used by an existing worktree.");
    }
  }

  const branch = form.branchName.trim();
  if (form.mode === "existingBranch") {
    if (!branch) {
      errors.push("Select an existing local branch.");
    } else {
      const occ = worktrees.find((w) => w.headBranch === branch && !w.isCorrupt);
      if (occ) {
        errors.push(`Branch '${branch}' is already checked out at '${occ.path}'.`);
      }
    }
  } else if (form.mode === "newBranch") {
    if (!branch) {
      errors.push("Enter a new branch name.");
    } else if (branch.startsWith("-")) {
      errors.push("Branch name cannot start with '-'.");
    } else if (localBranches.includes(branch)) {
      errors.push(`Local branch '${branch}' already exists.`);
    }
    if (!form.startPoint.trim()) {
      errors.push("Choose a start point (HEAD, branch, tag, or commit SHA).");
    }
  } else if (form.mode === "trackRemoteBranch") {
    if (!form.startPoint.trim()) {
      errors.push("Select a remote tracking branch.");
    }
    if (!branch) {
      errors.push("Enter a local branch name to track the remote branch.");
    } else if (branch.startsWith("-")) {
      errors.push("Branch name cannot start with '-'.");
    } else if (localBranches.includes(branch)) {
      errors.push(`Local branch '${branch}' already exists.`);
    }
  } else if (form.mode === "detached") {
    if (!form.startPoint.trim()) {
      errors.push("Choose a commit, branch, tag, or HEAD.");
    }
  }
  return errors;
}

export function buildWorktreeTooltip(entry: WorktreeEntry): string {
  const parts = [entry.path];
  if (entry.isMain) parts.push("Main worktree");
  if (entry.isCurrent) parts.push("Current tab");
  else if (entry.isOpenInTine) parts.push("Open in another tab");
  if (entry.isBare) parts.push("Bare repository");
  else if (entry.headBranch) parts.push(`Branch: ${entry.headBranch}`);
  else if (entry.isDetached) parts.push(`Detached @ ${formatWorktreeOid(entry.headOid)}`);
  else if (entry.isUnborn) parts.push("Unborn HEAD");
  if (entry.isLocked) {
    parts.push(entry.lockReason ? `Locked: ${entry.lockReason}` : "Locked");
  }
  if (entry.isMissing) parts.push("Directory missing");
  if (entry.isPrunable) {
    parts.push(entry.pruneReason ? `Prunable: ${entry.pruneReason}` : "Prunable");
  }
  if (entry.isInaccessible) parts.push("Inaccessible");
  if (entry.isCorrupt) parts.push("Corrupt metadata");
  if (entry.isDirty) {
    const counts = [
      entry.stagedCount ? `${entry.stagedCount} staged` : null,
      entry.unstagedCount ? `${entry.unstagedCount} unstaged` : null,
      entry.untrackedCount ? `${entry.untrackedCount} untracked` : null,
      entry.conflictCount ? `${entry.conflictCount} conflicts` : null,
    ].filter(Boolean);
    if (counts.length > 0) parts.push(counts.join(", "));
  }
  if (entry.operationInProgress) {
    parts.push(`Operation: ${operationLabel(entry.operationInProgress)}`);
  }
  if (entry.unavailableReason) parts.push(entry.unavailableReason);
  return parts.join("\n");
}

export function countPrunableOrMissing(worktrees: readonly WorktreeEntry[]): number {
  return worktrees.filter(
    (w) => w.isPrunable || w.isMissing || w.isCorrupt,
  ).length;
}

/** Ensures async dialog/action callbacks ignore results from a different or closed repo. */
export function isRepoStillActiveForAsync(
  expectedRepoId: string,
  expectedToken: number,
  currentToken: number,
  openRepos: readonly OpenedRepo[],
): boolean {
  return (
    expectedToken === currentToken &&
    openRepos.some((repo) => repo.repoId === expectedRepoId)
  );
}
