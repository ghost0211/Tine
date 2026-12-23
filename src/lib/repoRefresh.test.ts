import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { refreshRepo } from "./repoRefresh";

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
