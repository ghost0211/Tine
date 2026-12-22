import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AlertCircle,
  Clock,
  Copy,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Loader2,
  Plus,
  RefreshCw,
  Terminal,
  X,
} from "lucide-react";
import { lazy, Suspense, type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  ConflictDialog,
  dialogDangerButton,
  dialogSecondaryButton,
} from "@/features/conflict/ConflictDialog";
import {
  guardConflictLeave,
  useConflictGuardStore,
} from "@/features/conflict/conflictGuard";
import { refreshRepo, useRepoWatch } from "@/lib/repoRefresh";
import { SyncControls } from "@/features/sync/SyncControls";
import { Sidebar } from "@/features/branches/Sidebar";
import { ChangesPanel, type ChangesPanelHandle } from "@/features/changes/ChangesPanel";
import { CommandLogDrawer } from "@/features/command-log/CommandLogDrawer";
import { CommitGraphView } from "@/features/graph/CommitGraphView";
import { useHistoryStore } from "@/features/history/historyStore";
import { closeAllHistoryForRepo, closeHistoryForRepoSwitch } from "@/features/history/openHistory";
import { RebaseMessageDialog } from "@/features/rebase/RebaseMessageDialog";
import { RebasePlanDialog } from "@/features/rebase/RebasePlanDialog";
import { RepoOperationBanner } from "@/features/rebase/RepoOperationBanner";
import { repoStateLabel } from "@/lib/format";
import { ipc, normalizeAppError } from "@/lib/ipc";
import type { RebaseOutcome, RebaseSessionUpdate } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";

const FileHistoryView = lazy(() =>
  import("@/features/history/FileHistoryView").then((module) => ({
    default: module.FileHistoryView,
  })),
);

export function App() {
  const queryClient = useQueryClient();

  const openRepos = useUiStore((s) => s.openRepos);
  const activeRepoId = useUiStore((s) => s.activeRepoId);
  const recentRepoPaths = useUiStore((s) => s.recentRepoPaths);
  const activeView = useUiStore((s) => s.activeView);
  const commandLogOpen = useUiStore((s) => s.commandLogOpen);
  const lastError = useUiStore((s) => s.lastError);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const updateRepoOverview = useUiStore((s) => s.updateRepoOverview);
  const historyWorkspace = useHistoryStore((s) => s.workspace);

  const upsertOpenedRepo = useUiStore((s) => s.upsertOpenedRepo);
  const removeOpenedRepo = useUiStore((s) => s.removeOpenedRepo);
  const setActiveRepoId = useUiStore((s) => s.setActiveRepoId);
  const toggleCommandLog = useUiStore((s) => s.toggleCommandLog);
  const setLastError = useUiStore((s) => s.setLastError);

  const changesPanel = useRef<ChangesPanelHandle>(null);
  const [pathInput, setPathInput] = useState("");
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<{
    message: string;
    tone: "success" | "warning";
  } | null>(null);
  const pendingLeave = useConflictGuardStore((s) => s.pendingLeave);
  const confirmLeave = useConflictGuardStore((s) => s.confirmLeave);
  const cancelLeave = useConflictGuardStore((s) => s.cancelLeave);

  const isDesktop = ipc.isDesktop();

  // A native window close can bypass the browser's beforeunload event.
  useEffect(() => {
    if (!isDesktop) return;
    const appWindow = getCurrentWindow();
    const unlisten = appWindow.onCloseRequested((event) => {
      const repoId = useUiStore.getState().activeRepoId;
      const guard = useConflictGuardStore.getState();
      if (!repoId || !guard.dirty[repoId]) return;
      event.preventDefault();
      guard.requestLeave(repoId, "Quit Tine", () => {
        void appWindow.destroy().catch((err) => {
          guard.setDirty(repoId, guard.dirty[repoId].path, true);
          setLastError(normalizeAppError(err));
        });
      });
    });
    void unlisten.catch((err) => setLastError(normalizeAppError(err)));
    return () => {
      void unlisten.then((stop) => stop()).catch(() => {});
    };
  }, [isDesktop, setLastError]);

  const { data: gitEnv } = useQuery({
    queryKey: ["gitEnv"],
    queryFn: () => ipc.detectGitEnv(),
    enabled: isDesktop,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

  const activeRepo = openRepos.find((r) => r.repoId === activeRepoId) ?? null;

  const {
    data: overview,
    refetch: refetchOverview,
    isFetching: overviewFetching,
  } = useQuery({
    queryKey: ["repo", activeRepoId, "overview"],
    queryFn: () => ipc.getRepoOverview(activeRepoId!),
    enabled: Boolean(activeRepoId) && isDesktop,
    staleTime: 15_000,
  });

  const {
    data: status,
    isLoading: statusLoading,
    isFetching: statusFetching,
    refetch: refetchStatus,
  } = useQuery({
    queryKey: ["repo", activeRepoId, "status"],
    queryFn: () => ipc.getStatus(activeRepoId!),
    enabled: Boolean(activeRepoId) && isDesktop,
    staleTime: 10_000,
  });

  const { data: rebaseState } = useQuery({
    queryKey: ["repo", activeRepoId, "rebaseState"],
    queryFn: () => ipc.getRebaseState(activeRepoId!),
    enabled: Boolean(activeRepoId) && isDesktop,
    staleTime: 0,
  });

  useEffect(() => {
    if (overview) updateRepoOverview(overview);
  }, [overview, updateRepoOverview]);

  useEffect(() => {
    closeHistoryForRepoSwitch(activeRepoId);
  }, [activeRepoId]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!isDesktop) return;
    let disposed = false;
    const unlisten = listen<{ repoId: string; update: RebaseSessionUpdate }>(
      "repo://rebase",
      ({ payload }) => {
        if (disposed) return;
        const { repoId, update } = payload;
        queryClient.setQueryData(["repo", repoId, "rebaseState"], update.state);
        if (update.kind !== "messageRequested") {
          void refreshRepo(queryClient, repoId, true);
          void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
        }
        const isActiveRepo = useUiStore.getState().activeRepoId === repoId;
        if (update.error && isActiveRepo) {
          useUiStore.getState().setLastError(update.error);
        }
        if (update.outcome && isActiveRepo) {
          const labels: Record<RebaseOutcome, string> = {
            completed: "Rebase completed",
            cancelled: "Rebase cancelled",
            aborted: "Rebase aborted",
            failed: "Rebase failed",
          };
          setNotice({
            message: labels[update.outcome],
            tone: update.outcome === "completed" ? "success" : "warning",
          });
        }
      },
    );
    return () => {
      disposed = true;
      void unlisten.then((stop) => stop()).catch(() => {});
    };
  }, [isDesktop, queryClient]);

  const currentRepo = overview ?? activeRepo;
  useRepoWatch(activeRepoId);

  const openPathDirect = useCallback(
    async (targetPath: string) => {
      const trimmed = targetPath.trim();
      if (!trimmed) return;
      setOpening(true);
      setLastError(null);
      try {
        const opened = await ipc.openRepo(trimmed);
        upsertOpenedRepo(opened);
        setPathInput("");
      } catch (err) {
        setLastError(normalizeAppError(err));
      } finally {
        setOpening(false);
      }
    },
    [setLastError, upsertOpenedRepo],
  );

  const handleOpenPath = useCallback(
    async (targetPath: string) => {
      const trimmed = targetPath.trim();
      if (!trimmed) return;
      guardConflictLeave(activeRepoId, "Open another repository", () => {
        void openPathDirect(trimmed);
      });
    },
    [activeRepoId, openPathDirect],
  );

  const handleBrowseAndOpen = useCallback(async () => {
    try {
      const selected = await ipc.pickDirectory();
      if (selected) {
        await handleOpenPath(selected);
      }
    } catch (err) {
      setLastError(normalizeAppError(err));
    }
  }, [handleOpenPath, setLastError]);

  const closeTabDirect = useCallback(
    async (repoId: string) => {
      closeAllHistoryForRepo(repoId);
      removeOpenedRepo(repoId);
      queryClient.removeQueries({ queryKey: ["repo", repoId] });
      if (isDesktop) {
        try {
          await ipc.closeRepo(repoId);
        } catch {
          // Ignore backend close cleanup errors
        }
      }
    },
    [isDesktop, queryClient, removeOpenedRepo],
  );

  const handleCloseTab = useCallback(
    (repoId: string) => {
      const proceed = () => {
        void closeTabDirect(repoId);
      };
      if (repoId === activeRepoId) {
        guardConflictLeave(activeRepoId, "Close repository tab", proceed);
      } else {
        proceed();
      }
    },
    [activeRepoId, closeTabDirect],
  );

  const handleRefresh = useCallback(() => {
    if (!activeRepoId) return;
    void refetchOverview();
    void refetchStatus();
    void queryClient.invalidateQueries({ queryKey: ["repo", activeRepoId, "stashes"] });
    void queryClient.invalidateQueries({ queryKey: ["repo", activeRepoId, "remotes"] });
    void queryClient.invalidateQueries({ queryKey: ["repo", activeRepoId, "graph"] });
    void queryClient.invalidateQueries({ queryKey: ["repo", activeRepoId, "diff"] });
    void queryClient.invalidateQueries({ queryKey: ["repo", activeRepoId, "rebaseState"] });
    void queryClient.invalidateQueries({ queryKey: ["repo", activeRepoId, "worktreeBlame"] });
    void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
  }, [activeRepoId, queryClient, refetchOverview, refetchStatus]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F5") {
        e.preventDefault();
        handleRefresh();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleRefresh]);

  const handlePathSubmit = (e: FormEvent) => {
    e.preventDefault();
    void handleOpenPath(pathInput);
  };

  const changesCount =
    (status?.staged.length ?? 0) +
    (status?.unstaged.length ?? 0) +
    (status?.untracked.length ?? 0);
  const conflictCount = status?.conflicted.length ?? 0;
  useEffect(() => {
    setNotice(null);
  }, [activeRepoId]);

  const stateTag = currentRepo ? repoStateLabel(currentRepo.info.state) : null;
  const isRefreshing = overviewFetching || statusFetching;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--tine-bg)] text-slate-100">
      {/* Top tab & action bar */}
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-slate-800 bg-slate-950 px-2 select-none">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          <div className="mr-2 flex shrink-0 items-center gap-2 px-1.5">
            <img src="/tine-icon.svg" alt="Tine" className="h-5 w-5" />
            <span className="text-sm font-semibold tracking-tight text-white">Tine</span>
          </div>

          {openRepos.map((repo) => {
            const active = repo.repoId === activeRepoId;
            return (
              <div
                key={repo.repoId}
                onClick={() => {
                  if (repo.repoId === activeRepoId) return;
                  guardConflictLeave(
                    activeRepoId,
                    "Switch repository",
                    () => setActiveRepoId(repo.repoId),
                  );
                }}
                className={`group flex max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition ${
                  active
                    ? "border-slate-700 bg-slate-800/90 font-medium text-white"
                    : "border-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
                }`}
              >
                <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span className="truncate">{repo.info.name}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseTab(repo.repoId);
                  }}
                  className="ml-0.5 rounded p-0.5 text-slate-500 opacity-70 hover:bg-slate-700 hover:text-white group-hover:opacity-100"
                  aria-label={`Close ${repo.info.name}`}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => void handleBrowseAndOpen()}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-400 hover:bg-slate-900 hover:text-slate-100"
            title="Open Git Repository"
          >
            <Plus className="h-3.5 w-3.5" />
            {openRepos.length === 0 && <span>Open Repository</span>}
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2 pl-2">
          {openRepos.map((repo) => (
            <SyncControls key={repo.repoId} active={currentRepo?.repoId === repo.repoId}
              repo={currentRepo?.repoId === repo.repoId ? currentRepo : repo} status={status} />
          ))}
          {currentRepo && (
            <>
              <div className="hidden items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1 text-xs text-slate-300 sm:inline-flex">
                <GitBranch className="h-3.5 w-3.5 text-emerald-400" />
                <span className="max-w-[160px] truncate font-medium">
                  {currentRepo.info.headBranch ??
                    (currentRepo.info.isDetached
                      ? `HEAD @ ${currentRepo.info.headOid?.slice(0, 7) ?? "detached"}`
                      : "unborn")}
                </span>
              </div>

              {stateTag && (
                <span className="rounded border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                  {stateTag}
                </span>
              )}

              <button
                type="button"
                onClick={handleRefresh}
                className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
                title="Refresh (F5)"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin text-emerald-400" : ""}`} />
                <span>Refresh</span>
              </button>
            </>
          )}
        </div>
      </header>

      {/* Repository operation status banner */}
      {currentRepo && rebaseState?.operation && !rebaseState.busy && (
        <RepoOperationBanner
          key={JSON.stringify([currentRepo.repoId, rebaseState.operation.kind, rebaseState.operation.stoppedOid, rebaseState.operation.progressCurrent])}
          repoId={currentRepo.repoId}
          operation={rebaseState.operation}
          conflictCount={conflictCount}
          onOpenChanges={() => setActiveView("changes")}
          onCompleted={(message) => setNotice({ message, tone: "success" })}
          onLeaveConflict={() => {
            changesPanel.current?.closeConflict();
            setNotice(null);
          }}
        />
      )}

      {/* Error banner with copyable command/stderr */}
      {lastError && (
        <div className="flex items-start justify-between gap-3 border-b border-rose-500/30 bg-rose-950/50 px-4 py-2 text-xs text-rose-100">
          <div className="flex min-w-0 items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <div className="min-w-0">
              <p className="font-medium">{lastError.message}</p>
              {lastError.command && (
                <p className="mt-0.5 truncate font-mono text-[11px] text-rose-300/80">
                  $ {lastError.command}
                </p>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const payload = [
                  `[${lastError.code}] ${lastError.message}`,
                  lastError.command ? `Command: ${lastError.command}` : null,
                  lastError.stderr ? `Stderr:\n${lastError.stderr}` : null,
                ]
                  .filter(Boolean)
                  .join("\n");
                void ipc.copyText(payload).catch((err) => setLastError(normalizeAppError(err)));
              }}
              className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-900/50 px-2 py-0.5 text-[11px] text-rose-100 hover:bg-rose-800/60"
            >
              <Copy className="h-3 w-3" />
              Copy Error
            </button>
            <button
              type="button"
              onClick={() => setLastError(null)}
              className="rounded p-0.5 text-rose-300 hover:bg-rose-900/60 hover:text-white"
              aria-label="Dismiss error"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main workspace body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {currentRepo ? (
          <>
            <Sidebar
              key={currentRepo.repoId}
              repo={currentRepo}
              changesCount={changesCount}
              conflictCount={conflictCount}
            />
            <main className="relative min-w-0 flex-1 overflow-hidden">
              {activeView === "graph" ? (
                <CommitGraphView
                  key={currentRepo.repoId}
                  repoId={currentRepo.repoId}
                  onNotice={(message, tone = "success") =>
                    setNotice({ message, tone })
                  }
                />
              ) : (
                <ChangesPanel
                  ref={changesPanel}
                  key={currentRepo.repoId}
                  repoId={currentRepo.repoId}
                  status={status}
                  isLoading={statusLoading}
                  isBare={currentRepo.info.isBare}
                />
              )}
              {historyWorkspace &&
                historyWorkspace.repoId === currentRepo.repoId && (
                  <div className="absolute inset-0 z-30 overflow-hidden bg-[var(--tine-bg)]">
                    <Suspense
                      fallback={
                        <div className="flex h-full items-center justify-center gap-2 bg-[var(--tine-bg)] text-xs text-slate-400">
                          <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                          Loading file history…
                        </div>
                      }
                    >
                      <FileHistoryView
                        key={`${currentRepo.repoId}:${historyWorkspace.id}`}
                        repoId={currentRepo.repoId}
                        workspace={historyWorkspace}
                      />
                    </Suspense>
                  </div>
                )}
            </main>
          </>
        ) : (
          <main className="flex flex-1 flex-col items-center justify-center p-8">
            <div className="w-full max-w-lg rounded-xl border border-slate-800 bg-[var(--tine-panel)] p-6 shadow-2xl">
              <div className="flex items-center gap-3">
                <img src="/tine-icon.svg" alt="Tine" className="h-11 w-11" />
                <div>
                  <h1 className="text-xl font-semibold text-white">Welcome to Tine</h1>
                  <p className="text-xs text-slate-400">
                    Fast, lightweight Git desktop client · M0 Prototype
                  </p>
                </div>
              </div>

              {!isDesktop && (
                <div className="mt-4 rounded-md border border-amber-500/40 bg-amber-950/30 p-3 text-xs text-amber-200">
                  Running in browser preview mode. Launch with{" "}
                  <code className="rounded bg-slate-900 px-1.5 py-0.5 font-mono">
                    pnpm tauri dev
                  </code>{" "}
                  to connect to the Rust Git engine.
                </div>
              )}

              <div className="mt-5 flex flex-col gap-3">
                <button
                  type="button"
                  disabled={opening || !isDesktop}
                  onClick={() => void handleBrowseAndOpen()}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <FolderOpen className="h-4 w-4" />
                  Open Local Repository...
                </button>

                <form onSubmit={handlePathSubmit} className="flex gap-2">
                  <input
                    type="text"
                    value={pathInput}
                    onChange={(e) => setPathInput(e.target.value)}
                    placeholder="/path/to/git/repository"
                    className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500"
                  />
                  <button
                    type="submit"
                    disabled={opening || !pathInput.trim() || !isDesktop}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-100 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Open
                  </button>
                </form>
              </div>

              {recentRepoPaths.length > 0 && (
                <div className="mt-6 border-t border-slate-800 pt-4">
                  <h2 className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                    <Clock className="h-3.5 w-3.5" />
                    Recent Repositories
                  </h2>
                  <ul className="space-y-1">
                    {recentRepoPaths.map((repoPath) => (
                      <li key={repoPath}>
                        <button
                          type="button"
                          disabled={opening || !isDesktop}
                          onClick={() => void handleOpenPath(repoPath)}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:opacity-50"
                        >
                          <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          <span className="truncate font-mono">{repoPath}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </main>
        )}
      </div>

      {/* Interactive rebase dialogs */}
      {currentRepo && isDesktop && rebaseState?.pendingPlan && (
        <RebasePlanDialog
          key={`${rebaseState.pendingPlan.baseOid}:${rebaseState.pendingPlan.headOid}`}
          repoId={currentRepo.repoId}
          plan={rebaseState.pendingPlan}
        />
      )}
      {currentRepo && isDesktop && rebaseState?.pendingMessage && (
        <RebaseMessageDialog
          key={rebaseState.pendingMessage.id}
          repoId={currentRepo.repoId}
          request={rebaseState.pendingMessage}
        />
      )}

      {pendingLeave && (
        <ConflictDialog
          title="Unsaved conflict edits"
          tone="warning"
          onCancel={cancelLeave}
          footer={
            <>
              <button
                type="button"
                onClick={cancelLeave}
                className={dialogSecondaryButton}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmLeave}
                className={dialogDangerButton}
              >
                Discard & Continue
              </button>
            </>
          }
        >
          <p>
            {pendingLeave.purpose} will close the conflict editor for{" "}
            <span className="break-all font-mono text-slate-100">
              {pendingLeave.path}
            </span>
            , and it has unsaved changes.
          </p>
          <p className="text-[11px] text-slate-400">
            Save or copy your conflict resolution result before leaving this
            repository.
          </p>
        </ConflictDialog>
      )}

      {notice && (
        <div
          role="status"
          className={`fixed right-4 bottom-10 z-40 flex max-w-md items-center gap-2 rounded-md border bg-slate-900 px-3 py-2 text-xs shadow-xl ${
            notice.tone === "warning"
              ? "border-amber-500/50 text-amber-100"
              : "border-emerald-500/40 text-emerald-100"
          }`}
        >
          <span className="min-w-0">{notice.message}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label="Dismiss notification"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Collapsible Git Command Log drawer */}
      <CommandLogDrawer />

      {/* Bottom status bar */}
      <footer className="flex h-6 shrink-0 items-center justify-between border-t border-slate-800 bg-slate-950 px-3 text-[11px] text-slate-400 select-none">
        <div className="flex min-w-0 items-center gap-3">
          {currentRepo ? (
            <span className="truncate font-mono text-slate-500">{currentRepo.info.rootPath}</span>
          ) : (
            <span className="text-slate-500">No repository open</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3">
          {gitEnv && (
            <span
              className={gitEnv.supported ? "text-slate-400" : "font-medium text-rose-400"}
              title={gitEnv.versionRaw}
            >
              git {gitEnv.major}.{gitEnv.minor}.{gitEnv.patch}
              {!gitEnv.supported && ` (requires >= ${gitEnv.minSupported})`}
            </span>
          )}
          <button
            type="button"
            onClick={toggleCommandLog}
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition ${
              commandLogOpen
                ? "bg-emerald-500/20 text-emerald-300"
                : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            }`}
          >
            <Terminal className="h-3 w-3" />
            <span>Command Log</span>
          </button>
        </div>
      </footer>
    </div>
  );
}
