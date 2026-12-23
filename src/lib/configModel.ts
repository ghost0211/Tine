import type {
  FavoriteGroupRecord,
  FavoriteRepoRecord,
  PersistedHistoryWorkspace,
  PersistedWorkspace,
  RecentRepoRecord,
  RepoConfig,
} from "@/lib/types";
import {
  normalizePersistedWorkspace,
  workspaceToPersisted,
  type RepoWorkspaceState,
} from "@/lib/workspaceModel";
import {
  normalizePersistedHistory,
  serializeHistoryWorkspace,
  type HistoryWorkspace,
} from "@/features/history/historyModel";

export const REPO_CONFIG_VERSION = 1;
export const MAX_RECENT_REPOS = 30;

export function defaultRepoConfig(): RepoConfig {
  return {
    version: REPO_CONFIG_VERSION,
    recent: [],
    favorites: [],
    groups: [],
    openTabs: [],
    activeTabPath: null,
    restoreWorkspace: true,
    workspaces: {},
    repoSettings: {},
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let trimmed = value.trim();
  if (!trimmed) return null;
  // Remove trailing separators except filesystem roots.
  if (!/^[A-Za-z]:[\\/]$/.test(trimmed) && trimmed !== "/" && trimmed !== "\\") {
    trimmed = trimmed.replace(/[\\/]+$/, "");
  }
  return trimmed || null;
}

function cleanName(value: unknown, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 200) : fallback;
}

function fallbackName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function normalizeRepoConfig(raw: unknown): RepoConfig {
  const base = defaultRepoConfig();
  if (!isRecord(raw)) return base;
  const version =
    typeof raw.version === "number" && Number.isFinite(raw.version)
      ? Math.floor(raw.version)
      : REPO_CONFIG_VERSION;
  if (version > REPO_CONFIG_VERSION) return base;

  const groups: FavoriteGroupRecord[] = [];
  const groupIds = new Set<string>();
  if (Array.isArray(raw.groups)) {
    for (const item of raw.groups) {
      if (!isRecord(item)) continue;
      const id = typeof item.id === "string" ? item.id.trim().slice(0, 128) : "";
      const name = cleanName(item.name);
      if (!id || !name || groupIds.has(id)) continue;
      groupIds.add(id);
      groups.push({ id, name });
    }
  }

  const recent: RecentRepoRecord[] = [];
  const recentSeen = new Set<string>();
  if (Array.isArray(raw.recent)) {
    for (const item of raw.recent) {
      const pathCandidate =
        typeof item === "string" ? item : isRecord(item) ? item.path : null;
      const path = cleanPath(pathCandidate);
      if (!path || recentSeen.has(path)) continue;
      recentSeen.add(path);
      const name =
        isRecord(item) && typeof item.name === "string"
          ? cleanName(item.name, fallbackName(path))
          : fallbackName(path);
      const lastOpenedAt =
        isRecord(item) &&
        typeof item.lastOpenedAt === "number" &&
        Number.isFinite(item.lastOpenedAt) &&
        item.lastOpenedAt >= 0
          ? Math.floor(item.lastOpenedAt)
          : null;
      recent.push({ path, name, lastOpenedAt });
      if (recent.length >= 50) break;
    }
  }

  const favorites: FavoriteRepoRecord[] = [];
  const favoriteSeen = new Set<string>();
  if (Array.isArray(raw.favorites)) {
    for (const item of raw.favorites) {
      const path = cleanPath(
        typeof item === "string" ? item : isRecord(item) ? item.path : null,
      );
      if (!path || favoriteSeen.has(path)) continue;
      favoriteSeen.add(path);
      const name = cleanName(
        isRecord(item) ? item.name : null,
        fallbackName(path),
      );
      const groupId =
        isRecord(item) &&
        typeof item.groupId === "string" &&
        groupIds.has(item.groupId)
          ? item.groupId
          : null;
      favorites.push({ path, name, groupId });
    }
  }

  const openTabs: string[] = [];
  const openSeen = new Set<string>();
  if (Array.isArray(raw.openTabs)) {
    for (const item of raw.openTabs) {
      const path = cleanPath(
        typeof item === "string" ? item : isRecord(item) ? item.path : null,
      );
      if (!path || openSeen.has(path)) continue;
      openSeen.add(path);
      openTabs.push(path);
    }
  }
  const activeTabPathCandidate = cleanPath(raw.activeTabPath);
  const activeTabPath =
    activeTabPathCandidate && openSeen.has(activeTabPathCandidate)
      ? activeTabPathCandidate
      : null;

  const workspaces: Record<string, PersistedWorkspace> = {};
  if (isRecord(raw.workspaces)) {
    for (const [key, value] of Object.entries(raw.workspaces)) {
      const path = cleanPath(key);
      if (!path) continue;
      const normalized = normalizePersistedWorkspace(value);
      if (isRecord(value)) {
        const history = normalizePersistedHistory(value.history);
        if (history) normalized.history = history;
        else delete normalized.history;
        const suspended = normalizePersistedHistory(value.suspendedHistory);
        if (suspended) normalized.suspendedHistory = suspended;
        else delete normalized.suspendedHistory;
      }
      workspaces[path] = normalized;
    }
  }

  const repoSettings: RepoConfig["repoSettings"] = {};
  if (isRecord(raw.repoSettings)) {
    for (const [key, value] of Object.entries(raw.repoSettings)) {
      const path = cleanPath(key);
      if (path && isRecord(value)) {
        repoSettings[path] = { ...value };
      }
    }
  }

  return {
    version: REPO_CONFIG_VERSION,
    recent,
    favorites,
    groups,
    openTabs,
    activeTabPath,
    restoreWorkspace:
      typeof raw.restoreWorkspace === "boolean"
        ? raw.restoreWorkspace
        : base.restoreWorkspace,
    workspaces,
    repoSettings,
  };
}

export function mergeLegacyRecent(
  config: RepoConfig,
  legacyPaths: readonly string[],
  now = Date.now(),
): { config: RepoConfig; changed: boolean } {
  if (legacyPaths.length === 0) return { config, changed: false };
  const recent = [...config.recent];
  let changed = false;
  legacyPaths.forEach((raw, index) => {
    const path = cleanPath(raw);
    if (!path) return;
    if (recent.some((entry) => entry.path === path)) return;
    recent.push({
      path,
      name: fallbackName(path),
      lastOpenedAt: Math.max(0, now - index),
    });
    changed = true;
  });
  if (!changed) return { config, changed };
  recent.sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));
  return {
    config: { ...config, recent: recent.slice(0, MAX_RECENT_REPOS) },
    changed: true,
  };
}

export function recordRecentOpened(
  config: RepoConfig,
  path: string,
  name: string,
  now = Date.now(),
): RepoConfig {
  const clean = cleanPath(path);
  if (!clean) return config;
  const existing = config.recent.find((entry) => entry.path === clean);
  const next: RecentRepoRecord = {
    path: clean,
    name: cleanName(name, existing?.name ?? fallbackName(clean)),
    lastOpenedAt: now,
  };
  return {
    ...config,
    recent: [
      next,
      ...config.recent.filter((entry) => entry.path !== clean),
    ].slice(0, MAX_RECENT_REPOS),
  };
}

export function removeRecentRepo(config: RepoConfig, path: string): RepoConfig {
  return {
    ...config,
    recent: config.recent.filter((entry) => entry.path !== path),
  };
}

export function isFavorite(config: RepoConfig, path: string): boolean {
  return config.favorites.some((entry) => entry.path === path);
}

export function addFavorite(
  config: RepoConfig,
  path: string,
  name: string,
  groupId: string | null = null,
): RepoConfig {
  const clean = cleanPath(path);
  if (!clean) return config;
  const validGroup =
    groupId && config.groups.some((group) => group.id === groupId)
      ? groupId
      : null;
  const existing = config.favorites.find((entry) => entry.path === clean);
  if (existing) {
    return {
      ...config,
      favorites: config.favorites.map((entry) =>
        entry.path === clean
          ? {
              ...entry,
              name: cleanName(name, entry.name),
              groupId: validGroup,
            }
          : entry,
      ),
    };
  }
  return {
    ...config,
    favorites: [
      ...config.favorites,
      {
        path: clean,
        name: cleanName(name, fallbackName(clean)),
        groupId: validGroup,
      },
    ],
  };
}

export function removeFavorite(config: RepoConfig, path: string): RepoConfig {
  return {
    ...config,
    favorites: config.favorites.filter((entry) => entry.path !== path),
  };
}

export function toggleFavorite(
  config: RepoConfig,
  path: string,
  name: string,
): RepoConfig {
  return isFavorite(config, path)
    ? removeFavorite(config, path)
    : addFavorite(config, path, name);
}

export function moveFavoriteGroup(
  config: RepoConfig,
  path: string,
  groupId: string | null,
): RepoConfig {
  const validGroup =
    groupId && config.groups.some((group) => group.id === groupId)
      ? groupId
      : null;
  return {
    ...config,
    favorites: config.favorites.map((entry) =>
      entry.path === path ? { ...entry, groupId: validGroup } : entry,
    ),
  };
}

export function createFavoriteGroup(
  config: RepoConfig,
  name: string,
  id?: string,
): { config: RepoConfig; group: FavoriteGroupRecord | null } {
  const clean = cleanName(name);
  if (!clean) return { config, group: null };
  if (config.groups.some((group) => group.name === clean)) {
    return { config, group: null };
  }
  const groupId =
    (id && id.trim()) ||
    (typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `group-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const group = { id: groupId, name: clean };
  return {
    config: { ...config, groups: [...config.groups, group] },
    group,
  };
}

export function renameFavoriteGroup(
  config: RepoConfig,
  groupId: string,
  name: string,
): RepoConfig {
  const clean = cleanName(name);
  if (!clean) return config;
  return {
    ...config,
    groups: config.groups.map((group) =>
      group.id === groupId ? { ...group, name: clean } : group,
    ),
  };
}

export function deleteFavoriteGroup(
  config: RepoConfig,
  groupId: string,
): RepoConfig {
  return {
    ...config,
    groups: config.groups.filter((group) => group.id !== groupId),
    favorites: config.favorites.map((favorite) =>
      favorite.groupId === groupId
        ? { ...favorite, groupId: null }
        : favorite,
    ),
  };
}

export function setRestoreWorkspace(
  config: RepoConfig,
  restore: boolean,
): RepoConfig {
  return { ...config, restoreWorkspace: restore };
}

export interface PersistedTabInput {
  repoId: string;
  path: string;
}

export interface HistorySnapshotPair {
  workspace: HistoryWorkspace | null;
  suspended: HistoryWorkspace | null;
}

export interface BuildPersistedConfigInput {
  config: RepoConfig;
  tabs: readonly PersistedTabInput[];
  activeRepoId: string | null;
  workspaces: Record<string, RepoWorkspaceState>;
  historyByRepo: Record<string, HistorySnapshotPair>;
}

export function buildPersistedConfig({
  config,
  tabs,
  activeRepoId,
  workspaces,
  historyByRepo,
}: BuildPersistedConfigInput): RepoConfig {
  const openTabs: string[] = [];
  const seen = new Set<string>();
  const persistedWorkspaces: Record<string, PersistedWorkspace> = {};
  for (const tab of tabs) {
    const path = cleanPath(tab.path);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    openTabs.push(path);
    const workspace = workspaces[tab.repoId];
    const history = historyByRepo[tab.repoId];
    if (workspace || history) {
      const snapshot = workspace
        ? workspaceToPersisted(workspace)
        : normalizePersistedWorkspace({});
      if (history?.workspace) {
        snapshot.history = serializeHistoryWorkspace(history.workspace);
      }
      if (history?.suspended) {
        snapshot.suspendedHistory = serializeHistoryWorkspace(
          history.suspended,
        );
      }
      persistedWorkspaces[path] = snapshot;
    }
  }
  const activeTab = activeRepoId
    ? tabs.find((tab) => tab.repoId === activeRepoId)
    : null;
  const activeTabPath = activeTab
    ? (cleanPath(activeTab.path) ?? null)
    : null;
  return {
    ...config,
    version: REPO_CONFIG_VERSION,
    openTabs,
    activeTabPath:
      activeTabPath && seen.has(activeTabPath) ? activeTabPath : null,
    workspaces: persistedWorkspaces,
  };
}

export function configsEqual(left: RepoConfig, right: RepoConfig): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function persistedHistoryOrNull(
  history: HistoryWorkspace | null | undefined,
): PersistedHistoryWorkspace | null {
  return history ? serializeHistoryWorkspace(history) : null;
}
