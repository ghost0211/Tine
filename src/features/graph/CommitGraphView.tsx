import { useVirtualRowLayout } from "@/lib/useVirtualRowLayout";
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
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useCommandHandlers } from "@/commands/commandRegistry";
import { formatLocalizedNumber, t as translateGlobal, useI18n } from "@/i18n";
import { formatCommitTime, formatExactDate } from "@/lib/format";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { commitGraphRowHeight } from "@/lib/layoutMetrics";
import { refreshRelatedWorktrees } from "@/lib/repoRefresh";
import { isImeEvent } from "@/lib/shortcutParser";
import { worktreesQueryKey } from "@/lib/worktreeModel";
import type {
  CommitOperationKind,
  CommitOperationResult,
  GraphRow,
  RefInfo,
} from "@/lib/types";
import { getWorkspaceOrDefault } from "@/lib/workspaceModel";
import {
  formatWithShortcut,
  useCommandShortcutLabel,
  useSettingsStore,
} from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";
import { describeCommitOperationResult } from "@/features/commit-operation/commitOperation";
import { returnToSuspendedHistory } from "@/features/history/openHistory";
import { useHistoryStore } from "@/features/history/historyStore";
import type { CommitContextTarget } from "./CommitContextMenu";
import { GraphLaneCell } from "./GraphLaneCell";
import { graphWidthForColumns } from "./graphGeometry";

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
      <span className="inline-flex max-w-[140px] items-center gap-1 truncate rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-caption font-medium text-warning-text">
        <Tag className="h-2.5 w-2.5 shrink-0" />
        <span className="truncate">{item.name}</span>
      </span>
    );
  }
  if (item.kind === "remoteBranch") {
    return (
      <span className="inline-flex max-w-[150px] items-center gap-1 truncate rounded border border-info-border bg-info-soft px-1.5 py-0.5 text-caption font-medium text-info-text">
        <span className="truncate">{item.name}</span>
      </span>
    );
  }
  if (item.isHead) {
    return (
      <span className="inline-flex max-w-[150px] items-center gap-1 truncate rounded border border-accent-border bg-accent-soft px-1.5 py-0.5 text-caption font-semibold text-accent-text">
        <GitBranch className="h-2.5 w-2.5 shrink-0" />
        <span className="truncate">{item.name}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex max-w-[150px] items-center gap-1 truncate rounded border border-border-strong bg-surface-subtle px-1.5 py-0.5 text-caption font-medium text-text-secondary">
      <GitBranch className="h-2.5 w-2.5 shrink-0 text-text-muted" />
      <span className="truncate">{item.name}</span>
    </span>
  );
}

export function CommitGraphView({ repoId, onOpenRepoPath, onNotice }: CommitGraphViewProps) {
  const { t, locale } = useI18n();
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

  const uiFontSize = useSettingsStore((s) => s.appearance.uiFontSize);
  const rowHeight = commitGraphRowHeight(uiFontSize);

  const firstPageMs = data?.pages[0]?.elapsedMs ?? null;
  const graphColWidth = Math.max(60, graphWidthForColumns(maxColumns));

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const detailHostRef = useRef<HTMLDivElement | null>(null);
  const searchShortcut = useCommandShortcutLabel("graph.focusSearch");
  const restoredScrollRef = useRef(false);
  const scrollFrameRef = useRef<number | null>(null);
  const scrollTopPendingRef = useRef(0);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 16,
  });

  useVirtualRowLayout(virtualizer, rowHeight);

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

  const focusCommitDetail = () => {
    const pane = detailHostRef.current?.querySelector<HTMLElement>(
      '[data-tine-commit-detail="true"]',
    );
    pane?.focus();
  };

  const handleGraphKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeEvent(event) || rows.length === 0) return;
    const el = event.target as HTMLElement | null;
    if (el && el.closest("input, textarea, select, button")) return;

    const currentIndex = selectedCommitOid
      ? rows.findIndex((row) => row.commit.oid === selectedCommitOid)
      : -1;
    const pageStep = Math.max(
      1,
      Math.floor((scrollRef.current?.clientHeight ?? 320) / rowHeight) - 1,
    );

    let nextIndex = -1;
    if (event.key === "ArrowDown") {
      nextIndex = currentIndex < 0 ? 0 : Math.min(rows.length - 1, currentIndex + 1);
    } else if (event.key === "ArrowUp") {
      nextIndex = currentIndex < 0 ? 0 : Math.max(0, currentIndex - 1);
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      // Navigate within currently loaded rows without triggering unbounded history loading.
      nextIndex = rows.length - 1;
    } else if (event.key === "PageDown") {
      nextIndex = Math.min(rows.length - 1, Math.max(0, currentIndex) + pageStep);
    } else if (event.key === "PageUp") {
      nextIndex = Math.max(0, (currentIndex < 0 ? 0 : currentIndex) - pageStep);
    } else if (event.key === "Enter" && selectedCommitOid) {
      event.preventDefault();
      focusCommitDetail();
      return;
    }
    if (nextIndex < 0) return;
    event.preventDefault();
    const targetRow = rows[nextIndex];
    if (!targetRow) return;
    setSelectedCommitOid(targetRow.commit.oid);
    virtualizer.scrollToIndex(nextIndex, { align: "auto" });
  };

  useCommandHandlers(repoId, {
    "graph.focusSearch": {
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: () => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      },
    },
    "graph.clearSearch": {
      getAvailability: () =>
        graphSearch.length > 0
          ? { enabled: true, reason: null }
          : { enabled: false, reason: translateGlobal("graph.searchFilterEmpty") },
      execute: () => setGraphSearch(""),
    },
    "graph.copyCommitOid": {
      getAvailability: () =>
        selectedCommitOid
          ? { enabled: true, reason: null }
          : { enabled: false, reason: translateGlobal("graph.selectCommitFirst") },
      validateSnapshot: (snapshot) => {
        if (snapshot.selectedCommitOid && snapshot.selectedCommitOid !== selectedCommitOid) {
          return translateGlobal("graph.staleCopySha");
        }
        return null;
      },
      execute: () => {
        if (!selectedCommitOid) return;
        const oid = selectedCommitOid;
        void ipc
          .copyText(oid)
          .then(() =>
            onNotice?.(
              translateGlobal("graph.copiedShaNotice", { sha: oid.slice(0, 7) }),
              "success",
            ),
          )
          .catch(reportError);
      },
    },
    "graph.openCommitDetails": {
      getAvailability: () =>
        selectedCommitOid
          ? { enabled: true, reason: null }
          : { enabled: false, reason: translateGlobal("graph.selectCommitFirst") },
      execute: () => focusCommitDetail(),
    },
    "graph.cherryPickSelected": {
      getAvailability: () => {
        if (!selectedCommitOid) {
          return { enabled: false, reason: translateGlobal("graph.selectCommitFirst") };
        }
        if (operationActive) {
          return {
            enabled: false,
            reason: translateGlobal("graph.operationActiveBlocked"),
          };
        }
        return { enabled: true, reason: null };
      },
      validateSnapshot: (snapshot) => {
        if (snapshot.selectedCommitOid && snapshot.selectedCommitOid !== selectedCommitOid) {
          return translateGlobal("graph.staleCherryPick");
        }
        return null;
      },
      execute: () => {
        if (!selectedCommitOid) return;
        openOperationDialog("cherryPick", selectedCommitOid);
      },
    },
    "graph.revertSelected": {
      getAvailability: () => {
        if (!selectedCommitOid) {
          return { enabled: false, reason: translateGlobal("graph.selectCommitFirst") };
        }
        if (operationActive) {
          return {
            enabled: false,
            reason: translateGlobal("graph.operationActiveBlocked"),
          };
        }
        return { enabled: true, reason: null };
      },
      validateSnapshot: (snapshot) => {
        if (snapshot.selectedCommitOid && snapshot.selectedCommitOid !== selectedCommitOid) {
          return translateGlobal("graph.staleRevert");
        }
        return null;
      },
      execute: () => {
        if (!selectedCommitOid) return;
        openOperationDialog("revert", selectedCommitOid);
      },
    },
    "graph.startInteractiveRebase": {
      getAvailability: () => {
        if (!selectedCommitOid) {
          return { enabled: false, reason: translateGlobal("graph.selectBaseCommitFirst") };
        }
        if (operationActive || startingRebase) {
          return {
            enabled: false,
            reason: translateGlobal("graph.interactiveRebaseBlocked"),
          };
        }
        return { enabled: true, reason: null };
      },
      validateSnapshot: (snapshot) => {
        if (snapshot.selectedCommitOid && snapshot.selectedCommitOid !== selectedCommitOid) {
          return translateGlobal("graph.staleRebase");
        }
        return null;
      },
      execute: () => {
        void handleStartInteractiveRebase();
      },
    },
  });

  const formattedCount = formatLocalizedNumber(rows.length, locale);

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      {/* Graph toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-panel px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-border bg-surface-subtle p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setGraphScope("allRefs")}
              className={`rounded px-2.5 py-1 transition ${
                graphScope === "allRefs"
                  ? "bg-segment-active font-medium text-text-strong shadow-xs"
                  : "text-text-muted hover:text-text-strong"
              }`}
            >
              {t("graph.allRefs")}
            </button>
            <button
              type="button"
              onClick={() => setGraphScope("currentBranch")}
              className={`rounded px-2.5 py-1 transition ${
                graphScope === "currentBranch"
                  ? "bg-segment-active font-medium text-text-strong shadow-xs"
                  : "text-text-muted hover:text-text-strong"
              }`}
            >
              {t("graph.currentBranch")}
            </button>
          </div>

          <button
            type="button"
            onClick={() => setGraphSort(graphSort === "commitTime" ? "topo" : "commitTime")}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-control-bg px-2.5 py-1 text-xs text-text-secondary transition hover:border-border-strong hover:bg-control-hover hover:text-text-strong"
            title={t("graph.toggleSortTooltip")}
          >
            <ArrowDownWideNarrow className="h-3.5 w-3.5 text-accent-icon" />
            {graphSort === "commitTime" ? t("graph.commitTime") : t("graph.topoOrder")}
          </button>

          <span className="text-xs text-text-faint">
            {hasNextPage
              ? t("graph.commitsCountPlus", { count: formattedCount })
              : t("graph.commitsCount", { count: formattedCount })}
            {firstPageMs !== null
              ? ` · ${t("graph.firstPageMs", { ms: firstPageMs })}`
              : ""}
          </span>

          {suspendedHistory?.repoId === repoId && (
            <button
              type="button"
              onClick={() => returnToSuspendedHistory(repoId)}
              title={t("graph.returnToFileHistoryTooltip")}
              className="inline-flex items-center gap-1.5 rounded-md border border-accent-border bg-accent-soft px-2.5 py-1 text-xs text-accent-text transition hover:opacity-90"
            >
              <HistoryIcon className="h-3.5 w-3.5" />
              {t("graph.returnToFileHistory")}
            </button>
          )}

          <button
            type="button"
            disabled={!selectedCommitOid || startingRebase || operationActive}
            onClick={() => void handleStartInteractiveRebase()}
            title={
              operationActive
                ? t("graph.interactiveRebaseBlocked")
                : selectedCommitOid
                  ? t("graph.interactiveRebaseTooltip")
                  : t("graph.interactiveRebaseSelectBase")
            }
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-control-bg px-2.5 py-1 text-xs text-text transition hover:border-accent-border hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-40"
          >
            {startingRebase ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-icon" />
            ) : (
              <Play className="h-3.5 w-3.5 text-accent-icon" />
            )}
            <span>{t("graph.interactiveRebase")}</span>
          </button>
        </div>

        <div className="flex w-72 items-center gap-1.5 rounded-md border border-input-border bg-input-bg px-2.5 py-1 transition focus-within:border-focus-ring focus-within:ring-1 focus-within:ring-focus-ring sm:w-80">
          <Search className="h-3.5 w-3.5 shrink-0 text-text-faint" />
          <input
            ref={searchInputRef}
            type="text"
            data-tine-context="graph-search"
            value={graphSearch}
            onChange={(e) => setGraphSearch(e.target.value)}
            placeholder={t("graph.searchPlaceholder")}
            title={formatWithShortcut(t("graph.focusSearchTooltip"), searchShortcut)}
            className="min-w-0 flex-1 bg-transparent text-xs text-text placeholder:text-text-faint outline-none"
          />
          {graphSearch ? (
            <button
              type="button"
              onClick={() => setGraphSearch("")}
              className="shrink-0 rounded text-text-faint hover:text-text-strong focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring"
              aria-label={t("graph.clearSearchAria")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            searchShortcut && (
              <kbd className="pointer-events-none shrink-0 rounded border border-border bg-surface-subtle px-1.5 py-0.5 font-mono text-micro leading-none text-text-faint select-none">
                {searchShortcut}
              </kbd>
            )
          )}
        </div>
      </div>

      {/* Column headers */}
      <div className="flex items-center border-b border-border bg-surface-subtle px-2 py-1 text-caption font-medium tracking-wide text-text-muted uppercase select-none">
        <div style={{ width: graphColWidth }} className="shrink-0 pl-2">
          {t("graph.colGraph")}
        </div>
        <div className="min-w-0 flex-1 px-2">{t("graph.colDescription")}</div>
        <div className="w-36 shrink-0 px-2">{t("graph.colAuthor")}</div>
        <div className="w-24 shrink-0 px-2 text-right">{t("graph.colDate")}</div>
        <div className="w-20 shrink-0 px-2 text-right font-mono">{t("graph.colSha")}</div>
      </div>

      {/* Virtualized commit list */}
      <div
        ref={scrollRef}
        tabIndex={0}
        role="listbox"
        aria-label={t("graph.listAria")}
        data-tine-context="commit-graph-list"
        onKeyDown={handleGraphKeyDown}
        onScroll={(event) => {
          scrollTopPendingRef.current = event.currentTarget.scrollTop;
          if (scrollFrameRef.current !== null) return;
          scrollFrameRef.current = window.requestAnimationFrame(() => {
            scrollFrameRef.current = null;
            const top = scrollTopPendingRef.current;
            const anchorIndex = Math.max(
              0,
              Math.floor(top / rowHeight),
            );
            updateWorkspace(repoId, {
              graphScrollTop: top,
              graphAnchorOid: rows[anchorIndex]?.commit.oid ?? null,
            });
          });
        }}
        className="min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus-ring"
      >
        {isLoading ? (
          <div className="flex h-full items-center justify-center gap-2 text-sm text-text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent-icon" />
            {t("graph.loading")}
          </div>
        ) : error ? (
          <div className="p-4 text-sm text-danger-text">
            {t("graph.loadFailed", {
              message: String((error as { message?: string }).message ?? error),
            })}
          </div>
        ) : rows.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-text-faint">
            <GitCommitHorizontal className="h-8 w-8 text-text-disabled" />
            <p>{debouncedSearch ? t("graph.noMatches") : t("graph.noCommits")}</p>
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
                  role="option"
                  aria-selected={isSelected}
                  data-tine-graph-row={row.commit.oid}
                  onClick={() => {
                    setSelectedCommitOid(row.commit.oid);
                    scrollRef.current?.focus();
                  }}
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
                    height: `${rowHeight}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className={`flex cursor-pointer items-center border-b border-border-subtle px-2 text-xs transition-colors select-none ${
                    isSelected
                      ? "bg-selected text-text-strong"
                      : "hover:bg-hover text-text"
                  }`}
                >
                  <GraphLaneCell
                    row={row}
                    width={graphColWidth}
                    rowHeight={rowHeight}
                  />

                  <div className="flex min-w-0 flex-1 items-center gap-1.5 px-2">
                    {row.commit.refs.slice(0, 3).map((r) => (
                      <RefBadge key={r.fullName} item={r} />
                    ))}
                    {row.commit.refs.length > 3 && (
                      <span className="rounded bg-surface-subtle px-1 py-0.5 text-micro text-text-muted">
                        +{row.commit.refs.length - 3}
                      </span>
                    )}
                    <span className="truncate font-normal text-text-strong">
                      {row.commit.subject || t("common.noCommitMessage")}
                    </span>
                  </div>

                  <div className="w-36 shrink-0 truncate px-2 text-text-muted">
                    {row.commit.authorName}
                  </div>
                  <div
                    className="w-24 shrink-0 px-2 text-right text-text-muted"
                    title={formatExactDate(row.commit.commitTime)}
                  >
                    {formatCommitTime(row.commit.commitTime)}
                  </div>
                  <div className="w-20 shrink-0 px-2 text-right font-mono text-caption text-text-faint">
                    {row.commit.shortOid}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {isFetchingNextPage && (
          <div className="flex items-center justify-center gap-2 py-2 text-xs text-text-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-icon" />
            {t("graph.loadingMore")}
          </div>
        )}
      </div>

      {/* Selected commit detail & file diff pane */}
      {selectedCommitOid && (
        <div ref={detailHostRef} className="contents">
          <Suspense fallback={<div className="p-3 text-xs text-text-muted">{t("graph.detail.loading")}</div>}>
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
        </div>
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
