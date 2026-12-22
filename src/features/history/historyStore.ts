import { create } from "zustand";
import type { FileHistoryEntry } from "@/lib/types";
import {
  createHistoryWorkspace,
  type HistoryTab,
  type HistoryWorkspace,
  type OpenHistoryInput,
} from "./historyModel";

interface HistoryStoreState {
  workspace: HistoryWorkspace | null;
  suspended: HistoryWorkspace | null;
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

export const useHistoryStore = create<HistoryStoreState>((set, get) => ({
  workspace: null,
  suspended: null,

  open: (input) => {
    const workspace = createHistoryWorkspace(input);
    set({ workspace, suspended: null });
    return workspace;
  },

  close: () => set({ workspace: null }),

  patch: (repoId, workspaceId, patch) =>
    set((state) => {
      const workspace = state.workspace;
      if (!workspace || workspace.repoId !== repoId || workspace.id !== workspaceId) {
        return state;
      }
      const nextPatch =
        typeof patch === "function" ? patch(workspace) : patch;
      return { workspace: { ...workspace, ...nextPatch } };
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
    const workspace = get().workspace;
    if (!workspace || workspace.repoId !== repoId) return false;
    set({ suspended: workspace, workspace: null });
    return true;
  },

  resume: (repoId) => {
    const suspended = get().suspended;
    if (!suspended || suspended.repoId !== repoId) return false;
    set({ workspace: suspended, suspended: null });
    return true;
  },

  resetForRepo: (repoId) =>
    set((state) => ({
      workspace:
        state.workspace?.repoId === repoId ? null : state.workspace,
      suspended:
        state.suspended?.repoId === repoId ? null : state.suspended,
    })),

  clearExceptRepo: (repoId) =>
    set((state) => ({
      workspace:
        state.workspace && state.workspace.repoId !== repoId
          ? null
          : state.workspace,
      suspended:
        state.suspended && state.suspended.repoId !== repoId
          ? null
          : state.suspended,
    })),

  clear: () => set({ workspace: null, suspended: null }),
}));
