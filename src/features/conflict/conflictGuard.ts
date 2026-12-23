import { create } from "zustand";

interface DirtyEntry {
  path: string;
}

export interface PendingLeaveEntry {
  repoId: string;
  path: string;
}

export interface PendingLeave {
  repoId: string;
  path: string;
  purpose: string;
  proceed: () => void;
  cancel?: () => void;
  entries: PendingLeaveEntry[];
}

interface ConflictGuardState {
  dirty: Record<string, DirtyEntry>;
  pendingLeave: PendingLeave | null;
  setDirty: (repoId: string, path: string, dirty: boolean) => void;
  clearRepo: (repoId: string) => void;
  requestLeave: (
    repoId: string,
    purpose: string,
    proceed: () => void,
    cancel?: () => void,
  ) => boolean;
  requestLeaveMany: (
    repoIds: readonly string[],
    purpose: string,
    proceed: () => void,
    cancel?: () => void,
  ) => boolean;
  confirmLeave: () => void;
  cancelLeave: () => void;
}

export const useConflictGuardStore = create<ConflictGuardState>((set, get) => ({
  dirty: {},
  pendingLeave: null,
  setDirty: (repoId, path, dirty) =>
    set((state) => {
      const next = { ...state.dirty };
      if (dirty) {
        next[repoId] = { path };
      } else if (next[repoId]?.path === path) {
        delete next[repoId];
      } else {
        return state;
      }
      return { dirty: next };
    }),
  clearRepo: (repoId) =>
    set((state) => {
      if (!(repoId in state.dirty)) return state;
      const next = { ...state.dirty };
      delete next[repoId];
      return { dirty: next };
    }),
  requestLeaveMany: (repoIds, purpose, proceed, cancel) => {
    const dirty = get().dirty;
    const entries: PendingLeaveEntry[] = [];
    const seen = new Set<string>();
    for (const repoId of repoIds) {
      if (seen.has(repoId)) continue;
      seen.add(repoId);
      const entry = dirty[repoId];
      if (entry) entries.push({ repoId, path: entry.path });
    }
    if (entries.length === 0) {
      proceed();
      return true;
    }
    set({
      pendingLeave: {
        repoId: entries[0].repoId,
        path: entries[0].path,
        purpose,
        proceed,
        cancel,
        entries,
      },
    });
    return false;
  },
  requestLeave: (repoId, purpose, proceed, cancel) =>
    get().requestLeaveMany([repoId], purpose, proceed, cancel),
  confirmLeave: () => {
    const pending = get().pendingLeave;
    if (!pending) return;
    // Opening another repo may fail, or navigation may keep the editor mounted.
    // The editor clears dirty state on save or unmount.
    set({ pendingLeave: null });
    pending.proceed();
  },
  cancelLeave: () => {
    const pending = get().pendingLeave;
    if (!pending) return;
    set({ pendingLeave: null });
    pending.cancel?.();
  },
}));

export function guardConflictLeave(
  repoId: string | null | undefined,
  purpose: string,
  proceed: () => void,
  cancel?: () => void,
): boolean {
  if (!repoId) {
    proceed();
    return true;
  }
  return useConflictGuardStore
    .getState()
    .requestLeave(repoId, purpose, proceed, cancel);
}

export function guardConflictLeaveMany(
  repoIds: readonly string[],
  purpose: string,
  proceed: () => void,
  cancel?: () => void,
): boolean {
  if (repoIds.length === 0) {
    proceed();
    return true;
  }
  return useConflictGuardStore
    .getState()
    .requestLeaveMany(repoIds, purpose, proceed, cancel);
}
