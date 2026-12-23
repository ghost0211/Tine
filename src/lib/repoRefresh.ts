import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ipc, normalizeAppError } from "./ipc";
import type {
  RebaseStateResponse,
  RepoChangedEvent,
  RepoWatchErrorEvent,
} from "./types";
import { useUiStore } from "@/stores/uiStore";

const HEAVY_REPO_QUERY_SCOPES = [
  "status",
  "graph",
  "diff",
  "fileHistory",
  "blame",
  "worktreeBlame",
  "historicalFile",
  "historicalDiff",
  "conflictFile",
  "conflictMergeDoc",
  "commitDetail",
  "submoduleDetail",
] as const;

export function refreshRepo(client: QueryClient, repoId: string, full = true) {
  const scopes = full
    ? [
        "status",
        "diff",
        "overview",
        "remotes",
        "graph",
        "stashes",
        "rebaseState",
        "commitDetail",
        "submodules",
        "submoduleDetail",
      ]
    : ["status", "diff", "submodules", "submoduleDetail"];
  // An external git add can resolve conflicts without touching refs.
  if (
    !full &&
    client.getQueryData<RebaseStateResponse>(["repo", repoId, "rebaseState"])
      ?.operation
  ) {
    scopes.push("rebaseState");
  }
  return Promise.all([
    ...scopes.map((scope) =>
      client.invalidateQueries({ queryKey: ["repo", repoId, scope] }),
    ),
    client.invalidateQueries({ queryKey: ["repo", repoId, "worktreeBlame"] }),
  ]);
}

/** Cancel in-flight read queries and release heavy cached data for a suspended tab. */
export async function suspendRepoQueries(
  client: QueryClient,
  repoId: string,
): Promise<void> {
  await client.cancelQueries({ queryKey: ["repo", repoId] });
  for (const scope of HEAVY_REPO_QUERY_SCOPES) {
    client.removeQueries({ queryKey: ["repo", repoId, scope] });
  }
}

export function useRepoWatch(repoId: string | null) {
  const client = useQueryClient();
  const watchSeqRef = useRef(0);
  useEffect(() => {
    if (!ipc.isDesktop()) return;
    const seq = ++watchSeqRef.current;
    let active = true;
    const warn = (error: unknown) => {
      if (active) useUiStore.getState().setLastError(normalizeAppError(error));
    };
    const change = listen<RepoChangedEvent>(
      "repo://changed",
      ({ payload }) => {
        if (
          !active ||
          !repoId ||
          payload.repoId !== repoId ||
          payload.watchSeq !== seq
        ) {
          return;
        }
        void refreshRepo(client, repoId, payload.scopes.includes("refs"));
      },
    );
    const failure = listen<RepoWatchErrorEvent>(
      "repo://watch-error",
      ({ payload }) => {
        if (
          !active ||
          !repoId ||
          payload.repoId !== repoId ||
          payload.watchSeq !== seq
        ) {
          return;
        }
        warn("Automatic file watching unavailable. Press F5 to refresh.");
      },
    );
    void Promise.all([change, failure])
      .then(async () => {
        if (!active) return;
        await ipc.watchRepo(repoId, seq);
        if (!active) return;
        if (repoId) {
          const runtime = useUiStore.getState().repoRuntime[repoId];
          if (runtime?.pendingRefresh || runtime?.backgroundNotice) {
            useUiStore.getState().updateRepoRuntime(repoId, {
              pendingRefresh: false,
              backgroundNotice: null,
            });
          }
          void refreshRepo(client, repoId);
        }
      })
      .catch(warn);
    let last = Date.now();
    const focus = () => {
      if (!repoId || !active) return;
      if (Date.now() - last > 2000) {
        last = Date.now();
        void refreshRepo(client, repoId);
      }
    };
    window.addEventListener("focus", focus);
    return () => {
      active = false;
      window.removeEventListener("focus", focus);
      for (const listener of [change, failure]) {
        void listener.then((stop) => stop()).catch(() => {});
      }
    };
  }, [client, repoId]);
}
