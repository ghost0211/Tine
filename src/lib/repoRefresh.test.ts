import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { refreshRepo, suspendRepoQueries } from "./repoRefresh";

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
