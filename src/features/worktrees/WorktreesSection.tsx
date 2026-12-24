import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRightLeft,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FolderGit2,
  FolderOpen,
  Info,
  Lock,
  Plus,
  RefreshCw,
  Trash2,
  Unlock,
} from "lucide-react";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { refreshRelatedWorktrees } from "@/lib/repoRefresh";
import type {
  OpenedRepo,
  WorktreeDetail,
  WorktreeEntry,
} from "@/lib/types";
import {
  buildWorktreeTooltip,
  countPrunableOrMissing,
  formatWorktreeOid,
  resolveWorktreeOpenTab,
  worktreeDetailQueryKey,
  worktreeFolderName,
  worktreePrimaryLabel,
} from "@/lib/worktreeModel";
import { useCommandShortcutLabel } from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";
import type { CreateWorktreeInitial } from "./WorktreeDialogs";

const WorktreeDetailDialog = lazy(() =>
  import("./WorktreeDetailDialog").then((m) => ({
    default: m.WorktreeDetailDialog,
  })),
);
const CreateWorktreeDialog = lazy(() =>
  import("./WorktreeDialogs").then((m) => ({
    default: m.CreateWorktreeDialog,
  })),
);
const LockWorktreeDialog = lazy(() =>
  import("./WorktreeDialogs").then((m) => ({
    default: m.LockWorktreeDialog,
  })),
);
const UnlockWorktreeDialog = lazy(() =>
  import("./WorktreeDialogs").then((m) => ({
    default: m.UnlockWorktreeDialog,
  })),
);
const MoveWorktreeDialog = lazy(() =>
  import("./WorktreeDialogs").then((m) => ({
    default: m.MoveWorktreeDialog,
  })),
);
const RemoveWorktreeDialog = lazy(() =>
  import("./WorktreeDialogs").then((m) => ({
    default: m.RemoveWorktreeDialog,
  })),
);
const PruneWorktreesDialog = lazy(() =>
  import("./WorktreeDialogs").then((m) => ({
    default: m.PruneWorktreesDialog,
  })),
);

function WorktreeStatusDot({ entry }: { entry: WorktreeEntry }) {
  if (entry.isCorrupt || entry.isMissing || entry.isPrunable || entry.isInaccessible) {
    return (
      <AlertTriangle
        size={12}
        className="shrink-0 text-danger-icon"
        aria-label="Worktree issue"
      />
    );
  }
  if (entry.hasConflicts) {
    return <span className="h-2 w-2 shrink-0 rounded-full bg-danger-solid" title="Conflicts" />;
  }
  if (entry.isDirty || entry.operationInProgress) {
    return <span className="h-2 w-2 shrink-0 rounded-full bg-warning-solid" title="Uncommitted changes" />;
  }
  if (entry.isBare) {
    return <span className="h-2 w-2 shrink-0 rounded-full border border-info-icon" title="Bare" />;
  }
  if (entry.isCurrent) {
    return <span className="h-2 w-2 shrink-0 rounded-full bg-success-solid" title="Current worktree" />;
  }
  return <span className="h-2 w-2 shrink-0 rounded-full bg-info-solid/80" title="Clean" />;
}

const MENU_MARGIN = 8;

function WorktreeContextMenu({
  entry,
  x,
  y,
  onClose,
  onDetails,
  onOpenInTab,
  onCreateFromHere,
  onLock,
  onUnlock,
  onMove,
  onRemove,
  onCopyPath,
  onReveal,
}: {
  entry: WorktreeEntry;
  x: number;
  y: number;
  onClose: () => void;
  onDetails: () => void;
  onOpenInTab: () => void;
  onCreateFromHere: () => void;
  onLock: () => void;
  onUnlock: () => void;
  onMove: () => void;
  onRemove: () => void;
  onCopyPath: () => void;
  onReveal: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos({
      left: Math.min(
        Math.max(MENU_MARGIN, x),
        Math.max(MENU_MARGIN, window.innerWidth - rect.width - MENU_MARGIN),
      ),
      top: Math.min(
        Math.max(MENU_MARGIN, y),
        Math.max(MENU_MARGIN, window.innerHeight - rect.height - MENU_MARGIN),
      ),
    });
  }, [x, y, entry.path]);

  useEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    el.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const close = () => onCloseRef.current();
    const onPointerDown = (event: PointerEvent) => {
      if (!el.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (event.key === "Tab") {
        close();
        return;
      }
      const items = Array.from(
        el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
      );
      if (items.length === 0) return;
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        items[(idx + 1 + items.length) % items.length]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        items[(idx - 1 + items.length) % items.length]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        items[0]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        items[items.length - 1]?.focus();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, []);

  const itemClass =
    "flex w-full items-center gap-2 px-3 py-1.5 text-left outline-none hover:bg-hover focus:bg-hover disabled:cursor-not-allowed disabled:opacity-40";
  const run = (fn: () => void) => {
    fn();
    onClose();
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Worktree ${worktreeFolderName(entry.path)} actions`}
      style={{ left: pos.left, top: pos.top }}
      className="fixed z-[70] w-60 overflow-hidden rounded-lg border border-border-strong bg-popover py-1 text-xs text-text shadow-2xl"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="border-b border-border px-3 py-1.5">
        <div className="truncate font-medium text-text-strong">
          {worktreePrimaryLabel(entry)}
        </div>
        <div className="truncate font-mono text-micro text-text-faint" title={entry.path}>
          {entry.path}
        </div>
      </div>
      <button type="button" role="menuitem" onClick={() => run(onDetails)} className={itemClass}>
        <Info className="h-3.5 w-3.5 shrink-0 text-info-icon" />
        View Details…
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={!entry.actions.openInTab.enabled}
        title={entry.actions.openInTab.reason ?? undefined}
        onClick={() => run(onOpenInTab)}
        className={itemClass}
      >
        <ExternalLink className="h-3.5 w-3.5 shrink-0 text-accent-icon" />
        {entry.isOpenInTine && !entry.isCurrent ? "Switch to Tab" : "Open in New Tab"}
      </button>
      {entry.headOid && !entry.isCorrupt && (
        <button
          type="button"
          role="menuitem"
          onClick={() => run(onCreateFromHere)}
          className={itemClass}
        >
          <Plus className="h-3.5 w-3.5 shrink-0 text-info-icon" />
          Create Worktree from HEAD…
        </button>
      )}
      <div className="my-1 border-t border-border" />
      {!entry.isLocked ? (
        <button
          type="button"
          role="menuitem"
          disabled={!entry.actions.lock.enabled}
          title={entry.actions.lock.reason ?? undefined}
          onClick={() => run(onLock)}
          className={itemClass}
        >
          <Lock className="h-3.5 w-3.5 shrink-0 text-warning-icon" />
          Lock…
        </button>
      ) : (
        <button
          type="button"
          role="menuitem"
          disabled={!entry.actions.unlock.enabled}
          title={entry.actions.unlock.reason ?? undefined}
          onClick={() => run(onUnlock)}
          className={itemClass}
        >
          <Unlock className="h-3.5 w-3.5 shrink-0 text-warning-icon" />
          Unlock…
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        disabled={!entry.actions.moveWorktree.enabled}
        title={entry.actions.moveWorktree.reason ?? undefined}
        onClick={() => run(onMove)}
        className={itemClass}
      >
        <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-text-muted" />
        Move…
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={!entry.actions.remove.enabled}
        title={entry.actions.remove.reason ?? undefined}
        onClick={() => run(onRemove)}
        className={itemClass}
      >
        <Trash2 className="h-3.5 w-3.5 shrink-0 text-danger-icon" />
        Remove…
      </button>
      <div className="my-1 border-t border-border" />
      <button type="button" role="menuitem" onClick={() => run(onCopyPath)} className={itemClass}>
        <Copy className="h-3.5 w-3.5 shrink-0 text-text-muted" />
        Copy Path
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={entry.isMissing}
        onClick={() => run(onReveal)}
        className={itemClass}
      >
        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-info-icon" />
        Reveal in File Manager
      </button>
    </div>
  );
}

export interface WorktreesSectionProps {
  repo: OpenedRepo;
  worktrees: WorktreeEntry[];
  isLoading: boolean;
  isFetching: boolean;
  error: unknown;
  expanded: boolean;
  onToggle: (open: boolean) => void;
  onRefresh: () => void;
  onOpenRepoPath?: (path: string) => void;
  onSwitchRepoTab?: (repoId: string) => void;
  onNotice?: (message: string, tone?: "success" | "warning") => void;
  externalCreateInitial?: CreateWorktreeInitial | null;
  onClearExternalCreate?: () => void;
}

export function WorktreesSection({
  repo,
  worktrees,
  isLoading,
  isFetching,
  error,
  expanded,
  onToggle,
  onRefresh,
  onOpenRepoPath,
  onSwitchRepoTab,
  onNotice,
  externalCreateInitial,
  onClearExternalCreate,
}: WorktreesSectionProps) {
  const { repoId, refs } = repo;
  const queryClient = useQueryClient();
  const openRepos = useUiStore((s) => s.openRepos);
  const [detailPath, setDetailPath] = useState<string | null>(null);
  const [createInitial, setCreateInitial] = useState<CreateWorktreeInitial | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showPrune, setShowPrune] = useState(false);
  const [actionDialog, setActionDialog] = useState<{
    kind: "lock" | "unlock" | "move" | "remove";
    detail: WorktreeDetail;
  } | null>(null);
  const [loadingAction, setLoadingAction] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    entry: WorktreeEntry;
    x: number;
    y: number;
  } | null>(null);
  const refreshShortcut = useCommandShortcutLabel("repository.refresh");

  useEffect(() => {
    if (externalCreateInitial) {
      setCreateInitial(externalCreateInitial);
      setShowCreate(true);
      onClearExternalCreate?.();
    }
  }, [externalCreateInitial, onClearExternalCreate]);

  const staleCount = countPrunableOrMissing(worktrees);

  const reportError = (err: unknown) => {
    useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
  };

  const openWorktree = async (entry: WorktreeEntry) => {
    const existingTab = resolveWorktreeOpenTab(entry, openRepos);
    if (existingTab) {
      onSwitchRepoTab?.(existingTab.repoId);
      return;
    }
    try {
      const verifiedPath = await ipc.verifyWorktreeOpenPath(repoId, entry.path);
      onOpenRepoPath?.(verifiedPath);
    } catch (err) {
      reportError(err);
    }
  };

  const loadDetailAndOpen = async (
    kind: "lock" | "unlock" | "move" | "remove",
    entry: WorktreeEntry,
  ) => {
    setLoadingAction(true);
    try {
      const detail = await ipc.getWorktreeDetail(repoId, entry.path);
      queryClient.setQueryData(worktreeDetailQueryKey(repoId, entry.path), detail);
      setActionDialog({ kind, detail });
    } catch (err) {
      reportError(err);
    } finally {
      setLoadingAction(false);
    }
  };

  const afterMutation = async (
    message: string,
    tone: "success" | "warning" = "success",
  ) => {
    onNotice?.(message, tone);
    await refreshRelatedWorktrees(queryClient, repoId, true);
    void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
  };

  return (
    <section className="mb-2">
      <div className="flex items-center px-2 text-text-muted">
        <button
          type="button"
          onClick={() => onToggle(!expanded)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-caption font-semibold tracking-wider uppercase hover:text-text-strong"
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span className="truncate">Worktrees</span>
          <span className="ml-auto mr-1 text-micro font-normal text-text-faint">
            {worktrees.length}
          </span>
        </button>
        <button
          type="button"
          title={
            staleCount > 0
              ? `Prune stale worktrees (${staleCount} issue(s))`
              : "Prune stale worktree records"
          }
          aria-label="Prune stale worktrees"
          onClick={() => {
            onToggle(true);
            setShowPrune(true);
          }}
          className={`relative rounded p-1 hover:bg-hover ${
            staleCount > 0 ? "text-danger-text" : "hover:text-warning-text"
          }`}
        >
          <Trash2 size={12} />
          {staleCount > 0 && (
            <span className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-danger-solid" />
          )}
        </button>
        <button
          type="button"
          title="Refresh worktrees"
          aria-label="Refresh worktrees"
          onClick={onRefresh}
          className="rounded p-1 hover:bg-hover hover:text-text-strong"
        >
          <RefreshCw size={12} className={isFetching ? "animate-spin text-accent-icon" : ""} />
        </button>
        <button
          type="button"
          title="Create worktree"
          aria-label="Create worktree"
          onClick={() => {
            onToggle(true);
            setCreateInitial(null);
            setShowCreate(true);
          }}
          className="rounded p-1 hover:bg-hover hover:text-accent-text"
        >
          <Plus size={14} />
        </button>
      </div>

      {expanded && (
        <ul className="space-y-0.5 px-1.5">
          {isLoading && worktrees.length === 0 ? (
            <li className="px-3 py-1 text-caption text-text-faint">Loading worktrees…</li>
          ) : error ? (
            <li className="px-3 py-1 text-caption text-danger-text">
              {refreshShortcut
                ? `Unable to load worktrees. Press ${refreshShortcut} to retry.`
                : "Unable to load worktrees. Refresh the repository to retry."}
            </li>
          ) : worktrees.length === 0 ? (
            <li className="px-3 py-1 text-caption text-text-faint italic">None</li>
          ) : (
            worktrees.map((entry) => {
              const label = worktreePrimaryLabel(entry);
              const folder = worktreeFolderName(entry.path);
              const sha = formatWorktreeOid(entry.headOid);
              return (
                <li
                  key={entry.path}
                  title={buildWorktreeTooltip(entry)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setContextMenu({ entry, x: e.clientX, y: e.clientY });
                  }}
                  onDoubleClick={() => {
                    if (entry.actions.openInTab.enabled) void openWorktree(entry);
                  }}
                  className={`group flex items-center gap-1.5 rounded px-2 py-1 text-xs focus-within:bg-hover hover:bg-hover ${
                    entry.isCurrent
                      ? "bg-selected text-accent-text"
                      : "text-text-secondary"
                  }`}
                >
                  <WorktreeStatusDot entry={entry} />
                  <button
                    type="button"
                    onClick={() => setDetailPath(entry.path)}
                    className="min-w-0 flex-1 text-left hover:text-text-strong"
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      <span className="truncate font-medium">{label}</span>
                      {entry.isLocked && (
                        <Lock size={10} className="shrink-0 text-warning-icon" aria-label="Locked" />
                      )}
                      {entry.isMain && (
                        <span className="shrink-0 rounded bg-info-soft px-1 text-[8px] font-semibold text-info-text uppercase">
                          Main
                        </span>
                      )}
                      {!entry.isCurrent && entry.isOpenInTine && (
                        <span className="shrink-0 rounded bg-accent-soft px-1 text-[8px] font-semibold text-accent-text uppercase">
                          Open
                        </span>
                      )}
                    </div>
                    <div className="flex min-w-0 items-center gap-1.5 text-micro text-text-faint">
                      <FolderGit2 size={10} className="shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{folder}</span>
                      {entry.headOid && (
                        <span className="shrink-0 font-mono group-hover:hidden group-focus-within:hidden">
                          {sha}
                        </span>
                      )}
                    </div>
                  </button>
                  <div className="flex w-0 shrink-0 overflow-hidden group-focus-within:w-auto group-hover:w-auto">
                    {entry.actions.openInTab.enabled && (
                      <button
                        type="button"
                        title={entry.isOpenInTine ? "Switch to tab" : "Open in new tab"}
                        aria-label={`Open worktree ${folder}`}
                        onClick={() => void openWorktree(entry)}
                        className="rounded p-1 text-text-muted hover:bg-active hover:text-accent-text"
                      >
                        <ExternalLink size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      title="Worktree details"
                      aria-label={`Inspect worktree ${folder}`}
                      onClick={() => setDetailPath(entry.path)}
                      className="rounded p-1 text-text-muted hover:bg-active hover:text-text-strong"
                    >
                      <Info size={12} />
                    </button>
                  </div>
                </li>
              );
            })
          )}
        </ul>
      )}

      {contextMenu && (
        <WorktreeContextMenu
          entry={contextMenu.entry}
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          onDetails={() => setDetailPath(contextMenu.entry.path)}
          onOpenInTab={() => void openWorktree(contextMenu.entry)}
          onCreateFromHere={() => {
            setCreateInitial({
              mode: "newBranch",
              startPoint: contextMenu.entry.headOid ?? "HEAD",
            });
            setShowCreate(true);
          }}
          onLock={() => void loadDetailAndOpen("lock", contextMenu.entry)}
          onUnlock={() => void loadDetailAndOpen("unlock", contextMenu.entry)}
          onMove={() => void loadDetailAndOpen("move", contextMenu.entry)}
          onRemove={() => void loadDetailAndOpen("remove", contextMenu.entry)}
          onCopyPath={() => {
            void ipc.copyText(contextMenu.entry.path).catch(reportError);
          }}
          onReveal={() => {
            void ipc
              .revealRepoPath({ path: contextMenu.entry.path })
              .catch(reportError);
          }}
        />
      )}

      {detailPath && (
        <Suspense fallback={null}>
          <WorktreeDetailDialog
            repoId={repoId}
            path={detailPath}
            busy={loadingAction || Boolean(actionDialog)}
            onClose={() => setDetailPath(null)}
            onOpenInTab={(detail) => {
              void openWorktree(detail.entry);
            }}
            onLock={(detail) => setActionDialog({ kind: "lock", detail })}
            onUnlock={(detail) => setActionDialog({ kind: "unlock", detail })}
            onMove={(detail) => setActionDialog({ kind: "move", detail })}
            onRemove={(detail) => setActionDialog({ kind: "remove", detail })}
            onOpenPrune={() => setShowPrune(true)}
            onCreateFromHere={(detail) => {
              setCreateInitial({
                mode: "newBranch",
                startPoint: detail.entry.headOid ?? "HEAD",
              });
              setShowCreate(true);
            }}
          />
        </Suspense>
      )}

      {showCreate && (
        <Suspense fallback={null}>
          <CreateWorktreeDialog
            repoId={repoId}
            refs={refs}
            worktrees={worktrees}
            initial={createInitial ?? undefined}
            onClose={() => {
              setShowCreate(false);
              setCreateInitial(null);
            }}
            onCreated={(result, openAfterCreate) => {
              setShowCreate(false);
              setCreateInitial(null);
              void afterMutation(
                result.message,
                result.warnings.length > 0 ? "warning" : "success",
              );
              if (openAfterCreate) {
                onOpenRepoPath?.(result.path);
              }
            }}
          />
        </Suspense>
      )}

      {showPrune && (
        <Suspense fallback={null}>
          <PruneWorktreesDialog
            repoId={repoId}
            onClose={() => setShowPrune(false)}
            onCompleted={(result) => {
              setShowPrune(false);
              setDetailPath(null);
              void afterMutation(result.message);
            }}
          />
        </Suspense>
      )}

      {actionDialog?.kind === "lock" && (
        <Suspense fallback={null}>
          <LockWorktreeDialog
            repoId={repoId}
            detail={actionDialog.detail}
            onClose={() => setActionDialog(null)}
            onCompleted={(res) => {
              setActionDialog(null);
              void afterMutation(res.message);
            }}
          />
        </Suspense>
      )}

      {actionDialog?.kind === "unlock" && (
        <Suspense fallback={null}>
          <UnlockWorktreeDialog
            repoId={repoId}
            detail={actionDialog.detail}
            onClose={() => setActionDialog(null)}
            onCompleted={(res) => {
              setActionDialog(null);
              void afterMutation(res.message);
            }}
          />
        </Suspense>
      )}

      {actionDialog?.kind === "move" && (
        <Suspense fallback={null}>
          <MoveWorktreeDialog
            repoId={repoId}
            detail={actionDialog.detail}
            onClose={() => setActionDialog(null)}
            onCompleted={(res) => {
              setActionDialog(null);
              setDetailPath(null);
              void afterMutation(
                [res.message, ...res.warnings].join(" "),
                res.warnings.length > 0 || res.configMigrationFailed
                  ? "warning"
                  : "success",
              );
            }}
          />
        </Suspense>
      )}

      {actionDialog?.kind === "remove" && (
        <Suspense fallback={null}>
          <RemoveWorktreeDialog
            repoId={repoId}
            detail={actionDialog.detail}
            onClose={() => setActionDialog(null)}
            onCompleted={(res) => {
              setActionDialog(null);
              setDetailPath(null);
              void afterMutation(
                [res.message, ...res.warnings].join(" "),
                res.warnings.length > 0 ? "warning" : "success",
              );
            }}
          />
        </Suspense>
      )}
    </section>
  );
}
