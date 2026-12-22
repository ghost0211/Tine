import { create } from "zustand";
import type {
  AppError,
  DiffViewMode,
  GraphScope,
  GraphSortOrder,
  OpenedRepo,
} from "@/lib/types";

const RECENT_REPOS_KEY = "tine:recent-repos:v1";
const MAX_RECENT_REPOS = 10;

export type MainViewMode = "graph" | "changes";

function loadRecentRepos(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_REPOS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

function persistRecentRepos(paths: string[]): void {
  try {
    localStorage.setItem(RECENT_REPOS_KEY, JSON.stringify(paths));
  } catch {
    // Ignore storage quota errors
  }
}

interface UiState {
  openRepos: OpenedRepo[];
  activeRepoId: string | null;
  recentRepoPaths: string[];
  activeView: MainViewMode;
  selectedCommitOid: string | null;
  graphRevealOid: string | null;
  pendingChangesPath: string | null;
  pendingCommitFile: { oid: string; path: string } | null;
  graphScope: GraphScope;
  graphSort: GraphSortOrder;
  graphSearch: string;
  diffViewMode: DiffViewMode;
  commandLogOpen: boolean;
  lastError: AppError | null;

  upsertOpenedRepo: (repo: OpenedRepo) => void;
  removeOpenedRepo: (repoId: string) => void;
  setActiveRepoId: (repoId: string | null) => void;
  setActiveView: (view: MainViewMode) => void;
  setSelectedCommitOid: (oid: string | null) => void;
  setGraphRevealOid: (oid: string | null) => void;
  setPendingChangesPath: (path: string | null) => void;
  updateRepoOverview: (repo: OpenedRepo) => void;
  setGraphScope: (scope: GraphScope) => void;
  setGraphSort: (sort: GraphSortOrder) => void;
  setGraphSearch: (search: string) => void;
  setDiffViewMode: (mode: DiffViewMode) => void;
  toggleCommandLog: () => void;
  setLastError: (err: AppError | null) => void;
}

export const useUiStore = create<UiState>((set) => ({
  openRepos: [],
  activeRepoId: null,
  recentRepoPaths: loadRecentRepos(),
  activeView: "graph",
  selectedCommitOid: null,
  graphRevealOid: null,
  pendingChangesPath: null,
  pendingCommitFile: null,
  graphScope: "allRefs",
  graphSort: "commitTime",
  graphSearch: "",
  diffViewMode: "unified",
  commandLogOpen: false,
  lastError: null,

  upsertOpenedRepo: (repo) =>
    set((state) => {
      const exists = state.openRepos.some((r) => r.repoId === repo.repoId);
      const openRepos = exists
        ? state.openRepos.map((r) => (r.repoId === repo.repoId ? repo : r))
        : [...state.openRepos, repo];

      const recentRepoPaths = [
        repo.info.rootPath,
        ...state.recentRepoPaths.filter((p) => p !== repo.info.rootPath),
      ].slice(0, MAX_RECENT_REPOS);
      persistRecentRepos(recentRepoPaths);

      return {
        openRepos,
        activeRepoId: repo.repoId,
        recentRepoPaths,
        selectedCommitOid: null,
        graphRevealOid: null,
        pendingChangesPath: null,
        pendingCommitFile: null,
        lastError: null,
      };
    }),

  removeOpenedRepo: (repoId) =>
    set((state) => {
      const openRepos = state.openRepos.filter((r) => r.repoId !== repoId);
      const activeRepoId =
        state.activeRepoId === repoId ? (openRepos[0]?.repoId ?? null) : state.activeRepoId;
      return {
        openRepos,
        activeRepoId,
        selectedCommitOid: null,
        graphRevealOid: null,
        pendingChangesPath: null,
        pendingCommitFile: null,
      };
    }),

  setActiveRepoId: (repoId) => set({ activeRepoId: repoId, selectedCommitOid: null, graphRevealOid: null, pendingChangesPath: null, pendingCommitFile: null }),
  setActiveView: (activeView) => set({ activeView }),
  setSelectedCommitOid: (selectedCommitOid) => set({ selectedCommitOid }),
  setGraphRevealOid: (graphRevealOid) => set({ graphRevealOid }),
  setPendingChangesPath: (pendingChangesPath) => set({ pendingChangesPath }),
  updateRepoOverview: (repo) =>
    set((state) => ({
      openRepos: state.openRepos.map((existing) =>
        existing.repoId === repo.repoId ? repo : existing,
      ),
    })),
  setGraphScope: (graphScope) => set({ graphScope, selectedCommitOid: null }),
  setGraphSort: (graphSort) => set({ graphSort, selectedCommitOid: null }),
  setGraphSearch: (graphSearch) => set({ graphSearch }),
  setDiffViewMode: (diffViewMode) => set({ diffViewMode }),
  toggleCommandLog: () => set((s) => ({ commandLogOpen: !s.commandLogOpen })),
  setLastError: (lastError) => set({ lastError }),
}));
