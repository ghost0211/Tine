import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { useUiStore } from "@/stores/uiStore";
import type { OpenedRepo } from "./types";
import { refreshRelatedWorktrees, refreshRepo, suspendRepoQueries } from "./repoRefresh";

function openedRepo(repoId: string, rootPath: string, commonDir: string): OpenedRepo {
  return {
    repoId,
    info: {
      rootPath,
      gitDir: `${commonDir}/worktrees/${repoId}`,
      commonDir,
      workdir: rootPath,
      name: repoId,
      isBare: false,
      headBranch: "main",
      headOid: null,
      isDetached: false,
      state: "clean",
    },
    refs: [],
  };
}

it("refreshes a paused operation and worktree blame on index changes in its own repo", async () => {
  const client = new QueryClient();
  const operation = ["repo", "a", "rebaseState"];
  const other = ["repo", "b", "rebaseState"];
  const worktree = ["repo", "a", "worktreeBlame", "HEAD", "file"];
  const committed = ["repo", "a", "blame", "oid", "file"];
  for (const key of [operation, other, worktree, committed]) {
    client.setQueryData(key, { operation: { kind: "rebase", conflictCount: 1 } });
  }
  await refreshRepo(client, "a", false);
  expect(client.getQueryState(operation)?.isInvalidated).toBe(true);
  expect(client.getQueryState(worktree)?.isInvalidated).toBe(true);
  expect(client.getQueryState(committed)?.isInvalidated).toBe(false);
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);

  client.setQueryData(operation, { operation: null });
  await refreshRepo(client, "a", false);
  expect(client.getQueryState(operation)?.isInvalidated).toBe(false);
  client.clear();
});

it("suspends only the inactive repository's query resources", async () => {
  const client = new QueryClient();
  const suspendedKeys = [
    ["repo", "a", "status"],
    ["repo", "a", "graph", "allRefs"],
    ["repo", "a", "fileHistory", "head", "oid", "file", "ws"],
    ["repo", "a", "blame", "oid", "file"],
    ["repo", "a", "worktreeBlame", "head", "file"],
    ["repo", "a", "historicalDiff", "oid", "file"],
    ["repo", "a", "diff", "unstaged:file"],
    ["repo", "a", "conflictFile", "file", 0],
    ["repo", "a", "worktreeDetail", "/repos/a"],
    ["repo", "a", "lfsFiles"],
    ["repo", "a", "lfsDetail", "asset.bin"],
  ];
  const keptKeys = [
    ["repo", "a", "overview"],
    ["repo", "a", "remotes"],
    ["repo", "b", "status"],
    ["repo", "b", "graph", "allRefs"],
    ["gitEnv"],
  ];
  for (const key of [...suspendedKeys, ...keptKeys]) {
    client.setQueryData(key, { ok: true });
  }
  await suspendRepoQueries(client, "a");
  for (const key of suspendedKeys) {
    expect(client.getQueryData(key), JSON.stringify(key)).toBeUndefined();
  }
  for (const key of keptKeys) {
    expect(client.getQueryData(key), JSON.stringify(key)).toEqual({ ok: true });
  }
  client.clear();
});

it("coordinates refresh across sibling worktrees sharing a commonDir without waking suspended tabs", async () => {
  const ui = useUiStore.getState();
  ui.upsertOpenedRepo(openedRepo("wt-main", "/repos/main", "/repos/main/.git"), { activate: true });
  ui.upsertOpenedRepo(openedRepo("wt-side", "/repos/side", "/repos/main/.git"), { activate: false });
  ui.upsertOpenedRepo(openedRepo("other", "/other/repo", "/other/repo/.git"), { activate: false });

  const client = new QueryClient();
  const mainWtKey = ["repo", "wt-main", "worktrees"];
  const sideWtKey = ["repo", "wt-side", "worktrees"];
  const otherWtKey = ["repo", "other", "worktrees"];
  client.setQueryData(mainWtKey, []);
  client.setQueryData(sideWtKey, []);
  client.setQueryData(otherWtKey, []);

  // Mutation triggered from suspended/background sibling while wt-main is active
  await refreshRelatedWorktrees(client, "wt-side", true);
  expect(client.getQueryState(sideWtKey)?.isInvalidated).toBe(true);
  expect(client.getQueryState(mainWtKey)?.isInvalidated).toBe(true);
  expect(client.getQueryState(otherWtKey)?.isInvalidated).toBe(false);

  // Now trigger from active wt-main: suspended wt-side gets pendingRefresh without query invalidation
  client.setQueryData(sideWtKey, []);
  await refreshRelatedWorktrees(client, "wt-main", true);
  expect(client.getQueryState(sideWtKey)?.isInvalidated).toBe(false);
  expect(useUiStore.getState().repoRuntime["wt-side"]?.pendingRefresh).toBe(true);
  expect(useUiStore.getState().repoRuntime["other"]?.pendingRefresh).toBe(false);

  useUiStore.getState().removeOpenedRepo("wt-main");
  useUiStore.getState().removeOpenedRepo("wt-side");
  useUiStore.getState().removeOpenedRepo("other");
  client.clear();
});
