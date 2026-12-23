import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ipc, normalizeAppError } from "./ipc";
import type { RebaseStateResponse } from "./types";
import { useUiStore } from "@/stores/uiStore";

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
      ]
    : ["status", "diff"];
  // An external git add can resolve conflicts without touching refs.
  if (!full && client.getQueryData<RebaseStateResponse>(["repo", repoId, "rebaseState"])?.operation) {
    scopes.push("rebaseState");
  }
  return Promise.all([
    ...scopes.map((scope) =>
      client.invalidateQueries({ queryKey: ["repo", repoId, scope] }),
    ),
    client.invalidateQueries({ queryKey: ["repo", repoId, "worktreeBlame"] }),
  ]);
}

export function useRepoWatch(repoId: string | null) {
  const client = useQueryClient();
  useEffect(() => {
    if (!ipc.isDesktop()) return;
    let active = true;
    const warn = (error: unknown) => {
      if (active) useUiStore.getState().setLastError(normalizeAppError(error));
    };
    const change = listen<{ repoId: string; scopes: string[] }>("repo://changed", ({ payload }) => {
      if (active && repoId && payload.repoId === repoId) {
        void refreshRepo(client, repoId, payload.scopes.includes("refs"));
      }
    });
    const failure = listen<string>("repo://watch-error", ({ payload }) => {
      if (payload === repoId) warn("Automatic file watching unavailable. Press F5 to refresh.");
    });
    void Promise.all([change, failure])
      .then(async () => {
        if (!active) return;
        await ipc.watchRepo(repoId);
        if (active && repoId) void refreshRepo(client, repoId);
      })
      .catch(warn);
    let last = Date.now();
    const focus = () => {
      if (repoId && Date.now() - last > 2000) {
        last = Date.now();
        void refreshRepo(client, repoId);
      }
    };
    window.addEventListener("focus", focus);
    return () => {
      active = false;
      window.removeEventListener("focus", focus);
      for (const listener of [change, failure])
        void listener.then((stop) => stop()).catch(() => {});
    };
  }, [client, repoId]);
}
