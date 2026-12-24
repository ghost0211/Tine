import { create } from "zustand";
import type {
  AppError,
  DiffViewMode,
  GraphScope,
  GraphSortOrder,
  OpenedRepo,
  RepoOperationState,
} from "@/lib/types";
import {
  createRepoWorkspace,
  nextActiveAfterClose,
  reorderTabs,
  type ChangesSelection,
  type RepoWorkspaceState,
} from "@/lib/workspaceModel";

export type MainViewMode = "graph" | "changes";

export interface RepoRuntimeState {
  changesCount: number;
  conflictCount: number;
  operation: RepoOperationState | null;
  taskLabel: string | null;
  pendingRefresh: boolean;
  backgroundNotice: string | null;
}

export function createRepoRuntime(): RepoRuntimeState {
  return {
    changesCount: 0,
    conflictCount: 0,
    operation: null,
    taskLabel: null,
    pendingRefresh: false,
    backgroundNotice: null,
  };
}

const EMPTY_WORKSPACE = createRepoWorkspace();
const EMPTY_RUNTIME: RepoRuntimeState = createRepoRuntime();

export function getWorkspaceOrDefault(
  workspaces: Record<string, RepoWorkspaceState>,
  repoId: string | null | undefined,
): RepoWorkspaceState {
  if (!repoId) return EMPTY_WORKSPACE;
  return workspaces[repoId] ?? EMPTY_WORKSPACE;
}

export function useRepoWorkspace(repoId: string | null | undefined) {
  return useUiStore((state) => getWorkspaceOrDefault(state.workspaces, repoId));
}

export function useRepoRuntime(repoId: string | null | undefined) {
  return useUiStore((state) =>
    repoId ? (state.repoRuntime[repoId] ?? EMPTY_RUNTIME) : EMPTY_RUNTIME,
  );
}

interface UiState {
  openRepos: OpenedRepo[];
  activeRepoId: string | null;
  workspaces: Record<string, RepoWorkspaceState>;
  repoRuntime: Record<string, RepoRuntimeState>;
  repoErrors: Record<string, AppError>;
  commandLogOpen: boolean;
  lastError: AppError | null;
  quickSwitcherOpen: boolean;
  commandPaletteOpen: boolean;
  repoManagerOpen: boolean;

  upsertOpenedRepo: (
    repo: OpenedRepo,
    options?: { activate?: boolean; workspace?: RepoWorkspaceState },
  ) => void;
  removeOpenedRepo: (repoId: string) => void;
  setActiveRepoId: (repoId: string | null) => void;
  reorderOpenRepos: (sourceRepoId: string, targetRepoId: string) => void;
  setOpenReposOrder: (repoIds: readonly string[]) => void;
  updateWorkspace: (
    repoId: string,
    patch:
      | Partial<RepoWorkspaceState>
      | ((workspace: RepoWorkspaceState) => Partial<RepoWorkspaceState>),
  ) => void;
  updateRepoOverview: (repo: OpenedRepo) => void;

  // Active-workspace convenience actions kept for existing call sites.
  setActiveView: (view: MainViewMode) => void;
  setSelectedCommitOid: (oid: string | null) => void;
  setGraphRevealOid: (oid: string | null) => void;
  setPendingChangesPath: (path: string | null) => void;
  setPendingCommitFile: (file: { oid: string; path: string } | null) => void;
  setGraphScope: (scope: GraphScope) => void;
  setGraphSort: (sort: GraphSortOrder) => void;
  setGraphSearch: (search: string) => void;
  setDiffViewMode: (mode: DiffViewMode) => void;
  selectChangesFile: (selection: ChangesSelection | null) => void;

  updateRepoRuntime: (
    repoId: string,
    patch:
      | Partial<RepoRuntimeState>
      | ((runtime: RepoRuntimeState) => Partial<RepoRuntimeState>),
  ) => void;
  clearRepoRuntime: (repoId: string) => void;
  setRepoError: (repoId: string, error: AppError | null) => void;
  setLastError: (error: AppError | null) => void;
  toggleCommandLog: () => void;
  setCommandLogOpen: (open: boolean) => void;
  setQuickSwitcherOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setRepoManagerOpen: (open: boolean) => void;
}

function sameRuntime(a: RepoRuntimeState, b: RepoRuntimeState): boolean {
  return (
    a.changesCount === b.changesCount &&
    a.conflictCount === b.conflictCount &&
    a.taskLabel === b.taskLabel &&
    a.pendingRefresh === b.pendingRefresh &&
    a.backgroundNotice === b.backgroundNotice &&
    JSON.stringify(a.operation) === JSON.stringify(b.operation)
  );
}

export const useUiStore = create<UiState>((set, get) => ({
  openRepos: [],
  activeRepoId: null,
  workspaces: {},
  repoRuntime: {},
  repoErrors: {},
  commandLogOpen: false,
  lastError: null,
  quickSwitcherOpen: false,
  commandPaletteOpen: false,
  repoManagerOpen: false,

  upsertOpenedRepo: (repo, options) => {
    set((state) => {
      const activate = options?.activate !== false;
      const exists = state.openRepos.some((r) => r.repoId === repo.repoId);
      const openRepos = exists
        ? state.openRepos.map((r) => (r.repoId === repo.repoId ? repo : r))
        : [...state.openRepos, repo];
      const workspaces = exists
        ? state.workspaces
        : {
            ...state.workspaces,
            [repo.repoId]: options?.workspace ?? createRepoWorkspace(),
          };
      const repoRuntime = exists
        ? state.repoRuntime
        : { ...state.repoRuntime, [repo.repoId]: createRepoRuntime() };
      const nextActive =
        activate || state.activeRepoId === null ? repo.repoId : state.activeRepoId;
      const activeError = nextActive
        ? (state.repoErrors[nextActive] ?? null)
        : null;
      return {
        openRepos,
        workspaces,
        repoRuntime,
        activeRepoId: nextActive,
        lastError: activeError,
      };
    });
  },

  removeOpenedRepo: (repoId) => {
    set((state) => {
      const nextActive = nextActiveAfterClose(state.openRepos, state.activeRepoId, [
        repoId,
      ]);
      const openRepos = state.openRepos.filter((repo) => repo.repoId !== repoId);
      const workspaces = { ...state.workspaces };
      delete workspaces[repoId];
      const repoRuntime = { ...state.repoRuntime };
      delete repoRuntime[repoId];
      const repoErrors = { ...state.repoErrors };
      delete repoErrors[repoId];
      return {
        openRepos,
        workspaces,
        repoRuntime,
        repoErrors,
        activeRepoId: nextActive,
        lastError: nextActive ? (repoErrors[nextActive] ?? null) : null,
      };
    });
  },

  setActiveRepoId: (repoId) => {
    set((state) => {
      if (repoId !== null && !state.openRepos.some((repo) => repo.repoId === repoId)) {
        return state;
      }
      if (state.activeRepoId === repoId) return state;
      return {
        activeRepoId: repoId,
        lastError: repoId ? (state.repoErrors[repoId] ?? null) : null,
      };
    });
  },

  reorderOpenRepos: (sourceRepoId, targetRepoId) => {
    set((state) => ({
      openRepos: reorderTabs(state.openRepos, sourceRepoId, targetRepoId),
    }));
  },

  setOpenReposOrder: (repoIds) => {
    set((state) => {
      if (repoIds.length !== state.openRepos.length) return state;
      const byId = new Map(state.openRepos.map((repo) => [repo.repoId, repo]));
      const next = repoIds
        .map((repoId) => byId.get(repoId))
        .filter((repo): repo is OpenedRepo => Boolean(repo));
      if (next.length !== state.openRepos.length) return state;
      if (next.every((repo, index) => repo.repoId === state.openRepos[index].repoId)) {
        return state;
      }
      return { openRepos: next };
    });
  },

  updateWorkspace: (repoId, patch) => {
    set((state) => {
      const current = state.workspaces[repoId];
      if (!current) return state;
      const nextPatch = typeof patch === "function" ? patch(current) : patch;
      if (Object.keys(nextPatch).length === 0) return state;
      return {
        workspaces: {
          ...state.workspaces,
          [repoId]: { ...current, ...nextPatch },
        },
      };
    });
  },

  updateRepoOverview: (repo) => {
    set((state) => {
      if (!state.openRepos.some((existing) => existing.repoId === repo.repoId)) {
        return state;
      }
      return {
        openRepos: state.openRepos.map((existing) =>
          existing.repoId === repo.repoId
            ? { ...existing, ...repo, repoId: existing.repoId }
            : existing,
        ),
      };
    });
  },

  setActiveView: (view) => {
    const state = get();
    if (!state.activeRepoId) return;
    state.updateWorkspace(state.activeRepoId, { activeView: view });
  },

  setSelectedCommitOid: (oid) => {
    const state = get();
    if (!state.activeRepoId) return;
    state.updateWorkspace(state.activeRepoId, { selectedCommitOid: oid });
  },

  setGraphRevealOid: (oid) => {
    const state = get();
    if (!state.activeRepoId) return;
    state.updateWorkspace(state.activeRepoId, { graphRevealOid: oid });
  },

  setPendingChangesPath: (path) => {
    const state = get();
    if (!state.activeRepoId) return;
    state.updateWorkspace(state.activeRepoId, { pendingChangesPath: path });
  },

  setPendingCommitFile: (file) => {
    const state = get();
    if (!state.activeRepoId) return;
    state.updateWorkspace(state.activeRepoId, { pendingCommitFile: file });
  },

  setGraphScope: (scope) => {
    const state = get();
    if (!state.activeRepoId) return;
    state.updateWorkspace(state.activeRepoId, {
      graphScope: scope,
      selectedCommitOid: null,
    });
  },

  setGraphSort: (sort) => {
    const state = get();
    if (!state.activeRepoId) return;
    state.updateWorkspace(state.activeRepoId, {
      graphSort: sort,
      selectedCommitOid: null,
    });
  },

  setGraphSearch: (search) => {
    const state = get();
    if (!state.activeRepoId) return;
    state.updateWorkspace(state.activeRepoId, { graphSearch: search });
  },

  setDiffViewMode: (mode) => {
    const state = get();
    if (!state.activeRepoId) return;
    state.updateWorkspace(state.activeRepoId, { diffViewMode: mode });
  },

  selectChangesFile: (selection) => {
    const state = get();
    if (!state.activeRepoId) return;
    state.updateWorkspace(state.activeRepoId, {
      changesSelection: selection,
    });
  },

  updateRepoRuntime: (repoId, patch) => {
    set((state) => {
      if (!state.openRepos.some((repo) => repo.repoId === repoId)) {
        return state;
      }
      const current = state.repoRuntime[repoId] ?? createRepoRuntime();
      const nextPatch = typeof patch === "function" ? patch(current) : patch;
      const next = { ...current, ...nextPatch };
      if (sameRuntime(current, next) && state.repoRuntime[repoId]) return state;
      return {
        repoRuntime: { ...state.repoRuntime, [repoId]: next },
      };
    });
  },

  clearRepoRuntime: (repoId) => {
    set((state) => {
      if (!(repoId in state.repoRuntime)) return state;
      const repoRuntime = { ...state.repoRuntime };
      delete repoRuntime[repoId];
      return { repoRuntime };
    });
  },

  setRepoError: (repoId, error) => {
    set((state) => {
      if (!state.openRepos.some((repo) => repo.repoId === repoId)) {
        return state;
      }
      const repoErrors = { ...state.repoErrors };
      if (error) repoErrors[repoId] = error;
      else delete repoErrors[repoId];
      return {
        repoErrors,
        ...(state.activeRepoId === repoId ? { lastError: error } : {}),
      };
    });
  },

  setLastError: (error) => {
    set((state) => {
      const active = state.activeRepoId;
      if (!active) return { lastError: error };
      const repoErrors = { ...state.repoErrors };
      if (error) repoErrors[active] = error;
      else delete repoErrors[active];
      return { repoErrors, lastError: error };
    });
  },

  toggleCommandLog: () => set((s) => ({ commandLogOpen: !s.commandLogOpen })),
  setCommandLogOpen: (open) => set({ commandLogOpen: open }),
  setQuickSwitcherOpen: (open) => set({ quickSwitcherOpen: open }),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setRepoManagerOpen: (open) => set({ repoManagerOpen: open }),
}));
