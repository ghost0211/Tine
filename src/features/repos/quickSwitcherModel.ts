import type { FavoriteGroupRecord, OpenedRepo, RepoConfig } from "@/lib/types";

export interface QuickSwitcherItem {
  key: string;
  kind: "open" | "favorite" | "recent";
  repoId: string | null;
  path: string;
  name: string;
  groupName: string | null;
  isOpen: boolean;
  isCurrent: boolean;
  missing: boolean;
  index: number;
}

function pathKey(path: string): string {
  return path.trim().replace(/[\\/]+$/, "");
}

function groupNameFor(config: RepoConfig, groupId: string | null | undefined) {
  if (!groupId) return null;
  const group: FavoriteGroupRecord | undefined = config.groups.find(
    (candidate) => candidate.id === groupId,
  );
  return group?.name ?? null;
}

export function buildQuickSwitcherItems(input: {
  openRepos: readonly OpenedRepo[];
  activeRepoId: string | null;
  config: RepoConfig;
  missingPaths: readonly string[];
}): QuickSwitcherItem[] {
  const { openRepos, activeRepoId, config } = input;
  const missing = new Set(input.missingPaths);
  const items: QuickSwitcherItem[] = [];
  const seenPaths = new Set<string>();
  const favoriteByPath = new Map(
    config.favorites.map((favorite) => [favorite.path, favorite]),
  );
  let index = 0;
  for (const repo of openRepos) {
    const path = repo.info.rootPath;
    const favorite = favoriteByPath.get(path);
    items.push({
      key: `open:${repo.repoId}`,
      kind: "open",
      repoId: repo.repoId,
      path,
      name: repo.info.name,
      groupName: favorite
        ? groupNameFor(config, favorite.groupId)
        : null,
      isOpen: true,
      isCurrent: repo.repoId === activeRepoId,
      missing: missing.has(path),
      index: index++,
    });
    seenPaths.add(pathKey(path));
  }
  for (const favorite of config.favorites) {
    if (seenPaths.has(pathKey(favorite.path))) continue;
    seenPaths.add(pathKey(favorite.path));
    items.push({
      key: `favorite:${favorite.path}`,
      kind: "favorite",
      repoId: null,
      path: favorite.path,
      name: favorite.name?.trim() || favorite.path,
      groupName: groupNameFor(config, favorite.groupId),
      isOpen: false,
      isCurrent: false,
      missing: missing.has(favorite.path),
      index: index++,
    });
  }
  for (const recent of config.recent) {
    if (seenPaths.has(pathKey(recent.path))) continue;
    seenPaths.add(pathKey(recent.path));
    items.push({
      key: `recent:${recent.path}`,
      kind: "recent",
      repoId: null,
      path: recent.path,
      name: recent.name?.trim() || recent.path,
      groupName: null,
      isOpen: false,
      isCurrent: false,
      missing: missing.has(recent.path),
      index: index++,
    });
  }
  return items;
}

export function fuzzyMatchScore(
  query: string,
  name: string,
  path: string,
): number | null {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return 0;
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 0;
  const lowerName = name.toLowerCase();
  const lowerPath = path.toLowerCase();
  const haystack = `${lowerName} ${lowerPath}`;
  let score = 0;
  for (const token of tokens) {
    if (!haystack.includes(token)) return null;
    if (lowerName === token) score += 120;
    else if (lowerName.startsWith(token)) score += 60;
    else if (lowerName.includes(token)) score += 35;
    else score += 10;
    if (lowerPath.includes(token)) score += 5;
  }
  if (lowerName.includes(normalized)) score += 40;
  else if (lowerPath.includes(normalized)) score += 10;
  return score;
}

export function filterQuickSwitcherItems(
  items: readonly QuickSwitcherItem[],
  query: string,
): QuickSwitcherItem[] {
  if (!query.trim()) return [...items];
  const scored = items
    .map((item) => ({
      item,
      score: fuzzyMatchScore(query, item.name, item.path),
    }))
    .filter(
      (entry): entry is { item: QuickSwitcherItem; score: number } =>
        entry.score !== null,
    );
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.item.isCurrent !== b.item.isCurrent) {
      return a.item.isCurrent ? -1 : 1;
    }
    return a.item.index - b.item.index;
  });
  return scored.map((entry) => entry.item);
}

export function nextQuickSwitcherIndex(
  current: number,
  delta: number,
  length: number,
): number {
  if (length <= 0) return 0;
  return (current + delta + length) % length;
}
