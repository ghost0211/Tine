import type {
  DiffViewMode,
  GraphScope,
  GraphSortOrder,
  MainViewName,
  PersistedChangesSelection,
  PersistedWorkspace,
} from "@/lib/types";

export type MainViewMode = MainViewName;
export type ChangesSection = "staged" | "unstaged" | "untracked";

export interface ChangesSelection {
  section: ChangesSection;
  path: string;
  origPath: string | null;
}

export interface RepoWorkspaceState {
  activeView: MainViewMode;
  graphScope: GraphScope;
  graphSort: GraphSortOrder;
  graphSearch: string;
  selectedCommitOid: string | null;
  graphRevealOid: string | null;
  graphScrollTop: number;
  graphAnchorOid: string | null;
  diffViewMode: DiffViewMode;
  changesSelection: ChangesSelection | null;
  changesScrollTop: number;
  commitMessage: string;
  committing: boolean;
  amend: boolean;
  amendHeadOid: string | null;
  amendBranch: string | null;
  commitDetailSelectedPath: string | null;
  sidebarExpanded: Record<string, boolean>;
  sidebarScrollTop: number;
  historyPanelWidth: number;
  historyPanelCollapsed: boolean;
  pendingChangesPath: string | null;
  pendingCommitFile: { oid: string; path: string } | null;
}

export const DEFAULT_HISTORY_PANEL_WIDTH = 252;

export function createRepoWorkspace(): RepoWorkspaceState {
  return {
    activeView: "graph",
    graphScope: "allRefs",
    graphSort: "commitTime",
    graphSearch: "",
    selectedCommitOid: null,
    graphRevealOid: null,
    graphScrollTop: 0,
    graphAnchorOid: null,
    diffViewMode: "unified",
    changesSelection: null,
    changesScrollTop: 0,
    commitMessage: "",
    committing: false,
    amend: false,
    amendHeadOid: null,
    amendBranch: null,
    commitDetailSelectedPath: null,
    sidebarExpanded: {},
    sidebarScrollTop: 0,
    historyPanelWidth: DEFAULT_HISTORY_PANEL_WIDTH,
    historyPanelCollapsed: false,
    pendingChangesPath: null,
    pendingCommitFile: null,
  };
}

// A pre-commit hook can outlive the component and the user can already
// be working on the next draft when the submitted commit finishes.
export function afterCommit(current: RepoWorkspaceState, submitted: string): Partial<RepoWorkspaceState> {
  return {
    commitMessage: current.commitMessage === submitted ? "" : current.commitMessage,
    amend: false,
    amendHeadOid: null,
    amendBranch: null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isOidLike(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-fA-F]{4,64}$/.test(value.trim())
  );
}

function sanitizeOid(value: unknown): string | null {
  return isOidLike(value) ? value.trim().toLowerCase() : null;
}

function sanitizePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function finiteNonNegative(value: unknown, max = 1_000_000_000): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.min(max, value)
    : 0;
}

function validChoice<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

const DEFAULT_WORKSPACE = createRepoWorkspace();

export function getWorkspaceOrDefault(
  workspaces: Record<string, RepoWorkspaceState>,
  repoId: string | null | undefined,
): RepoWorkspaceState {
  if (!repoId) return DEFAULT_WORKSPACE;
  return workspaces[repoId] ?? DEFAULT_WORKSPACE;
}

export function normalizeChangesSelection(
  raw: unknown,
): ChangesSelection | null {
  if (!isRecord(raw)) return null;
  const section = validChoice(raw.section, [
    "staged",
    "unstaged",
    "untracked",
  ] as const);
  const path = sanitizePath(raw.path);
  if (!section || !path) return null;
  return {
    section,
    path,
    origPath: sanitizePath(raw.origPath),
  };
}

export function normalizePersistedWorkspace(raw: unknown): PersistedWorkspace {
  if (!isRecord(raw)) return {};
  const activeView = validChoice(raw.activeView, ["graph", "changes"] as const);
  const graphScope = validChoice(raw.graphScope, [
    "allRefs",
    "currentBranch",
  ] as const);
  const graphSort = validChoice(raw.graphSort, [
    "commitTime",
    "topo",
  ] as const);
  const diffViewMode = validChoice(raw.diffViewMode, [
    "unified",
    "split",
  ] as const);
  const sidebarExpanded: Record<string, boolean> = {};
  if (isRecord(raw.sidebarExpanded)) {
    for (const [key, value] of Object.entries(raw.sidebarExpanded)) {
      if (key.trim() && key.length <= 64 && typeof value === "boolean") {
        sidebarExpanded[key] = value;
      }
    }
  }
  const normalized: PersistedWorkspace = {};
  if (activeView) normalized.activeView = activeView;
  const selectedCommitOid = sanitizeOid(raw.selectedCommitOid);
  if (selectedCommitOid) normalized.selectedCommitOid = selectedCommitOid;
  if (graphScope) normalized.graphScope = graphScope;
  if (graphSort) normalized.graphSort = graphSort;
  if (typeof raw.graphSearch === "string") {
    const search = raw.graphSearch.slice(0, 256);
    if (search.trim()) normalized.graphSearch = search;
  }
  if (diffViewMode) normalized.diffViewMode = diffViewMode;
  const selection = normalizeChangesSelection(raw.changesSelection);
  if (selection) normalized.changesSelection = selection;
  if (typeof raw.changesScrollTop === "number" && raw.changesScrollTop >= 0) {
    normalized.changesScrollTop = finiteNonNegative(raw.changesScrollTop);
  }
  if (typeof raw.graphScrollTop === "number" && raw.graphScrollTop >= 0) {
    normalized.graphScrollTop = finiteNonNegative(raw.graphScrollTop);
  }
  const anchor = sanitizeOid(raw.graphAnchorOid);
  if (anchor) normalized.graphAnchorOid = anchor;
  const detailPath = sanitizePath(raw.commitDetailSelectedPath);
  if (detailPath) normalized.commitDetailSelectedPath = detailPath;
  if (Object.keys(sidebarExpanded).length > 0) {
    normalized.sidebarExpanded = sidebarExpanded;
  }
  if (typeof raw.sidebarScrollTop === "number" && raw.sidebarScrollTop >= 0) {
    normalized.sidebarScrollTop = finiteNonNegative(raw.sidebarScrollTop);
  }
  if (
    typeof raw.historyPanelWidth === "number" &&
    Number.isFinite(raw.historyPanelWidth)
  ) {
    normalized.historyPanelWidth = Math.min(
      440,
      Math.max(200, raw.historyPanelWidth),
    );
  }
  if (typeof raw.historyPanelCollapsed === "boolean") {
    normalized.historyPanelCollapsed = raw.historyPanelCollapsed;
  }
  if (isRecord(raw.history)) {
    normalized.history = raw.history as PersistedWorkspace["history"];
  }
  if (isRecord(raw.suspendedHistory)) {
    normalized.suspendedHistory =
      raw.suspendedHistory as PersistedWorkspace["suspendedHistory"];
  }
  return normalized;
}

export function workspaceFromPersisted(raw: unknown): RepoWorkspaceState {
  const persisted = normalizePersistedWorkspace(raw);
  const base = createRepoWorkspace();
  const selection = persisted.changesSelection
    ? {
        ...persisted.changesSelection,
        origPath: persisted.changesSelection.origPath ?? null,
      }
    : null;
  return {
    ...base,
    activeView: persisted.activeView ?? base.activeView,
    graphScope: persisted.graphScope ?? base.graphScope,
    graphSort: persisted.graphSort ?? base.graphSort,
    graphSearch: persisted.graphSearch ?? base.graphSearch,
    selectedCommitOid: persisted.selectedCommitOid ?? null,
    graphRevealOid: null,
    graphScrollTop: persisted.graphScrollTop ?? 0,
    graphAnchorOid: persisted.graphAnchorOid ?? null,
    diffViewMode: persisted.diffViewMode ?? base.diffViewMode,
    changesSelection: selection,
    changesScrollTop: persisted.changesScrollTop ?? 0,
    commitDetailSelectedPath: persisted.commitDetailSelectedPath ?? null,
    sidebarExpanded: { ...(persisted.sidebarExpanded ?? {}) },
    sidebarScrollTop: persisted.sidebarScrollTop ?? 0,
    historyPanelWidth: persisted.historyPanelWidth ?? base.historyPanelWidth,
    historyPanelCollapsed:
      persisted.historyPanelCollapsed ?? base.historyPanelCollapsed,
  };
}

export function workspaceToPersisted(
  workspace: RepoWorkspaceState,
): PersistedWorkspace {
  const changesSelection: PersistedChangesSelection | undefined =
    workspace.changesSelection
      ? {
          section: workspace.changesSelection.section,
          path: workspace.changesSelection.path,
          ...(workspace.changesSelection.origPath
            ? { origPath: workspace.changesSelection.origPath }
            : {}),
        }
      : undefined;
  return normalizePersistedWorkspace({
    activeView: workspace.activeView,
    selectedCommitOid: workspace.selectedCommitOid,
    graphScope: workspace.graphScope,
    graphSort: workspace.graphSort,
    graphSearch: workspace.graphSearch,
    diffViewMode: workspace.diffViewMode,
    changesSelection,
    changesScrollTop: workspace.changesScrollTop,
    graphScrollTop: workspace.graphScrollTop,
    graphAnchorOid: workspace.graphAnchorOid,
    commitDetailSelectedPath: workspace.commitDetailSelectedPath,
    sidebarExpanded: workspace.sidebarExpanded,
    sidebarScrollTop: workspace.sidebarScrollTop,
    historyPanelWidth: workspace.historyPanelWidth,
    historyPanelCollapsed: workspace.historyPanelCollapsed,
  });
}

export interface ChangeItemRef {
  section: ChangesSection;
  path: string;
  origPath: string | null;
}

export interface ChangesSelectionReconcileResult {
  selection: ChangesSelection | null;
  missingSavedPath: string | null;
}

export function reconcileChangesSelection(
  saved: ChangesSelection | null,
  items: readonly ChangeItemRef[],
): ChangesSelectionReconcileResult {
  if (items.length === 0) {
    return { selection: null, missingSavedPath: saved?.path ?? null };
  }
  if (saved) {
    const exact = items.find(
      (item) =>
        item.section === saved.section &&
        item.path === saved.path &&
        (item.origPath ?? null) === (saved.origPath ?? null),
    );
    const exactWithSection =
      exact ??
      items.find(
        (item) => item.section === saved.section && item.path === saved.path,
      );
    if (exactWithSection) {
      return {
        selection: {
          section: exactWithSection.section,
          path: exactWithSection.path,
          origPath: exactWithSection.origPath,
        },
        missingSavedPath: null,
      };
    }
    // Files move between Untracked / Unstaged / Staged after partial staging.
    const samePath = items.find((item) => item.path === saved.path);
    if (samePath) {
      return {
        selection: {
          section: samePath.section,
          path: samePath.path,
          origPath: samePath.origPath,
        },
        missingSavedPath: null,
      };
    }
    const fallback = items[0];
    return {
      selection: {
        section: fallback.section,
        path: fallback.path,
        origPath: fallback.origPath,
      },
      missingSavedPath: saved.path,
    };
  }
  const first = items[0];
  return {
    selection: {
      section: first.section,
      path: first.path,
      origPath: first.origPath,
    },
    missingSavedPath: null,
  };
}

export interface AmendReconcileResult {
  amend: boolean;
  amendHeadOid: string | null;
  amendBranch: string | null;
  notice: string | null;
}

export function reconcileAmendState(
  workspace: Pick<
    RepoWorkspaceState,
    "amend" | "amendHeadOid" | "amendBranch"
  >,
  currentHeadOid: string | null,
  currentBranch: string | null,
  statusLoaded: boolean,
): AmendReconcileResult {
  if (!workspace.amend) {
    return {
      amend: false,
      amendHeadOid: workspace.amendHeadOid,
      amendBranch: workspace.amendBranch,
      notice: null,
    };
  }
  if (!statusLoaded) {
    return {
      amend: true,
      amendHeadOid: workspace.amendHeadOid,
      amendBranch: workspace.amendBranch,
      notice: null,
    };
  }
  const headMatches =
    workspace.amendHeadOid !== null &&
    workspace.amendHeadOid === currentHeadOid;
  const branchMatches =
    workspace.amendBranch === currentBranch;
  if (headMatches && branchMatches) {
    return {
      amend: true,
      amendHeadOid: workspace.amendHeadOid,
      amendBranch: workspace.amendBranch,
      notice: null,
    };
  }
  return {
    amend: false,
    amendHeadOid: null,
    amendBranch: null,
    notice:
      "HEAD changed since Amend was enabled. Amend was turned off to protect the new HEAD; your commit message was kept.",
  };
}

export function reorderTabs<T extends { repoId: string }>(
  tabs: readonly T[],
  sourceRepoId: string,
  targetRepoId: string,
): T[] {
  if (sourceRepoId === targetRepoId) return [...tabs];
  const from = tabs.findIndex((tab) => tab.repoId === sourceRepoId);
  const to = tabs.findIndex((tab) => tab.repoId === targetRepoId);
  if (from < 0 || to < 0) return [...tabs];
  const next = [...tabs];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function nextActiveAfterClose<T extends { repoId: string }>(
  tabs: readonly T[],
  activeRepoId: string | null,
  closingRepoIds: Iterable<string>,
): string | null {
  const closing = new Set(closingRepoIds);
  if (activeRepoId && !closing.has(activeRepoId)) return activeRepoId;
  const remaining = tabs.filter((tab) => !closing.has(tab.repoId));
  if (remaining.length === 0) return null;
  const activeIndex = activeRepoId
    ? tabs.findIndex((tab) => tab.repoId === activeRepoId)
    : -1;
  if (activeIndex >= 0) {
    for (let index = activeIndex + 1; index < tabs.length; index += 1) {
      if (!closing.has(tabs[index].repoId)) return tabs[index].repoId;
    }
    for (let index = activeIndex - 1; index >= 0; index -= 1) {
      if (!closing.has(tabs[index].repoId)) return tabs[index].repoId;
    }
  }
  return remaining[0]?.repoId ?? null;
}

export function parentDirectoryLabel(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  if (!normalized) return path;
  if (/^[A-Za-z]:$/.test(normalized)) return path;
  const parts = normalized.split(/[\\/]/);
  if (parts.length < 2) return normalized;
  const parent = parts[parts.length - 2];
  if (!parent) return normalized;
  return parent;
}

export function duplicateRepoNames(
  repos: readonly { info: { name: string } }[],
): Set<string> {
  const counts = new Map<string, number>();
  for (const repo of repos) {
    counts.set(repo.info.name, (counts.get(repo.info.name) ?? 0) + 1);
  }
  return new Set(
    [...counts.entries()]
      .filter(([, count]) => count > 1)
      .map(([name]) => name),
  );
}
