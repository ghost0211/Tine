import { create } from "zustand";

interface DirtyEntry {
  path: string;
}

export interface PendingLeave {
  repoId: string;
  path: string;
  purpose: string;
  proceed: () => void;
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
      if (dirty) next[repoId] = { path };
      else delete next[repoId];
      return { dirty: next };
    }),
  clearRepo: (repoId) =>
    set((state) => {
      if (!(repoId in state.dirty)) return state;
      const next = { ...state.dirty };
      delete next[repoId];
      return { dirty: next };
    }),
  requestLeave: (repoId, purpose, proceed) => {
    const entry = get().dirty[repoId];
    if (!entry) {
      proceed();
      return true;
    }
    set({
      pendingLeave: {
        repoId,
        path: entry.path,
        purpose,
        proceed,
      },
    });
    return false;
  },
  confirmLeave: () => {
    const pending = get().pendingLeave;
    if (!pending) return;
    // Opening another repo may fail, or navigation may keep the editor mounted.
    // The editor clears dirty state on save or unmount.
    set({ pendingLeave: null });
    pending.proceed();
  },
  cancelLeave: () => set({ pendingLeave: null }),
}));

export function guardConflictLeave(
  repoId: string | null | undefined,
  purpose: string,
  proceed: () => void,
): boolean {
  if (!repoId) {
    proceed();
    return true;
  }
  return useConflictGuardStore
    .getState()
    .requestLeave(repoId, purpose, proceed);
}
