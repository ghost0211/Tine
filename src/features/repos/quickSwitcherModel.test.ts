import { describe, expect, it } from "vitest";
import type { OpenedRepo, RepoConfig } from "@/lib/types";
import { defaultRepoConfig, addFavorite, createFavoriteGroup } from "@/lib/configModel";
import {
  buildQuickSwitcherItems,
  filterQuickSwitcherItems,
  fuzzyMatchScore,
  nextQuickSwitcherIndex,
} from "./quickSwitcherModel";

function repo(repoId: string, path: string, name: string): OpenedRepo {
  return {
    repoId,
    info: {
      rootPath: path,
      gitDir: `${path}/.git`,
      workdir: path,
      name,
      isBare: false,
      headBranch: "main",
      headOid: "a".repeat(40),
      isDetached: false,
      state: "clean",
    },
    refs: [],
  };
}

function configWithData(): RepoConfig {
  let config = defaultRepoConfig();
  const created = createFavoriteGroup(config, "Work", "work");
  config = created.config;
  config = {
    ...config,
    recent: [
      { path: "/work/app", name: "app", lastOpenedAt: 4 },
      { path: "/personal/app", name: "app", lastOpenedAt: 3 },
      { path: "/work/notes", name: "notes", lastOpenedAt: 2 },
    ],
  };
  config = addFavorite(config, "/work/app", "app", "work");
  config = addFavorite(config, "/personal/tools", "tools", "work");
  return config;
}

describe("quick repository switcher model", () => {
  it("combines open, favorite and recent repositories without duplicates", () => {
    const items = buildQuickSwitcherItems({
      openRepos: [repo("a", "/work/app", "app"), repo("b", "/work/notes", "notes")],
      activeRepoId: "a",
      config: configWithData(),
      missingPaths: ["/work/notes"],
    });
    expect(items.map((item) => `${item.kind}:${item.path}`)).toEqual([
      "open:/work/app",
      "open:/work/notes",
      "favorite:/personal/tools",
      "recent:/personal/app",
    ]);
    expect(items[0].isCurrent).toBe(true);
    expect(items[0].groupName).toBe("Work");
    expect(items[1].missing).toBe(true);
    expect(items[2].isOpen).toBe(false);
    expect(items[2].groupName).toBe("Work");
  });

  it("matches names and paths with case-insensitive keywords and ranks current/open items", () => {
    const items = buildQuickSwitcherItems({
      openRepos: [repo("a", "/work/app", "app"), repo("b", "/personal/app", "app")],
      activeRepoId: "b",
      config: defaultRepoConfig(),
      missingPaths: [],
    });
    const matches = filterQuickSwitcherItems(items, "personal app");
    expect(matches.map((item) => item.path)).toEqual(["/personal/app"]);
    expect(filterQuickSwitcherItems(items, "APP")).toHaveLength(2);
    expect(filterQuickSwitcherItems(items, "APP")[0].isCurrent).toBe(true);
    expect(filterQuickSwitcherItems(items, "zzz")).toEqual([]);
    expect(fuzzyMatchScore("", "app", "/work/app")).toBe(0);
    expect(fuzzyMatchScore("nomatch", "app", "/work/app")).toBeNull();
    expect(fuzzyMatchScore("work app", "app", "/work/app")).toBeGreaterThan(0);
  });

  it("wraps keyboard navigation in both directions", () => {
    expect(nextQuickSwitcherIndex(0, -1, 3)).toBe(2);
    expect(nextQuickSwitcherIndex(2, 1, 3)).toBe(0);
    expect(nextQuickSwitcherIndex(1, 1, 3)).toBe(2);
    expect(nextQuickSwitcherIndex(0, 1, 0)).toBe(0);
  });
});
