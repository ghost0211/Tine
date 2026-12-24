import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ipc, normalizeAppError } from "./ipc";
import type {
  RebaseStateResponse,
  RepoChangedEvent,
  RepoWatchErrorEvent,
} from "./types";
import { useSettingsStore } from "@/stores/settingsStore";
import { formatShortcut } from "@/lib/shortcutParser";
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
  "worktreeDetail",
  "lfsFiles",
  "lfsDetail",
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
        "worktrees",
        "worktreeDetail",
        "lfsEnv",
        "lfsRules",
        "lfsFiles",
        "lfsDetail",
      ]
    : ["status", "diff", "submodules", "submoduleDetail", "worktrees", "lfsFiles"];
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

/**
 * Refreshes `sourceRepoId` and coordinates open sibling worktrees sharing the same
 * Git common directory without waking heavy queries on suspended tabs.
 */
export function refreshRelatedWorktrees(
  client: QueryClient,
  sourceRepoId: string,
  full = true,
) {
  const ui = useUiStore.getState();
  const source = ui.openRepos.find((r) => r.repoId === sourceRepoId);
  const tasks: Promise<unknown>[] = [refreshRepo(client, sourceRepoId, full)];
  const commonDir = source?.info.commonDir;
  if (!commonDir) return Promise.all(tasks);

  for (const sibling of ui.openRepos) {
    if (sibling.repoId === sourceRepoId) continue;
    if (sibling.info.commonDir !== commonDir) continue;
    if (sibling.repoId === ui.activeRepoId) {
      tasks.push(refreshRepo(client, sibling.repoId, full));
    } else {
      ui.updateRepoRuntime(sibling.repoId, { pendingRefresh: true });
    }
  }
  return Promise.all(tasks);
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
        const refreshKey = formatShortcut(
          useSettingsStore.getState().effectiveShortcuts["repository.refresh"],
        );
        warn(
          refreshKey
            ? `Automatic file watching unavailable. Press ${refreshKey} to refresh.`
            : "Automatic file watching unavailable. Use Refresh to update manually.",
        );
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
