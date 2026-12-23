import { create } from "zustand";
import type { FileHistoryEntry, PersistedHistoryWorkspace } from "@/lib/types";
import {
  createHistoryWorkspace,
  restoreHistoryWorkspace,
  type HistoryTab,
  type HistoryWorkspace,
  type OpenHistoryInput,
} from "./historyModel";

export interface RepoHistoryEntry {
  workspace: HistoryWorkspace | null;
  suspended: HistoryWorkspace | null;
}

interface HistoryStoreState {
  activeRepoId: string | null;
  workspace: HistoryWorkspace | null;
  suspended: HistoryWorkspace | null;
  entries: Record<string, RepoHistoryEntry>;
  setActiveRepo: (repoId: string | null) => void;
  restoreForRepo: (
    repoId: string,
    history: PersistedHistoryWorkspace | unknown | null | undefined,
    suspended?: PersistedHistoryWorkspace | unknown | null | undefined,
  ) => void;
  detachSessionsForRepo: (repoId: string) => void;
  snapshotForRepo: (repoId: string) => RepoHistoryEntry | undefined;
  open: (input: OpenHistoryInput) => HistoryWorkspace;
  close: () => void;
  patch: (
    repoId: string,
    workspaceId: string,
    patch:
      | Partial<HistoryWorkspace>
      | ((workspace: HistoryWorkspace) => Partial<HistoryWorkspace>),
  ) => void;
  setSessionId: (repoId: string, workspaceId: string, sessionId: string | null) => void;
  setActiveTab: (repoId: string, workspaceId: string, tab: HistoryTab) => void;
  setHistoryScrollTop: (repoId: string, workspaceId: string, scrollTop: number) => void;
  autoSelectEntry: (
    repoId: string,
    workspaceId: string,
    entry: Pick<FileHistoryEntry, "oid" | "path">,
  ) => void;
  selectEntry: (
    repoId: string,
    workspaceId: string,
    entry: Pick<FileHistoryEntry, "oid" | "path">,
  ) => void;
  suspendForCommit: (repoId: string) => boolean;
  resume: (repoId: string) => boolean;
  resetForRepo: (repoId: string) => void;
  clearExceptRepo: (repoId: string | null) => void;
  clear: () => void;
}

function entriesWith(
  entries: Record<string, RepoHistoryEntry>,
  repoId: string,
  workspace: HistoryWorkspace | null,
  suspended: HistoryWorkspace | null,
): Record<string, RepoHistoryEntry> {
  if (!workspace && !suspended) {
    if (!(repoId in entries)) return entries;
    const next = { ...entries };
    delete next[repoId];
    return next;
  }
  return { ...entries, [repoId]: { workspace, suspended } };
}

function saveCurrent(state: HistoryStoreState): Record<string, RepoHistoryEntry> {
  if (!state.activeRepoId) return state.entries;
  return entriesWith(
    state.entries,
    state.activeRepoId,
    state.workspace,
    state.suspended,
  );
}

function updateWorkspaceById(
  workspace: HistoryWorkspace | null,
  workspaceId: string,
  patch:
    | Partial<HistoryWorkspace>
    | ((workspace: HistoryWorkspace) => Partial<HistoryWorkspace>),
): HistoryWorkspace | null {
  if (!workspace || workspace.id !== workspaceId) return workspace;
  const nextPatch = typeof patch === "function" ? patch(workspace) : patch;
  return { ...workspace, ...nextPatch };
}

export const useHistoryStore = create<HistoryStoreState>((set, get) => ({
  activeRepoId: null,
  workspace: null,
  suspended: null,
  entries: {},

  setActiveRepo: (repoId) =>
    set((state) => {
      if (state.activeRepoId === repoId) return state;
      const entries = saveCurrent(state);
      const target = repoId ? entries[repoId] : undefined;
      return {
        activeRepoId: repoId,
        workspace: target?.workspace ?? null,
        suspended: target?.suspended ?? null,
        entries,
      };
    }),

  restoreForRepo: (repoId, history, suspended) =>
    set((state) => {
      const workspace = history
        ? restoreHistoryWorkspace(history, repoId)
        : null;
      const suspendedWorkspace = suspended
        ? restoreHistoryWorkspace(suspended, repoId)
        : null;
      const entries = entriesWith(
        state.entries,
        repoId,
        workspace,
        suspendedWorkspace,
      );
      if (state.activeRepoId === repoId) {
        return { entries, workspace, suspended: suspendedWorkspace };
      }
      return { entries };
    }),

  detachSessionsForRepo: (repoId) =>
    set((state) => {
      const strip = (workspace: HistoryWorkspace | null) => {
        if (!workspace) return workspace;
        if (
          workspace.sessionId === null &&
          !workspace.changesForceLarge &&
          !workspace.fileForceLarge &&
          !workspace.blameForceLarge &&
          workspace.blameLineScrollRequest === null
        ) {
          return workspace;
        }
        return {
          ...workspace,
          sessionId: null,
          changesForceLarge: false,
          fileForceLarge: false,
          blameForceLarge: false,
          blameLineScrollRequest: null,
        };
      };
      let entries = state.entries;
      const existing = entries[repoId];
      if (existing) {
        entries = entriesWith(
          entries,
          repoId,
          strip(existing.workspace),
          strip(existing.suspended),
        );
      }
      if (state.activeRepoId === repoId) {
        const workspace = strip(state.workspace);
        const suspended = strip(state.suspended);
        entries = entriesWith(entries, repoId, workspace, suspended);
        return { entries, workspace, suspended };
      }
      return { entries };
    }),

  snapshotForRepo: (repoId) => {
    const state = get();
    if (state.activeRepoId === repoId) {
      return {
        workspace: state.workspace,
        suspended: state.suspended,
      };
    }
    return state.entries[repoId];
  },

  open: (input) => {
    const workspace = createHistoryWorkspace(input);
    set((state) => {
      const entries = saveCurrent(state);
      const nextEntries = entriesWith(
        entries,
        input.repoId,
        workspace,
        null,
      );
      return {
        activeRepoId: input.repoId,
        workspace,
        suspended: null,
        entries: nextEntries,
      };
    });
    return workspace;
  },

  close: () =>
    set((state) => {
      const entries = entriesWith(
        saveCurrent(state),
        state.activeRepoId ?? "",
        null,
        state.suspended,
      );
      return { workspace: null, entries };
    }),

  patch: (repoId, workspaceId, patch) =>
    set((state) => {
      let changed = false;
      let workspace = state.workspace;
      let suspended = state.suspended;
      if (state.activeRepoId === repoId) {
        const nextWorkspace = updateWorkspaceById(workspace, workspaceId, patch);
        const nextSuspended = updateWorkspaceById(suspended, workspaceId, patch);
        if (nextWorkspace !== workspace || nextSuspended !== suspended) {
          workspace = nextWorkspace;
          suspended = nextSuspended;
          changed = true;
        }
      }
      const existing = state.entries[repoId];
      let entry = existing;
      if (entry && !(state.activeRepoId === repoId)) {
        const nextWorkspace = updateWorkspaceById(
          entry.workspace,
          workspaceId,
          patch,
        );
        const nextSuspended = updateWorkspaceById(
          entry.suspended,
          workspaceId,
          patch,
        );
        if (
          nextWorkspace !== entry.workspace ||
          nextSuspended !== entry.suspended
        ) {
          entry = { workspace: nextWorkspace, suspended: nextSuspended };
          changed = true;
        }
      }
      if (!changed) return state;
      let entries = state.entries;
      if (state.activeRepoId === repoId) {
        entries = entriesWith(entries, repoId, workspace, suspended);
      } else if (entry) {
        entries = { ...entries, [repoId]: entry };
      }
      return { workspace, suspended, entries };
    }),

  setSessionId: (repoId, workspaceId, sessionId) => {
    get().patch(repoId, workspaceId, { sessionId });
  },

  setActiveTab: (repoId, workspaceId, activeTab) => {
    get().patch(repoId, workspaceId, { activeTab });
  },

  setHistoryScrollTop: (repoId, workspaceId, historyScrollTop) => {
    get().patch(repoId, workspaceId, { historyScrollTop });
  },

  autoSelectEntry: (repoId, workspaceId, entry) => {
    get().patch(repoId, workspaceId, (workspace) => ({
      selectedEntryOid: entry.oid,
      selectedEntryPath: entry.path,
      diffParentIndex: null,
      changesForceLarge: false,
      changesOverride: null,
      fileForceLarge: false,
      fileOverride: null,
      blameSelectedLine: null,
      blameNotice: null,
      blameLineScrollRequest: null,
      blameForceLarge: false,
      blameTarget:
        workspace.blameTarget ?? {
          mode: "commit",
          oid: entry.oid,
          path: entry.path,
        },
    }));
  },

  selectEntry: (repoId, workspaceId, entry) => {
    get().patch(repoId, workspaceId, {
      selectedEntryOid: entry.oid,
      selectedEntryPath: entry.path,
      diffParentIndex: null,
      changesForceLarge: false,
      changesOverride: null,
      fileForceLarge: false,
      fileOverride: null,
      blameTarget: { mode: "commit", oid: entry.oid, path: entry.path },
      blameTrail: [],
      blameForceLarge: false,
      blameSelectedLine: null,
      blameNotice: null,
      blameLineScrollRequest: null,
    });
  },

  suspendForCommit: (repoId) => {
    const state = get();
    if (!state.workspace || state.workspace.repoId !== repoId) return false;
    const workspace = state.workspace;
    const suspended = workspace;
    set({
      workspace: null,
      suspended,
      entries: entriesWith(state.entries, repoId, null, suspended),
    });
    return true;
  },

  resume: (repoId) => {
    const state = get();
    if (!state.suspended || state.suspended.repoId !== repoId) return false;
    const workspace = state.suspended;
    set({
      workspace,
      suspended: null,
      entries: entriesWith(state.entries, repoId, workspace, null),
    });
    return true;
  },

  resetForRepo: (repoId) =>
    set((state) => {
      const entries = { ...state.entries };
      delete entries[repoId];
      if (state.activeRepoId === repoId) {
        return {
          entries,
          workspace: null,
          suspended: null,
          activeRepoId: null,
        };
      }
      return { entries };
    }),

  clearExceptRepo: (repoId) =>
    set((state) => {
      const existing =
        repoId && state.entries[repoId]
          ? state.entries[repoId]
          : repoId && state.activeRepoId === repoId
            ? { workspace: state.workspace, suspended: state.suspended }
            : null;
      if (!repoId || !existing) {
        return {
          entries: {},
          activeRepoId:
            state.activeRepoId && state.activeRepoId !== repoId
              ? null
              : state.activeRepoId,
          workspace:
            state.activeRepoId && state.activeRepoId !== repoId
              ? null
              : state.workspace,
          suspended:
            state.activeRepoId && state.activeRepoId !== repoId
              ? null
              : state.suspended,
        };
      }
      const entries = { [repoId]: existing };
      if (state.activeRepoId === repoId) {
        return { entries };
      }
      return {
        entries,
        activeRepoId: null,
        workspace: null,
        suspended: null,
      };
    }),

  clear: () =>
    set({
      activeRepoId: null,
      workspace: null,
      suspended: null,
      entries: {},
    }),
}));
