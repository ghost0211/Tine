import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDownWideNarrow,
  GitBranch,
  GitCommitHorizontal,
  History as HistoryIcon,
  Loader2,
  Play,
  Search,
  Tag,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { formatCommitTime, formatExactDate } from "@/lib/format";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { refreshRelatedWorktrees } from "@/lib/repoRefresh";
import { worktreesQueryKey } from "@/lib/worktreeModel";
import type {
  CommitOperationKind,
  CommitOperationResult,
  GraphRow,
  RefInfo,
} from "@/lib/types";
import { getWorkspaceOrDefault } from "@/lib/workspaceModel";
import { useUiStore } from "@/stores/uiStore";
import { describeCommitOperationResult } from "@/features/commit-operation/commitOperation";
import { returnToSuspendedHistory } from "@/features/history/openHistory";
import { useHistoryStore } from "@/features/history/historyStore";
import type { CommitContextTarget } from "./CommitContextMenu";
import { GraphLaneCell } from "./GraphLaneCell";
import { graphWidthForColumns, ROW_HEIGHT } from "./graphGeometry";

const CommitContextMenu = lazy(() =>
  import("./CommitContextMenu").then((m) => ({ default: m.CommitContextMenu })),
);

const CommitOperationDialog = lazy(() =>
  import("@/features/commit-operation/CommitOperationDialog").then((module) => ({ default: module.CommitOperationDialog })),
);

const CommitDetailPane = lazy(() =>
  import("./CommitDetailPane").then((module) => ({ default: module.CommitDetailPane })),
);

const CreateWorktreeDialog = lazy(() =>
  import("@/features/worktrees/WorktreeDialogs").then((module) => ({
    default: module.CreateWorktreeDialog,
  })),
);

interface CommitGraphViewProps {
  repoId: string;
  onOpenRepoPath?: (path: string) => void;
  onNotice?: (message: string, tone?: "success" | "warning") => void;
}

interface OperationDialogTarget {
  repoId: string;
  kind: CommitOperationKind;
  sourceOid: string;
}

function RefBadge({ item }: { item: RefInfo }) {
  if (item.kind === "tag") {
    return (
      <span className="inline-flex max-w-[140px] items-center gap-1 truncate rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-200">
        <Tag className="h-2.5 w-2.5 shrink-0" />
        <span className="truncate">{item.name}</span>
      </span>
    );
  }
  if (item.kind === "remoteBranch") {
    return (
      <span className="inline-flex max-w-[150px] items-center gap-1 truncate rounded border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.5 text-[11px] font-medium text-sky-300">
        <span className="truncate">{item.name}</span>
      </span>
    );
  }
  if (item.isHead) {
    return (
      <span className="inline-flex max-w-[150px] items-center gap-1 truncate rounded border border-emerald-400/50 bg-emerald-500/20 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-200">
        <GitBranch className="h-2.5 w-2.5 shrink-0" />
        <span className="truncate">{item.name}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex max-w-[150px] items-center gap-1 truncate rounded border border-slate-600/70 bg-slate-800/90 px-1.5 py-0.5 text-[11px] font-medium text-slate-200">
      <GitBranch className="h-2.5 w-2.5 shrink-0 text-slate-400" />
      <span className="truncate">{item.name}</span>
    </span>
  );
}

export function CommitGraphView({ repoId, onOpenRepoPath, onNotice }: CommitGraphViewProps) {
  const workspace = useUiStore(
    (s) => s.workspaces[repoId] ?? getWorkspaceOrDefault(s.workspaces, repoId),
  );
  const updateWorkspace = useUiStore((s) => s.updateWorkspace);
  const graphScope = workspace.graphScope;
  const graphSort = workspace.graphSort;
  const graphSearch = workspace.graphSearch;
  const selectedCommitOid = workspace.selectedCommitOid;
  const graphRevealOid = workspace.graphRevealOid;
  const suspendedHistory = useHistoryStore((s) =>
    s.activeRepoId === repoId
      ? s.suspended
      : (s.entries[repoId]?.suspended ?? null),
  );
  const setGraphScope = (scope: typeof graphScope) =>
    updateWorkspace(repoId, { graphScope: scope, selectedCommitOid: null });
  const setGraphSort = (sort: typeof graphSort) =>
    updateWorkspace(repoId, { graphSort: sort, selectedCommitOid: null });
  const setGraphSearch = (search: string) =>
    updateWorkspace(repoId, { graphSearch: search });
  const setSelectedCommitOid = (oid: string | null) =>
    updateWorkspace(repoId, { selectedCommitOid: oid });
  const setGraphRevealOid = (oid: string | null) =>
    updateWorkspace(repoId, { graphRevealOid: oid });
  const reportError = (err: unknown) =>
    useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
  const queryClient = useQueryClient();
  const [startingRebase, setStartingRebase] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    target: CommitContextTarget;
    x: number;
    y: number;
  } | null>(null);
  const [operationDialog, setOperationDialog] =
    useState<OperationDialogTarget | null>(null);
  const [worktreeCommitOid, setWorktreeCommitOid] = useState<string | null>(null);
  const repoForWorktree = useUiStore(
    (s) => s.openRepos.find((r) => r.repoId === repoId) ?? null,
  );
  const { data: cachedWorktrees = [] } = useQuery({
    queryKey: worktreesQueryKey(repoId),
    queryFn: () => ipc.listWorktrees(repoId),
    enabled: Boolean(worktreeCommitOid) && ipc.isDesktop(),
    staleTime: 15_000,
  });
  const [revealOid, setRevealOid] = useState<string | null>(null);
  const revealGraphFetchesRef = useRef<{ oid: string | null; count: number }>({
    oid: null,
    count: 0,
  });

  useEffect(() => {
    setContextMenu(null);
    setOperationDialog(null);
    setRevealOid(null);
  }, [repoId]);

  const openOperationDialog = (kind: CommitOperationKind, oid: string) => {
    setContextMenu(null);
    setOperationDialog({ repoId, kind, sourceOid: oid });
  };

  const handleOperationResult = (
    dialogRepoId: string,
    result: CommitOperationResult,
  ) => {
    const view = describeCommitOperationResult(result);
    const isCurrentRepo =
      useUiStore.getState().activeRepoId === dialogRepoId;
    setOperationDialog(null);
    setContextMenu(null);
    if (!isCurrentRepo) return;
    onNotice?.(view.message, view.tone);
    if (view.openLocalChanges) {
      useUiStore.getState().updateWorkspace(dialogRepoId, {
        activeView: "changes",
      });
    }
    if (view.selectCommitOid) {
      useUiStore.getState().updateWorkspace(dialogRepoId, {
        selectedCommitOid: view.selectCommitOid,
        graphRevealOid: view.selectCommitOid,
      });
      setRevealOid(view.selectCommitOid);
    }
  };

  const { data: rebaseState } = useQuery({
    queryKey: ["repo", repoId, "rebaseState"],
    queryFn: () => ipc.getRebaseState(repoId),
    enabled: ipc.isDesktop(),
    staleTime: 0,
  });

  const operationActive =
    Boolean(rebaseState?.operation) ||
    Boolean(rebaseState?.pendingPlan) ||
    Boolean(rebaseState?.pendingMessage) ||
    Boolean(rebaseState?.sessionActive);

  async function handleStartInteractiveRebase() {
    if (!selectedCommitOid || startingRebase || operationActive) return;
    setStartingRebase(true);
    useUiStore.getState().setRepoError(repoId, null);
    try {
      const result = await ipc.startInteractiveRebase(repoId, selectedCommitOid);
      queryClient.setQueryData(["repo", repoId, "rebaseState"], result.state);
    } catch (err) {
      reportError(err);
    } finally {
      setStartingRebase(false);
    }
  }

  const [debouncedSearch, setDebouncedSearch] = useState(graphSearch);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(graphSearch.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [graphSearch]);

  const queryKey = useMemo(
    () => ["repo", repoId, "graph", graphScope, graphSort, debouncedSearch] as const,
    [repoId, graphScope, graphSort, debouncedSearch],
  );

  const {
    data,
    isLoading,
    isFetchingNextPage,
    hasNextPage: morePages,
    fetchNextPage,
    error,
  } = useInfiniteQuery({
    queryKey,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      pageParam
        ? ipc.getGraphNextPage(pageParam, 200)
        : ipc.startGraphSession(
            repoId,
            {
              scope: graphScope,
              sort: graphSort,
              search: debouncedSearch || null,
            },
            200,
          ),
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.sessionId : undefined),
    // Starting a different graph query replaces this repo's walker. Never
    // reuse a previous filter's cursor when switching back to it.
    gcTime: 0,
    retry: false,
  });

  const hasNextPage = morePages && !error;
  const rows: GraphRow[] = useMemo(
    () => data?.pages.flatMap((page) => page.rows) ?? [],
    [data],
  );

  const maxColumns = useMemo(() => {
    const pages = data?.pages;
    if (!pages || pages.length === 0) return 1;
    return pages[pages.length - 1].maxColumns;
  }, [data]);

  const firstPageMs = data?.pages[0]?.elapsedMs ?? null;
  const graphColWidth = Math.max(60, graphWidthForColumns(maxColumns));

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const restoredScrollRef = useRef(false);
  const scrollFrameRef = useRef<number | null>(null);
  const scrollTopPendingRef = useRef(0);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 16,
  });

  const virtualItems = virtualizer.getVirtualItems();

  useEffect(() => {
    return () => {
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current);
      }
    };
  }, []);

  // Restore the saved commit anchor or scroll offset after the first page loads.
  useEffect(() => {
    if (restoredScrollRef.current || rows.length === 0) return;
    restoredScrollRef.current = true;
    const saved = getWorkspaceOrDefault(
      useUiStore.getState().workspaces,
      repoId,
    );
    if (saved.graphAnchorOid) {
      const index = rows.findIndex(
        (row) => row.commit.oid === saved.graphAnchorOid,
      );
      if (index >= 0) {
        virtualizer.scrollToIndex(index, { align: "start" });
        return;
      }
    }
    if (saved.graphScrollTop > 0) {
      const top = saved.graphScrollTop;
      window.requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = top;
      });
    }
  }, [repoId, rows, virtualizer]);

  useEffect(() => {
    if (!revealOid || rows.length === 0) return;
    const index = rows.findIndex((row) => row.commit.oid === revealOid);
    if (index >= 0) {
      virtualizer.scrollToIndex(index, { align: "center" });
      setRevealOid(null);
    }
  }, [revealOid, rows, virtualizer]);

  useEffect(() => {
    if (!graphRevealOid || rows.length === 0) return;
    const index = rows.findIndex((row) => row.commit.oid === graphRevealOid);
    if (index >= 0) {
      virtualizer.scrollToIndex(index, { align: "center" });
      revealGraphFetchesRef.current = { oid: null, count: 0 };
      setGraphRevealOid(null);
      return;
    }
    if (hasNextPage && !isFetchingNextPage) {
      if (revealGraphFetchesRef.current.oid !== graphRevealOid) {
        revealGraphFetchesRef.current = { oid: graphRevealOid, count: 0 };
      }
      if (revealGraphFetchesRef.current.count < 25) {
        revealGraphFetchesRef.current.count += 1;
        void fetchNextPage();
      } else {
        revealGraphFetchesRef.current = { oid: null, count: 0 };
        setGraphRevealOid(null);
      }
      return;
    }
    if (!hasNextPage && !isLoading) {
      revealGraphFetchesRef.current = { oid: null, count: 0 };
      setGraphRevealOid(null);
    }
  }, [
    graphRevealOid,
    rows,
    hasNextPage,
    isFetchingNextPage,
    isLoading,
    virtualizer,
    fetchNextPage,
    setGraphRevealOid,
  ]);

  // Trigger next page fetch smoothly as user approaches the bottom of loaded rows
  useEffect(() => {
    const lastItem = virtualItems[virtualItems.length - 1];
    if (!lastItem) return;
    if (lastItem.index >= rows.length - 40 && hasNextPage && !isFetchingNextPage) {
      void fetchNextPage();
    }
  }, [virtualItems, rows.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--tine-bg)]">
      {/* Graph toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[var(--tine-panel)] px-3 py-2">
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md border border-slate-700/80 bg-slate-900 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setGraphScope("allRefs")}
              className={`rounded px-2.5 py-1 transition ${
                graphScope === "allRefs"
                  ? "bg-slate-700 font-medium text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              All Refs
            </button>
            <button
              type="button"
              onClick={() => setGraphScope("currentBranch")}
              className={`rounded px-2.5 py-1 transition ${
                graphScope === "currentBranch"
                  ? "bg-slate-700 font-medium text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Current Branch
            </button>
          </div>

          <button
            type="button"
            onClick={() => setGraphSort(graphSort === "commitTime" ? "topo" : "commitTime")}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-900 px-2.5 py-1 text-xs text-slate-300 transition hover:border-slate-600 hover:text-white"
            title="Toggle commit ordering mode"
          >
            <ArrowDownWideNarrow className="h-3.5 w-3.5 text-emerald-400" />
            {graphSort === "commitTime" ? "Commit Time" : "Topo Order"}
          </button>

          <span className="text-xs text-slate-500">
            {rows.length.toLocaleString()}
            {hasNextPage ? "+" : ""} commits
            {firstPageMs !== null ? ` · first page ${firstPageMs}ms` : ""}
          </span>

          {suspendedHistory?.repoId === repoId && (
            <button
              type="button"
              onClick={() => returnToSuspendedHistory(repoId)}
              title="Return to the suspended File History / Blame view"
              className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-200 transition hover:border-emerald-400 hover:bg-emerald-500/20 hover:text-white"
            >
              <HistoryIcon className="h-3.5 w-3.5" />
              Return to File History
            </button>
          )}

          <button
            type="button"
            disabled={!selectedCommitOid || startingRebase || operationActive}
            onClick={() => void handleStartInteractiveRebase()}
            title={
              operationActive
                ? "Finish or abort the current repository operation first"
                : selectedCommitOid
                  ? "Interactive rebase the commits after the selected base commit"
                  : "Select a commit to use as the rebase base"
            }
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 transition hover:border-emerald-500/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            {startingRebase ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
            ) : (
              <Play className="h-3.5 w-3.5 text-emerald-400" />
            )}
            <span>Interactive Rebase...</span>
          </button>
        </div>

        <div className="relative w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={graphSearch}
            onChange={(e) => setGraphSearch(e.target.value)}
            placeholder="Filter subject, author, SHA..."
            className="w-full rounded-md border border-slate-700/80 bg-slate-900 py-1 pr-7 pl-8 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500/70"
          />
          {graphSearch && (
            <button
              type="button"
              onClick={() => setGraphSearch("")}
              className="absolute top-1/2 right-2 -translate-y-1/2 text-slate-500 hover:text-slate-300"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Column headers */}
      <div className="flex items-center border-b border-slate-800/80 bg-slate-900/60 px-2 py-1 text-[11px] font-medium tracking-wide text-slate-400 uppercase select-none">
        <div style={{ width: graphColWidth }} className="shrink-0 pl-2">
          Graph
        </div>
        <div className="min-w-0 flex-1 px-2">Description</div>
        <div className="w-36 shrink-0 px-2">Author</div>
        <div className="w-24 shrink-0 px-2 text-right">Date</div>
        <div className="w-20 shrink-0 px-2 text-right font-mono">SHA</div>
      </div>

      {/* Virtualized commit list */}
      <div
        ref={scrollRef}
        onScroll={(event) => {
          scrollTopPendingRef.current = event.currentTarget.scrollTop;
          if (scrollFrameRef.current !== null) return;
          scrollFrameRef.current = window.requestAnimationFrame(() => {
            scrollFrameRef.current = null;
            const top = scrollTopPendingRef.current;
            const anchorIndex = Math.max(
              0,
              Math.floor(top / ROW_HEIGHT),
            );
            updateWorkspace(repoId, {
              graphScrollTop: top,
              graphAnchorOid: rows[anchorIndex]?.commit.oid ?? null,
            });
          });
        }}
        className="min-h-0 flex-1 overflow-auto"
      >
        {isLoading ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            Loading commit graph...
          </div>
        ) : error ? (
          <div className="p-4 text-sm text-rose-300">
            Failed to load commit graph: {String((error as { message?: string }).message ?? error)}
          </div>
        ) : rows.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-slate-500">
            <GitCommitHorizontal className="h-8 w-8 text-slate-700" />
            <p>{debouncedSearch ? "No commits match your filter." : "No commits in this repository yet."}</p>
          </div>
        ) : (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualItems.map((vRow) => {
              const row = rows[vRow.index];
              const isSelected = row.commit.oid === selectedCommitOid;
              return (
                <div
                  key={row.commit.oid}
                  onClick={() => setSelectedCommitOid(row.commit.oid)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setSelectedCommitOid(row.commit.oid);
                    setContextMenu({
                      target: {
                        oid: row.commit.oid,
                        shortOid: row.commit.shortOid,
                        subject: row.commit.subject,
                      },
                      x: event.clientX,
                      y: event.clientY,
                    });
                  }}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${ROW_HEIGHT}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className={`flex cursor-pointer items-center border-b border-slate-900/70 px-2 text-xs transition-colors select-none ${
                    isSelected
                      ? "bg-emerald-500/15 text-white"
                      : "hover:bg-slate-800/60 text-slate-200"
                  }`}
                >
                  <GraphLaneCell row={row} width={graphColWidth} />

                  <div className="flex min-w-0 flex-1 items-center gap-1.5 px-2">
                    {row.commit.refs.slice(0, 3).map((r) => (
                      <RefBadge key={r.fullName} item={r} />
                    ))}
                    {row.commit.refs.length > 3 && (
                      <span className="rounded bg-slate-800 px-1 py-0.5 text-[10px] text-slate-400">
                        +{row.commit.refs.length - 3}
                      </span>
                    )}
                    <span className="truncate font-normal text-slate-100">
                      {row.commit.subject || "(no commit message)"}
                    </span>
                  </div>

                  <div className="w-36 shrink-0 truncate px-2 text-slate-400">
                    {row.commit.authorName}
                  </div>
                  <div
                    className="w-24 shrink-0 px-2 text-right text-slate-400"
                    title={formatExactDate(row.commit.commitTime)}
                  >
                    {formatCommitTime(row.commit.commitTime)}
                  </div>
                  <div className="w-20 shrink-0 px-2 text-right font-mono text-[11px] text-slate-500">
                    {row.commit.shortOid}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {isFetchingNextPage && (
          <div className="flex items-center justify-center gap-2 py-2 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
            Loading more commits...
          </div>
        )}
      </div>

      {/* Selected commit detail & file diff pane */}
      {selectedCommitOid && (
        <Suspense fallback={<div className="p-3 text-xs text-slate-400">Loading commit details…</div>}>
          <CommitDetailPane
            repoId={repoId}
            oid={selectedCommitOid}
            onUnavailable={(message) => {
              setSelectedCommitOid(null);
              onNotice?.(message, "warning");
            }}
            onClose={() => setSelectedCommitOid(null)}
            onCherryPick={(oid) => openOperationDialog("cherryPick", oid)}
            onRevert={(oid) => openOperationDialog("revert", oid)}
            onCreateWorktree={(oid) => setWorktreeCommitOid(oid)}
          />
        </Suspense>
      )}

      {contextMenu && (
        <Suspense fallback={null}>
          <CommitContextMenu
            target={contextMenu.target}
            x={contextMenu.x}
            y={contextMenu.y}
            onClose={() => setContextMenu(null)}
            onCherryPick={(oid) => openOperationDialog("cherryPick", oid)}
            onRevert={(oid) => openOperationDialog("revert", oid)}
            onCreateWorktree={(oid) => setWorktreeCommitOid(oid)}
          />
        </Suspense>
      )}

      {worktreeCommitOid && repoForWorktree && (
        <Suspense fallback={null}>
          <CreateWorktreeDialog
            repoId={repoId}
            refs={repoForWorktree.refs}
            worktrees={cachedWorktrees}
            initial={{ mode: "newBranch", startPoint: worktreeCommitOid }}
            onClose={() => setWorktreeCommitOid(null)}
            onCreated={(result, openAfterCreate) => {
              setWorktreeCommitOid(null);
              onNotice?.(result.message, result.warnings.length > 0 ? "warning" : "success");
              void refreshRelatedWorktrees(queryClient, repoId, true);
              void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
              if (openAfterCreate) onOpenRepoPath?.(result.path);
            }}
          />
        </Suspense>
      )}

      {operationDialog && (
        <Suspense fallback={null}>
          <CommitOperationDialog
            key={`${operationDialog.repoId}:${operationDialog.kind}:${operationDialog.sourceOid}`}
            repoId={operationDialog.repoId}
            kind={operationDialog.kind}
            sourceOid={operationDialog.sourceOid}
            onClose={() => setOperationDialog(null)}
            onResult={(result) =>
              handleOperationResult(operationDialog.repoId, result)
            }
          />
        </Suspense>
      )}
    </div>
  );
}
