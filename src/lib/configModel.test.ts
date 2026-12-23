import { describe, expect, it } from "vitest";
import type { RepoConfig } from "@/lib/types";
import {
  createRepoWorkspace,
  workspaceToPersisted,
} from "@/lib/workspaceModel";
import {
  addFavorite,
  buildPersistedConfig,
  createFavoriteGroup,
  defaultRepoConfig,
  deleteFavoriteGroup,
  mergeLegacyRecent,
  moveFavoriteGroup,
  normalizeRepoConfig,
  recordRecentOpened,
  removeFavorite,
  removeRecentRepo,
  renameFavoriteGroup,
  setRestoreWorkspace,
  toggleFavorite,
} from "./configModel";

function configWithRecent(paths: string[], now = 1000): RepoConfig {
  let config = defaultRepoConfig();
  for (const path of paths) {
    config = recordRecentOpened(config, path, path.split("/").pop() ?? path, now);
    now += 1;
  }
  return config;
}

describe("recent repositories", () => {
  it("records, deduplicates and orders recent repositories newest first", () => {
    let config = defaultRepoConfig();
    config = recordRecentOpened(config, "/repos/a", "a", 100);
    config = recordRecentOpened(config, "/repos/b", "b", 200);
    config = recordRecentOpened(config, "/repos/a/", "a", 300);
    expect(config.recent.map((entry) => entry.path)).toEqual([
      "/repos/a",
      "/repos/b",
    ]);
    expect(config.recent[0].lastOpenedAt).toBe(300);
    expect(config.recent[0].name).toBe("a");
    config = removeRecentRepo(config, "/repos/a");
    expect(config.recent.map((entry) => entry.path)).toEqual(["/repos/b"]);
  });

  it("merges legacy localStorage paths once and preserves order", () => {
    const config = configWithRecent(["/repos/existing"], 500);
    const merged = mergeLegacyRecent(
      config,
      ["/repos/new", "/repos/existing", "/repos/new", "  "],
      900,
    );
    expect(merged.changed).toBe(true);
    expect(merged.config.recent.map((entry) => entry.path)).toEqual([
      "/repos/new",
      "/repos/existing",
    ]);
    const again = mergeLegacyRecent(merged.config, ["/repos/new"], 901);
    expect(again.changed).toBe(false);
  });
});

describe("favorites and groups", () => {
  it("adds, toggles and moves favorites without duplicating paths", () => {
    let config = defaultRepoConfig();
    config = addFavorite(config, "/repos/a", "a", null);
    config = addFavorite(config, "/repos/a", "a renamed", null);
    expect(config.favorites).toHaveLength(1);
    expect(config.favorites[0].name).toBe("a renamed");
    const created = createFavoriteGroup(config, "Work", "work");
    expect(created.group).toEqual({ id: "work", name: "Work" });
    config = created.config;
    config = moveFavoriteGroup(config, "/repos/a", "work");
    expect(config.favorites[0].groupId).toBe("work");
    config = toggleFavorite(config, "/repos/b", "b");
    expect(config.favorites.map((f) => f.path)).toEqual([
      "/repos/a",
      "/repos/b",
    ]);
    config = removeFavorite(config, "/repos/a");
    expect(config.favorites.map((f) => f.path)).toEqual(["/repos/b"]);
  });

  it("creates, renames and deletes groups while keeping repositories", () => {
    let config = defaultRepoConfig();
    const work = createFavoriteGroup(config, "Work", "work");
    config = work.config;
    const duplicate = createFavoriteGroup(config, "Work", "work2");
    expect(duplicate.group).toBeNull();
    expect(config.groups).toEqual([{ id: "work", name: "Work" }]);
    config = addFavorite(config, "/repos/a", "a", "work");
    config = renameFavoriteGroup(config, "work", "Clients");
    expect(config.groups[0].name).toBe("Clients");
    expect(config.favorites[0].groupId).toBe("work");
    config = deleteFavoriteGroup(config, "work");
    expect(config.groups).toEqual([]);
    expect(config.favorites[0].groupId).toBeNull();
    // Only configuration changes; favorite entries survive group deletion.
    expect(config.favorites).toHaveLength(1);
  });

  it("degrades invalid/legacy config files to safe normalized data", () => {
    const normalized = normalizeRepoConfig({
      version: 1,
      recent: ["/repos/legacy", { path: "/repos/legacy" }, { path: "" }, 42],
      favorites: ["/repos/fav", { path: "/repos/fav", groupId: "missing" }],
      groups: [
        { id: "g1", name: "Work" },
        { id: "g1", name: "Duplicate" },
        { id: "", name: "Bad" },
      ],
      openTabs: ["/repos/legacy", { path: "/repos/legacy" }, "/repos/tab"],
      activeTabPath: "/repos/not-open",
      restoreWorkspace: false,
      workspaces: {
        "/repos/legacy": {
          activeView: "changes",
          diffViewMode: "split",
          selectedCommitOid: "NOT-AN-OID",
          history: {
            displayPath: "a.ts",
            historyPath: "a.ts",
            startKind: "commit",
            startOid: "a".repeat(40),
            activeTab: "blame",
            blameOptionsIgnoreWhitespace: true,
          },
        },
        "/repos/legacy-2": { activeView: "invalid" },
      },
      repoSettings: { "/repos/legacy": { proxy: { mode: "future" } } },
    });
    expect(normalized.version).toBe(1);
    expect(normalized.recent.map((e) => e.path)).toEqual(["/repos/legacy"]);
    expect(normalized.favorites).toEqual([
      { path: "/repos/fav", name: "fav", groupId: null },
    ]);
    expect(normalized.groups).toEqual([{ id: "g1", name: "Work" }]);
    expect(normalized.openTabs).toEqual(["/repos/legacy", "/repos/tab"]);
    expect(normalized.activeTabPath).toBeNull();
    expect(normalized.restoreWorkspace).toBe(false);
    expect(normalized.workspaces["/repos/legacy"].selectedCommitOid).toBeUndefined();
    expect(normalized.workspaces["/repos/legacy"].history?.activeTab).toBe("blame");
    expect(normalized.workspaces["/repos/legacy"].history?.blameOptionsIgnoreWhitespace).toBe(true);
    expect(normalized.repoSettings["/repos/legacy"]).toEqual({
      proxy: { mode: "future" },
    });
    expect(normalizeRepoConfig("not an object")).toEqual(defaultRepoConfig());
    expect(normalizeRepoConfig({ version: 99 }).version).toBe(1);
    expect(normalizeRepoConfig({ version: 99 }).openTabs).toEqual([]);
  });
});

describe("persisted configuration payload", () => {
  it("serializes tab order, active tab, workspace snapshots and restore preference", () => {
    let config = configWithRecent(["/repos/a"], 1);
    config = addFavorite(config, "/repos/a", "a", null);
    config = setRestoreWorkspace(config, true);
    const workspace = {
      ...createRepoWorkspace(),
      activeView: "changes" as const,
      commitMessage: "not persisted",
      selectedCommitOid: "d".repeat(40),
    };
    const payload = buildPersistedConfig({
      config,
      tabs: [
        { repoId: "id-a", path: "/repos/a" },
        { repoId: "id-b", path: "/repos/b" },
      ],
      activeRepoId: "id-b",
      workspaces: {
        "id-a": workspace,
        "id-b": createRepoWorkspace(),
      },
      historyByRepo: {
        "id-a": {
          workspace: {
            id: "history-1",
            repoId: "id-a",
            source: {
              repoId: "id-a",
              view: "graph",
              selectedCommitOid: "d".repeat(40),
              selectedFile: "a.ts",
              diffViewMode: "unified",
            },
            displayPath: "a.ts",
            historyPath: "a.ts",
            start: { kind: "commit", oid: "e".repeat(40) },
            fromHead: false,
            worktreeDirty: false,
            renameNotice: null,
            selectedEntryOid: "e".repeat(40),
            selectedEntryPath: "a.ts",
            activeTab: "blame",
            sessionId: "runtime-session",
            historyScrollTop: 88,
            diffParentIndex: null,
            changesForceLarge: true,
            changesOverride: {
              oid: "f".repeat(40),
              path: "a.ts",
              oldPath: null,
              parentIndex: null,
            },
            fileForceLarge: false,
            fileOverride: null,
            blameTarget: {
              mode: "commit",
              oid: "e".repeat(40),
              path: "a.ts",
            },
            blameTrail: [
              {
                target: { mode: "worktree", path: "a.ts" },
                selectedLine: 4,
                scrollTop: 30,
                label: "Working tree",
              },
            ],
            blameOptions: {
              ignoreWhitespace: true,
              detectMoved: false,
              detectCopied: true,
            },
            blameForceLarge: false,
            blameSelectedLine: 4,
            blameNotice: "transient",
            blameScrollTop: 30,
            blameLineScrollRequest: { line: 4, seq: 1 },
          },
          suspended: null,
        },
        "id-b": { workspace: null, suspended: null },
      },
    });
    expect(payload.openTabs).toEqual(["/repos/a", "/repos/b"]);
    expect(payload.activeTabPath).toBe("/repos/b");
    expect(payload.restoreWorkspace).toBe(true);
    expect(payload.workspaces["/repos/a"]).toEqual({
      ...workspaceToPersisted(workspace),
      history: payload.workspaces["/repos/a"].history,
    });
    const persistedHistory = payload.workspaces["/repos/a"].history!;
    expect(persistedHistory.startOid).toBe("e".repeat(40));
    expect(persistedHistory.activeTab).toBe("blame");
    expect(persistedHistory.historyScrollTop).toBe(88);
    expect(persistedHistory.blameTrail?.[0].targetPath).toBe("a.ts");
    expect(persistedHistory.blameOptionsDetectCopied).toBe(true);
    // Runtime-only session, large-file flags, overrides, notices never persist.
    expect("sessionId" in persistedHistory).toBe(false);
    expect("changesForceLarge" in persistedHistory).toBe(false);
    expect("changesOverride" in persistedHistory).toBe(false);
    expect("blameNotice" in persistedHistory).toBe(false);
    expect(JSON.stringify(payload)).not.toContain("not persisted");
    expect(JSON.stringify(payload)).not.toContain("runtime-session");

    // Duplicate tab paths are removed while preserving requested order.
    const deduped = buildPersistedConfig({
      config,
      tabs: [
        { repoId: "id-a", path: "/repos/a" },
        { repoId: "id-a2", path: "/repos/a/" },
      ],
      activeRepoId: "id-a",
      workspaces: { "id-a": workspace },
      historyByRepo: {},
    });
    expect(deduped.openTabs).toEqual(["/repos/a"]);
    expect(deduped.activeTabPath).toBe("/repos/a");
  });
});
