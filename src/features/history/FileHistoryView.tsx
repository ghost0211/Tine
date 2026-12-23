import { useInfiniteQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  History as HistoryIcon,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { normalizeAppError } from "@/lib/ipc";
import { ipc } from "@/lib/ipc";
import { getWorkspaceOrDefault } from "@/lib/workspaceModel";
import { useUiStore } from "@/stores/uiStore";
import { BlameViewer } from "./BlameViewer";
import { FileHistoryList } from "./FileHistoryList";
import { FileHistoryToolbar } from "./FileHistoryToolbar";
import { HistoryChangesPane } from "./HistoryChangesPane";
import { HistoryFilePane } from "./HistoryFilePane";
import { useHistoryStore } from "./historyStore";
import {
  closeHistoryWorkspace,
  startHistoryAtCommit,
  suspendHistoryForCommit,
  switchHistoryToHead,
} from "./openHistory";
import {
  fileHistoryQueryKey,
  historyEntryPathLabel,
  mergeHistoryPages,
  type BlameRow,
  type HistoryTab,
  type HistoryWorkspace,
} from "./historyModel";

const PAGE_SIZE = 50;

interface FileHistoryViewProps {
  repoId: string;
  workspace: HistoryWorkspace;
}

export function FileHistoryView({ repoId, workspace }: FileHistoryViewProps) {
  const repoWorkspace = useUiStore(
    (s) => s.workspaces[repoId] ?? getWorkspaceOrDefault(s.workspaces, repoId),
  );
  const updateRepoWorkspace = useUiStore((s) => s.updateWorkspace);
  const leftWidth = repoWorkspace.historyPanelWidth;
  const collapsed = repoWorkspace.historyPanelCollapsed;
  const setLeftWidth = (width: number) =>
    updateRepoWorkspace(repoId, { historyPanelWidth: width });
  const setCollapsed = (updater: (value: boolean) => boolean) =>
    updateRepoWorkspace(repoId, {
      historyPanelCollapsed: updater(repoWorkspace.historyPanelCollapsed),
    });
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const latestHistoryScrollRef = useRef(workspace.historyScrollTop);
  const restoredScrollRef = useRef<string | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const headOid = useUiStore((s) => {
    const repo = s.openRepos.find((candidate) => candidate.repoId === repoId);
    return repo?.info.headOid ?? null;
  });

  const patch = useCallback(
    (updater: Partial<HistoryWorkspace>) => {
      useHistoryStore.getState().patch(repoId, workspace.id, updater);
    },
    [repoId, workspace.id],
  );

  const query = useInfiniteQuery({
    queryKey: fileHistoryQueryKey(
      repoId,
      workspace.id,
      workspace.start,
      workspace.historyPath,
    ),
    initialPageParam: null as { sessionId: string; cursor: string } | null,
    // A consumed cursor cannot be replayed. Keep a pending next page in the
    // query cache across Show Commit. Closing the workspace stops its session.
    queryFn: (context) =>
      context.pageParam
        ? ipc.getFileHistoryNextPage(
            repoId,
            context.pageParam.sessionId,
            context.pageParam.cursor,
            PAGE_SIZE,
          )
        : ipc.startFileHistory(
            repoId,
            {
              startOid: workspace.start.oid,
              path: workspace.historyPath,
            },
            PAGE_SIZE,
            context.signal,
          ),
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor
        ? { sessionId: lastPage.sessionId, cursor: lastPage.nextCursor }
        : undefined,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    gcTime: 5 * 60_000,
    enabled: ipc.isDesktop(),
  });

  const entries = useMemo(
    () => mergeHistoryPages(query.data?.pages ?? []),
    [query.data],
  );
  const sessionId = query.data?.pages[0]?.sessionId ?? null;
  const hasNextPage = Boolean(query.hasNextPage) && !query.isFetchNextPageError;
  const isFetchingNextPage = query.isFetchingNextPage;

  useEffect(() => {
    sessionIdRef.current = sessionId;
    if (sessionId && workspace.sessionId !== sessionId) {
      useHistoryStore
        .getState()
        .setSessionId(repoId, workspace.id, sessionId);
    }
  }, [repoId, workspace.id, workspace.sessionId, sessionId]);

  useEffect(() => {
    const workspaceId = workspace.id;
    const repo = repoId;
    return () => {
      useHistoryStore
        .getState()
        .setHistoryScrollTop(repo, workspaceId, latestHistoryScrollRef.current);
      const store = useHistoryStore.getState();
      const stillActive =
        store.workspace?.id === workspaceId ||
        store.suspended?.id === workspaceId;
      const sid = sessionIdRef.current;
      if (!stillActive && sid && ipc.isDesktop()) {
        void ipc.closeFileHistory(repo, sid).catch(() => {});
      }
    };
  }, [repoId, workspace.id]);

  useEffect(() => {
    const current = useHistoryStore.getState().workspace;
    if (!current || current.id !== workspace.id || entries.length === 0) {
      return;
    }
    const exists =
      Boolean(current.selectedEntryOid && current.selectedEntryPath) &&
      entries.some(
        (entry) =>
          entry.oid === current.selectedEntryOid &&
          entry.path === current.selectedEntryPath,
      );
    if (!exists) {
      useHistoryStore
        .getState()
        .autoSelectEntry(repoId, workspace.id, entries[0]);
    }
  }, [
    entries,
    repoId,
    workspace.id,
    workspace.selectedEntryOid,
    workspace.selectedEntryPath,
  ]);

  useEffect(() => {
    if (entries.length === 0) return;
    if (restoredScrollRef.current === workspace.id) return;
    restoredScrollRef.current = workspace.id;
    const top = workspace.historyScrollTop;
    if (top > 0) {
      window.requestAnimationFrame(() => {
        if (listScrollRef.current) listScrollRef.current.scrollTop = top;
      });
    }
  }, [entries.length, workspace.id, workspace.historyScrollTop]);

  const selectedEntry = useMemo(() => {
    if (!workspace.selectedEntryOid || !workspace.selectedEntryPath) return null;
    return (
      entries.find(
        (entry) =>
          entry.oid === workspace.selectedEntryOid &&
          entry.path === workspace.selectedEntryPath,
      ) ?? null
    );
  }, [entries, workspace.selectedEntryOid, workspace.selectedEntryPath]);

  const copyText = useCallback((text: string) => {
    void ipc
      .copyText(text)
      .catch((err) => useUiStore.getState().setLastError(normalizeAppError(err)));
  }, []);

  const handleSelectEntry = useCallback(
    (entry: (typeof entries)[number]) => {
      useHistoryStore.getState().selectEntry(repoId, workspace.id, entry);
    },
    [repoId, workspace.id],
  );

  const handleSetEntryTab = useCallback(
    (entry: (typeof entries)[number], tab: HistoryTab) => {
      const store = useHistoryStore.getState();
      store.selectEntry(repoId, workspace.id, entry);
      store.setActiveTab(repoId, workspace.id, tab);
    },
    [repoId, workspace.id],
  );

  const handleShowCommit = useCallback(
    (oid: string) => {
      if (listScrollRef.current) {
        useHistoryStore
          .getState()
          .setHistoryScrollTop(repoId, workspace.id, listScrollRef.current.scrollTop);
      }
      suspendHistoryForCommit(repoId, oid);
    },
    [repoId, workspace.id],
  );

  const handleFocusHistoryCommit = useCallback(
    (row: BlameRow) => {
      const originOid = row.commit?.oid;
      const originPath = row.origin?.path;
      if (!originOid || !originPath) return;
      const found =
        entries.find(
          (entry) => entry.oid === originOid && entry.path === originPath,
        ) ?? entries.find((entry) => entry.oid === originOid);
      if (found) {
        const store = useHistoryStore.getState();
        store.selectEntry(repoId, workspace.id, found);
        store.setActiveTab(repoId, workspace.id, "changes");
        return;
      }
      startHistoryAtCommit(repoId, originOid, originPath, workspace.source);
    },
    [entries, repoId, workspace.id, workspace.source],
  );

  const handleShowChanges = useCallback(
    (row: BlameRow) => {
      const commit = row.commit;
      const origin = row.origin;
      if (!commit || !origin) return;
      patch({
        activeTab: "changes",
        changesForceLarge: false,
        changesOverride: {
          oid: commit.oid,
          path: origin.path,
          oldPath:
            origin.previous && origin.previous.path !== origin.path
              ? origin.previous.path
              : null,
          parentIndex: null,
        },
      });
    },
    [patch],
  );

  const handleResetBlameToSelected = useCallback(() => {
    const current = useHistoryStore.getState().workspace;
    if (!current || current.id !== workspace.id) return;
    if (!current.selectedEntryOid || !current.selectedEntryPath) return;
    patch({
      blameTarget: {
        mode: "commit",
        oid: current.selectedEntryOid,
        path: current.selectedEntryPath,
      },
      blameTrail: [],
      blameSelectedLine: null,
      blameNotice: null,
      blameLineScrollRequest: null,
      blameForceLarge: false,
      blameScrollTop: 0,
    });
  }, [patch, workspace.id]);

  const loadMore = useCallback(() => {
    if (!isFetchingNextPage && hasNextPage) {
      void query.fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, query]);

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = leftWidth;
    const onMove = (moveEvent: PointerEvent) => {
      const next = Math.min(
        440,
        Math.max(200, startWidth + moveEvent.clientX - startX),
      );
      setLeftWidth(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--tine-bg)]">
      {/* Workspace header */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800 bg-[var(--tine-panel)] px-3 py-1.5 text-xs">
        <button
          type="button"
          onClick={closeHistoryWorkspace}
          title={`Back to ${workspace.source.view === "graph" ? "Commit History" : "Local Changes"}`}
          className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 hover:border-slate-600 hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back
        </button>
        <button
          type="button"
          onClick={() => setCollapsed((value) => !value)}
          title={collapsed ? "Show File History panel" : "Collapse File History panel"}
          aria-label={collapsed ? "Show File History panel" : "Collapse File History panel"}
          className="shrink-0 rounded border border-slate-800 bg-slate-900 p-1 text-slate-400 hover:border-slate-600 hover:text-white"
        >
          {collapsed ? (
            <PanelLeftOpen className="h-3.5 w-3.5" />
          ) : (
            <PanelLeftClose className="h-3.5 w-3.5" />
          )}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <HistoryIcon className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span
              className="truncate font-mono text-[12px] font-medium text-slate-100"
              title={workspace.displayPath}
            >
              {workspace.displayPath}
            </span>
            {workspace.renameNotice && (
              <span
                className="hidden min-w-0 truncate rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-200 md:inline"
                title={workspace.renameNotice}
              >
                {workspace.renameNotice}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-slate-500">
            <span>
              {workspace.fromHead && headOid === workspace.start.oid ? "History from HEAD" : "History at commit"}{" "}
              <span className="font-mono text-slate-400">
                {workspace.start.oid.slice(0, 7)}
              </span>
            </span>
            {workspace.historyPath !== workspace.displayPath && (
              <span
                className="truncate font-mono"
                title={`Tracking path at start revision: ${workspace.historyPath}`}
              >
                tracking {workspace.historyPath}
              </span>
            )}
            {workspace.worktreeDirty && (
              <span className="text-amber-300">
                Working tree has uncommitted changes (not part of committed history)
              </span>
            )}
          </div>
        </div>
        {headOid && headOid !== workspace.start.oid && (
          <button
            type="button"
            onClick={() => switchHistoryToHead(repoId)}
            title="Start file history from current HEAD (same path)"
            className="shrink-0 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-emerald-500/50 hover:text-white"
          >
            History from HEAD
          </button>
        )}
      </div>

      {/* Main split */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {!collapsed && (
          <>
            <div
              style={{ width: leftWidth }}
              className="flex min-h-0 shrink-0 flex-col border-r border-slate-800"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-slate-800/70 bg-slate-900/40 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-slate-400 uppercase">
                <span>File History</span>
                <span className="font-mono text-[10px] font-normal normal-case text-slate-500">
                  {entries.length.toLocaleString()}
                  {hasNextPage ? "+" : ""}
                </span>
              </div>
              <div className="min-h-0 flex-1">
                <FileHistoryList
                  entries={entries}
                  selectedOid={workspace.selectedEntryOid}
                  selectedPath={workspace.selectedEntryPath}
                  isLoading={query.isLoading}
                  error={query.error}
                  hasNextPage={hasNextPage}
                  isFetchingNextPage={isFetchingNextPage}
                  onLoadMore={loadMore}
                  onSelect={handleSelectEntry}
                  onSetTab={handleSetEntryTab}
                  onShowCommit={handleShowCommit}
                  onCopySha={copyText}
                  scrollRef={listScrollRef}
                  onScrollTop={(top) => {
                    latestHistoryScrollRef.current = top;
                  }}
                  emptyMessage={
                    workspace.fromHead
                      ? `No history found for ${workspace.historyPath} at HEAD. The file may have been renamed or deleted, or has not been committed yet.`
                      : `No history found for ${workspace.historyPath} at commit ${workspace.start.oid.slice(0, 7)}.`
                  }
                />
              </div>
            </div>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize File History panel"
              onPointerDown={startResize}
              title="Drag to resize File History panel"
              className="w-1 shrink-0 cursor-col-resize bg-slate-800/50 transition-colors hover:bg-emerald-500/40"
            />
          </>
        )}

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <FileHistoryToolbar
            selectedEntry={selectedEntry}
            activeTab={workspace.activeTab}
            onTab={(tab) =>
              useHistoryStore.getState().setActiveTab(repoId, workspace.id, tab)
            }
            onCopySha={() => {
              if (selectedEntry) copyText(selectedEntry.oid);
            }}
            onShowCommit={() => {
              if (selectedEntry) handleShowCommit(selectedEntry.oid);
            }}
          />
          {workspace.activeTab === "changes" ? (
            <div className="min-h-0 flex-1 overflow-hidden">
              <HistoryChangesPane
                repoId={repoId}
                workspace={workspace}
                selectedEntry={selectedEntry}
              />
            </div>
          ) : workspace.activeTab === "file" ? (
            <div className="min-h-0 flex-1 overflow-hidden">
              <HistoryFilePane
                repoId={repoId}
                workspace={workspace}
                selectedEntry={selectedEntry}
              />
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-hidden">
              <BlameViewer
                repoId={repoId}
                workspace={workspace}
                worktreeHeadOid={headOid}
                onShowCommit={handleShowCommit}
                onShowFileHistory={handleFocusHistoryCommit}
                onShowChanges={handleShowChanges}
                onResetToSelected={handleResetBlameToSelected}
              />
            </div>
          )}
          {selectedEntry && workspace.activeTab !== "blame" && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-800/70 bg-slate-950/40 px-3 py-0.5 text-[10px] text-slate-600">
              <span className="truncate font-mono" title={historyEntryPathLabel(selectedEntry)}>
                {historyEntryPathLabel(selectedEntry)}
              </span>
              <span className="shrink-0 font-mono">{selectedEntry.oid}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
