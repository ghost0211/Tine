import { create } from "zustand";
import type {
  FavoriteGroupRecord,
  ProxyConfig,
  RepoConfig,
  RepoConfigLoadResult,
} from "@/lib/types";
import {
  addFavorite,
  createFavoriteGroup,
  defaultRepoConfig,
  deleteFavoriteGroup,
  isFavorite,
  mergeLegacyRecent,
  moveFavoriteGroup,
  normalizeRepoConfig,
  recordRecentOpened,
  removeFavorite,
  removeRecentRepo,
  renameFavoriteGroup,
  setRestoreWorkspace,
  toggleFavorite,
} from "@/lib/configModel";

interface RepoConfigState {
  config: RepoConfig;
  loaded: boolean;
  notice: string | null;
  missingPaths: string[];
  hydrate: (
    result: RepoConfigLoadResult | RepoConfig,
    legacyRecentPaths?: readonly string[],
    fallbackNotice?: string | null,
  ) => void;
  setLoaded: (loaded: boolean) => void;
  setNotice: (notice: string | null) => void;
  setConfig: (updater: (config: RepoConfig) => RepoConfig) => void;
  recordRecent: (path: string, name: string) => void;
  removeRecent: (path: string) => void;
  toggleFavorite: (path: string, name: string) => void;
  addFavorite: (path: string, name: string, groupId?: string | null) => void;
  removeFavorite: (path: string) => void;
  moveFavorite: (path: string, groupId: string | null) => void;
  createGroup: (name: string, id?: string) => FavoriteGroupRecord | null;
  renameGroup: (groupId: string, name: string) => void;
  deleteGroup: (groupId: string) => void;
  setRestoreWorkspace: (restore: boolean) => void;
  setRepoProxy: (path: string, proxy: ProxyConfig | null) => void;
  markMissing: (path: string) => void;
  clearMissing: (path: string) => void;
  reset: () => void;
}

export const useRepoConfigStore = create<RepoConfigState>((set, get) => ({
  config: defaultRepoConfig(),
  loaded: false,
  notice: null,
  missingPaths: [],

  hydrate: (result, legacyRecentPaths = [], fallbackNotice = null) => {
    const rawConfig =
      typeof result === "object" && result !== null && "config" in result
        ? (result as RepoConfigLoadResult).config
        : (result as RepoConfig);
    let config = normalizeRepoConfig(rawConfig);
    let changed = false;
    if (legacyRecentPaths.length > 0) {
      const merged = mergeLegacyRecent(config, legacyRecentPaths);
      config = merged.config;
      changed = merged.changed;
    }
    if (changed) config = { ...config };
    const notice =
      (typeof result === "object" && result !== null && "notice" in result
        ? (result as RepoConfigLoadResult).notice
        : null) ??
      fallbackNotice ??
      null;
    const missingPaths =
      typeof result === "object" && result !== null && "missingPaths" in result
        ? [...(result as RepoConfigLoadResult).missingPaths]
        : [];
    set({ config, notice: notice || fallbackNotice, missingPaths, loaded: false });
  },

  setLoaded: (loaded) => set({ loaded }),

  setNotice: (notice) => set({ notice }),

  setConfig: (updater) =>
    set((state) => ({ config: updater(state.config) })),

  recordRecent: (path, name) =>
    set((state) => ({
      config: recordRecentOpened(state.config, path, name),
      missingPaths: state.missingPaths.filter((item) => item !== path),
    })),

  removeRecent: (path) =>
    set((state) => ({
      config: removeRecentRepo(state.config, path),
    })),

  toggleFavorite: (path, name) =>
    set((state) => ({
      config: toggleFavorite(state.config, path, name),
    })),

  addFavorite: (path, name, groupId = null) =>
    set((state) => ({
      config: addFavorite(state.config, path, name, groupId),
    })),

  removeFavorite: (path) =>
    set((state) => ({
      config: removeFavorite(state.config, path),
    })),

  moveFavorite: (path, groupId) =>
    set((state) => ({
      config: moveFavoriteGroup(state.config, path, groupId),
    })),

  createGroup: (name, id) => {
    const result = createFavoriteGroup(get().config, name, id);
    if (!result.group) return null;
    set({ config: result.config });
    return result.group;
  },

  renameGroup: (groupId, name) =>
    set((state) => ({
      config: renameFavoriteGroup(state.config, groupId, name),
    })),

  deleteGroup: (groupId) =>
    set((state) => ({
      config: deleteFavoriteGroup(state.config, groupId),
    })),

  setRestoreWorkspace: (restore) =>
    set((state) => ({
      config: setRestoreWorkspace(state.config, restore),
    })),

  setRepoProxy: (path, proxy) =>
    set((state) => {
      const repoSettings = { ...state.config.repoSettings };
      const existing = repoSettings[path] ? { ...repoSettings[path] } : {};
      if (!proxy || proxy.mode === "followSystem") {
        delete existing.proxy;
        if (Object.keys(existing).length === 0) {
          delete repoSettings[path];
        } else {
          repoSettings[path] = existing;
        }
      } else {
        existing.proxy =
          proxy.mode === "custom"
            ? { mode: "custom", url: proxy.url ?? "" }
            : { mode: "disabled" };
        repoSettings[path] = existing;
      }
      return {
        config: {
          ...state.config,
          repoSettings,
        },
      };
    }),

  markMissing: (path) =>
    set((state) => ({
      missingPaths: state.missingPaths.includes(path)
        ? state.missingPaths
        : [...state.missingPaths, path],
    })),

  clearMissing: (path) =>
    set((state) => ({
      missingPaths: state.missingPaths.filter((item) => item !== path),
    })),

  reset: () =>
    set({
      config: defaultRepoConfig(),
      loaded: false,
      notice: null,
      missingPaths: [],
    }),
}));

export function repoIsFavorite(config: RepoConfig, path: string): boolean {
  return isFavorite(config, path);
}
