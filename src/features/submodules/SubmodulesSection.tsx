import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FolderGit2,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Unplug,
} from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { useI18n } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { redactSensitiveText } from "@/lib/proxyModel";
import { refreshRepo } from "@/lib/repoRefresh";
import {
  canOpenSubmoduleInTab,
  isPathWithinSubmodule,
  submoduleDisplaySha,
  submodulesQueryKey,
} from "@/lib/submoduleModel";
import type {
  SubmoduleBatchResult,
  SubmoduleDetail,
  SubmoduleEntry,
  SubmoduleProgress,
  SubmoduleUpdateMode,
} from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";

const SubmoduleDetailDialog = lazy(() =>
  import("./SubmoduleDetailDialog").then((m) => ({
    default: m.SubmoduleDetailDialog,
  })),
);
const AddSubmoduleDialog = lazy(() =>
  import("./SubmoduleDialogs").then((m) => ({ default: m.AddSubmoduleDialog })),
);
const SyncSubmoduleDialog = lazy(() =>
  import("./SubmoduleDialogs").then((m) => ({ default: m.SyncSubmoduleDialog })),
);
const UpdateSubmoduleDialog = lazy(() =>
  import("./SubmoduleDialogs").then((m) => ({
    default: m.UpdateSubmoduleDialog,
  })),
);
const BatchUpdateDialog = lazy(() =>
  import("./SubmoduleDialogs").then((m) => ({ default: m.BatchUpdateDialog })),
);
const DangerSubmoduleDialog = lazy(() =>
  import("./SubmoduleDialogs").then((m) => ({
    default: m.DangerSubmoduleDialog,
  })),
);
const BatchResultDialog = lazy(() =>
  import("./SubmoduleDialogs").then((m) => ({ default: m.BatchResultDialog })),
);

function StatusDot({ entry }: { entry: SubmoduleEntry }) {
  const { t } = useI18n();
  const f = entry.flags;
  if (f.conflicted) {
    return (
      <span
        className="h-2 w-2 shrink-0 rounded-full bg-danger-solid"
        title={t("submodules.status.conflicted")}
      />
    );
  }
  if (f.unavailable || f.invalidConfiguration || f.missing) {
    return (
      <AlertTriangle
        size={12}
        className="shrink-0 text-danger-icon"
        aria-label={t("submodules.issueDetectedAria")}
      />
    );
  }
  if (f.uninitialized) {
    return (
      <span
        className="h-2 w-2 shrink-0 rounded-full border border-text-muted"
        title={t("submodules.status.uninitialized")}
      />
    );
  }
  if (f.commitChanged || f.modified || f.untracked) {
    return (
      <span
        className="h-2 w-2 shrink-0 rounded-full bg-warning-solid"
        title={[
          f.commitChanged ? t("submodules.status.commitChanged") : null,
          f.modified ? t("submodules.status.modified") : null,
          f.untracked ? t("submodules.status.untracked") : null,
        ]
          .filter(Boolean)
          .join(", ")}
      />
    );
  }
  return (
    <span
      className="h-2 w-2 shrink-0 rounded-full bg-success-solid"
      title={t("submodules.status.clean")}
    />
  );
}

function NestedSubmoduleRows({
  repoId,
  parentChain,
  depth,
  onSelectDetail,
  onOpenInTab,
  onContextMenu,
}: {
  repoId: string;
  parentChain: string[];
  depth: number;
  onSelectDetail: (entry: SubmoduleEntry) => void;
  onOpenInTab: (entry: SubmoduleEntry) => void;
  onContextMenu: (entry: SubmoduleEntry, x: number, y: number) => void;
}) {
  const { t } = useI18n();
  const { data: children = [], isLoading, error } = useQuery({
    queryKey: submodulesQueryKey(repoId, parentChain),
    queryFn: () => ipc.listSubmodules(repoId, parentChain),
    enabled: ipc.isDesktop(),
    staleTime: 10_000,
  });
  if (isLoading) {
    return (
      <li
        className="flex items-center gap-1.5 py-1 text-micro text-text-faint"
        style={{ paddingLeft: `${18 + depth * 12}px` }}
      >
        <Loader2 className="h-3 w-3 animate-spin" />
        {t("submodules.loadingNested")}
      </li>
    );
  }
  if (error) {
    return (
      <li
        className="py-1 text-micro text-danger-text"
        style={{ paddingLeft: `${18 + depth * 12}px` }}
      >
        {t("submodules.nestedLoadFailed")}
      </li>
    );
  }
  if (children.length === 0) {
    return (
      <li
        className="py-1 text-micro text-text-faint italic"
        style={{ paddingLeft: `${18 + depth * 12}px` }}
      >
        {t("submodules.noNested")}
      </li>
    );
  }
  return (
    <>
      {children.map((child) => (
        <SubmoduleTreeItem
          key={`${child.parentChain.join("/")}/${child.path}`}
          repoId={repoId}
          entry={child}
          depth={depth}
          onSelectDetail={onSelectDetail}
          onOpenInTab={onOpenInTab}
          onContextMenu={onContextMenu}
        />
      ))}
    </>
  );
}

function SubmoduleTreeItem({
  repoId,
  entry,
  depth,
  onSelectDetail,
  onOpenInTab,
  onContextMenu,
}: {
  repoId: string;
  entry: SubmoduleEntry;
  depth: number;
  onSelectDetail: (entry: SubmoduleEntry) => void;
  onOpenInTab: (entry: SubmoduleEntry) => void;
  onContextMenu: (entry: SubmoduleEntry, x: number, y: number) => void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const sha = submoduleDisplaySha(entry);
  const canExpand = entry.hasNestedSubmodules && entry.isCheckedOut && depth < 6;
  const nextChain = [...entry.parentChain, entry.path];
  const label = entry.name !== entry.path ? entry.name : entry.path;

  return (
    <>
      <li
        className="group flex items-center gap-1 rounded px-1.5 py-1 text-xs text-text-secondary hover:bg-hover focus-within:bg-hover"
        style={{ paddingLeft: `${6 + depth * 12}px` }}
        title={[
          `${entry.name} (${entry.path})`,
          entry.flags.uninitialized ? t("submodules.status.uninitialized") : null,
          entry.flags.commitChanged ? t("submodules.status.commitChanged") : null,
          entry.flags.modified ? t("submodules.status.modified") : null,
          entry.flags.untracked ? t("submodules.status.untracked") : null,
          entry.flags.conflicted ? t("submodules.status.conflicted") : null,
          entry.flags.missing ? t("submodules.status.missing") : null,
          entry.unavailableReason ?? null,
        ]
          .filter(Boolean)
          .join(" · ")}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onContextMenu(entry, e.clientX, e.clientY);
        }}
      >
        {canExpand ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-label={
              expanded ? t("submodules.collapseNested") : t("submodules.expandNested")
            }
            aria-expanded={expanded}
            className="shrink-0 rounded p-0.5 text-text-faint hover:text-text-strong"
          >
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        ) : (
          <span className="w-4 shrink-0" />
        )}
        <StatusDot entry={entry} />
        <button
          type="button"
          onClick={() => onSelectDetail(entry)}
          className="min-w-0 flex-1 truncate text-left hover:text-text-strong"
        >
          <span>{label}</span>
          {entry.name !== entry.path && (
            <span className="ml-1 text-micro text-text-faint">{entry.path}</span>
          )}
        </button>
        {sha && (
          <span className="shrink-0 font-mono text-micro text-text-faint group-hover:hidden group-focus-within:hidden">
            {sha}
          </span>
        )}
        <div className="flex w-0 shrink-0 overflow-hidden group-focus-within:w-auto group-hover:w-auto">
          {canOpenSubmoduleInTab(entry) && (
            <button
              type="button"
              title={t("common.openInNewTab")}
              aria-label={t("submodules.openInNewTabAria", { path: entry.path })}
              onClick={() => onOpenInTab(entry)}
              className="rounded p-0.5 text-text-muted hover:bg-active hover:text-text-strong"
            >
              <ExternalLink size={12} />
            </button>
          )}
          <button
            type="button"
            title={t("submodules.inspect")}
            aria-label={t("submodules.inspectAria", { path: entry.path })}
            onClick={() => onSelectDetail(entry)}
            className="rounded p-0.5 text-text-muted hover:bg-active hover:text-text-strong"
          >
            <Info size={12} />
          </button>
        </div>
      </li>
      {expanded && canExpand && (
        <NestedSubmoduleRows
          repoId={repoId}
          parentChain={nextChain}
          depth={depth + 1}
          onSelectDetail={onSelectDetail}
          onOpenInTab={onOpenInTab}
          onContextMenu={onContextMenu}
        />
      )}
    </>
  );
}

export function SubmodulesSection({
  repoId,
  expanded,
  onToggle,
  onOpenRepoPath,
  onOpenNetworkSettings,
  onNotice,
}: {
  repoId: string;
  expanded: boolean;
  onToggle: (open: boolean) => void;
  onOpenRepoPath?: (path: string) => void;
  onOpenNetworkSettings?: () => void;
  onNotice?: (message: string, tone?: "success" | "warning") => void;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const isDesktop = ipc.isDesktop();

  const {
    data: submodules = [],
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: submodulesQueryKey(repoId),
    queryFn: () => ipc.listSubmodules(repoId),
    enabled: isDesktop,
    staleTime: 15_000,
  });

  const [detailTarget, setDetailTarget] = useState<{
    path: string;
    parentChain: string[];
  } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [syncTarget, setSyncTarget] = useState<{ path: string | null; parentChain: string[] }>();
  const [updateTarget, setUpdateTarget] = useState<{
    detail: SubmoduleDetail;
    mode: SubmoduleUpdateMode;
    init: boolean;
  } | null>(null);
  const [dangerTarget, setDangerTarget] = useState<{
    action: "deinit" | "remove";
    detail: SubmoduleDetail;
  } | null>(null);
  const [batchResult, setBatchResult] = useState<SubmoduleBatchResult | null>(null);
  const [menu, setMenu] = useState<{
    entry: SubmoduleEntry;
    x: number;
    y: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [activeTask, setActiveTask] = useState<{
    id: string;
    stopping: boolean;
    progress: SubmoduleProgress;
  } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const notify = (message: string, tone: "success" | "warning" = "success") => {
    onNotice?.(redactSensitiveText(message), tone);
  };

  const refreshParentAndAffected = async (affectedAbsPath?: string | null) => {
    await refreshRepo(client, repoId, true);
    void client.invalidateQueries({ queryKey: ["commandLog"] });
    if (affectedAbsPath) {
      for (const open of useUiStore.getState().openRepos) {
        if (
          open.repoId !== repoId &&
          isPathWithinSubmodule(open.info.rootPath, affectedAbsPath)
        ) {
          await refreshRepo(client, open.repoId, true);
        }
      }
    }
  };

  const handleOpenInTab = async (entry: SubmoduleEntry) => {
    setMenu(null);
    try {
      const verifiedPath = await ipc.verifySubmoduleOpenPath(
        repoId,
        entry.path,
        entry.parentChain,
      );
      if (onOpenRepoPath) {
        onOpenRepoPath(verifiedPath);
      }
    } catch (err) {
      useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
    }
  };

  const loadDetailAndThen = async (
    entry: SubmoduleEntry,
    fn: (detail: SubmoduleDetail) => void,
  ) => {
    setMenu(null);
    try {
      const detail = await ipc.getSubmoduleDetail(repoId, entry.path, entry.parentChain);
      fn(detail);
    } catch (err) {
      useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
    }
  };

  const runInit = async (detail: SubmoduleDetail) => {
    setBusy(true);
    useUiStore.getState().setRepoError(repoId, null);
    try {
      const res = await ipc.initSubmodule(
        repoId,
        detail.entry.path,
        detail.snapshot,
        detail.entry.parentChain,
      );
      notify(res.message, "success");
      await refreshParentAndAffected(detail.entry.absolutePath);
    } catch (err) {
      useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
    } finally {
      setBusy(false);
    }
  };

  const runUpdate = async (
    detail: SubmoduleDetail,
    mode: SubmoduleUpdateMode,
    init: boolean,
  ) => {
    const id = `sub-upd-${crypto.randomUUID()}`;
    setBusy(true);
    setUpdateTarget(null);
    useUiStore.getState().setRepoError(repoId, null);
    setActiveTask({
      id,
      stopping: false,
      progress: {
        repoId,
        path: detail.entry.path,
        stage: mode === "remote" ? "fetch" : "update",
        message: t("submodules.updating", { path: detail.entry.path }),
        percent: null,
        completed: 0,
        total: 1,
      },
    });
    try {
      const res = await ipc.updateSubmodule(
        repoId,
        detail.entry.path,
        mode,
        init,
        detail.snapshot,
        id,
        (evt) => {
          if (evt.repoId === repoId) {
            setActiveTask((prev) =>
              prev?.id === id ? { ...prev, progress: evt } : prev,
            );
          }
        },
        detail.entry.parentChain,
      );
      notify(res.message, res.warnings.length > 0 ? "warning" : "success");
      await refreshParentAndAffected(detail.entry.absolutePath);
    } catch (err) {
      const appErr = normalizeAppError(err);
      if (appErr.code === "cancelled") {
        notify(t("submodules.updateCancelled"), "warning");
      } else {
        useUiStore.getState().setRepoError(repoId, appErr);
      }
      await refreshParentAndAffected(detail.entry.absolutePath);
    } finally {
      setActiveTask(null);
      setBusy(false);
    }
  };

  const runBatchUpdate = async (
    mode: SubmoduleUpdateMode,
    init: boolean,
    recursive: boolean,
  ) => {
    const id = `sub-batch-${crypto.randomUUID()}`;
    setBusy(true);
    setBatchOpen(false);
    useUiStore.getState().setRepoError(repoId, null);
    setActiveTask({
      id,
      stopping: false,
      progress: {
        repoId,
        path: null,
        stage: "batch",
        message: t("submodules.batchRunning"),
        percent: null,
        completed: 0,
        total: submodules.length,
      },
    });
    try {
      const res = await ipc.batchUpdateSubmodules(
        repoId,
        mode,
        init,
        recursive,
        id,
        (evt) => {
          if (evt.repoId === repoId) {
            setActiveTask((prev) =>
              prev?.id === id ? { ...prev, progress: evt } : prev,
            );
          }
        },
      );
      setBatchResult(res);
      await refreshParentAndAffected();
      for (const open of useUiStore.getState().openRepos) {
        if (open.repoId !== repoId) {
          void refreshRepo(client, open.repoId, true);
        }
      }
    } catch (err) {
      useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
    } finally {
      setActiveTask(null);
      setBusy(false);
    }
  };

  const runSync = async (recursive: boolean, snapshots: string[]) => {
    if (!syncTarget) return;
    setBusy(true);
    useUiStore.getState().setRepoError(repoId, null);
    try {
      const res = await ipc.syncSubmodules(repoId, syncTarget.path, recursive, syncTarget.parentChain, snapshots);
      setSyncTarget(undefined);
      setBatchResult(res);
      await refreshParentAndAffected();
    } catch (err) {
      useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
    } finally {
      setBusy(false);
    }
  };

  const runDanger = async (action: "deinit" | "remove", detail: SubmoduleDetail) => {
    setBusy(true);
    useUiStore.getState().setRepoError(repoId, null);
    try {
      const res =
        action === "remove"
          ? await ipc.removeSubmodule(
              repoId,
              detail.entry.path,
              detail.snapshot,
              detail.entry.parentChain,
            )
          : await ipc.deinitSubmodule(
              repoId,
              detail.entry.path,
              detail.snapshot,
              detail.entry.parentChain,
            );
      setDangerTarget(null);
      if (detailTarget?.path === detail.entry.path && action === "remove") {
        setDetailTarget(null);
      }
      notify(res.message, "success");
      await refreshParentAndAffected(detail.entry.absolutePath);
    } catch (err) {
      useUiStore.getState().setRepoError(repoId, normalizeAppError(err));
    } finally {
      setBusy(false);
    }
  };

  const cancelActive = async () => {
    if (!activeTask || activeTask.stopping) return;
    setActiveTask((prev) => (prev ? { ...prev, stopping: true } : prev));
    try {
      await ipc.cancelSubmoduleTask(repoId, activeTask.id);
    } catch {
      setActiveTask((prev) => (prev ? { ...prev, stopping: false } : prev));
    }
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
          <span className="truncate">{t("submodules.title")}</span>
          <span className="ml-auto mr-1 text-micro font-normal text-text-faint">
            {submodules.length}
          </span>
        </button>
        <button
          type="button"
          title={t("submodules.refresh")}
          aria-label={t("submodules.refresh")}
          disabled={isFetching}
          onClick={() => void refetch()}
          className="rounded p-1 hover:bg-hover hover:text-text-strong disabled:opacity-40"
        >
          <RefreshCw size={12} className={isFetching ? "animate-spin text-accent-icon" : ""} />
        </button>
        {submodules.length > 0 && (
          <button
            type="button"
            title={t("submodules.batchUpdate")}
            aria-label={t("submodules.batchUpdate")}
            disabled={busy}
            onClick={() => {
              onToggle(true);
              setBatchOpen(true);
            }}
            className="rounded p-1 hover:bg-hover hover:text-accent-text disabled:opacity-40"
          >
            <Download size={12} />
          </button>
        )}
        <button
          type="button"
          title={t("submodules.add")}
          aria-label={t("submodules.add")}
          disabled={busy}
          onClick={() => {
            onToggle(true);
            setAddOpen(true);
          }}
          className="rounded p-1 hover:bg-hover hover:text-accent-text disabled:opacity-40"
        >
          <Plus size={14} />
        </button>
      </div>

      {activeTask && activeTask.progress.repoId === repoId && (
        <div className="mx-2 mb-1.5 rounded border border-border-strong bg-surface px-2 py-1.5 text-micro">
          <div className="flex items-center gap-1.5 text-text">
            <Loader2 size={11} className="shrink-0 animate-spin text-accent-icon" />
            <span className="min-w-0 flex-1 truncate">
              {activeTask.stopping
                ? t("common.cancelling")
                : redactSensitiveText(activeTask.progress.message)}
            </span>
            <button
              type="button"
              disabled={activeTask.stopping}
              onClick={() => void cancelActive()}
              className="shrink-0 rounded px-1 text-danger-text hover:bg-danger-soft"
            >
              {t("common.cancel")}
            </button>
          </div>
          {activeTask.progress.percent !== null && (
            <div className="mt-1 h-0.5 bg-surface-subtle">
              <div
                className="h-full bg-accent"
                style={{ width: `${activeTask.progress.percent}%` }}
              />
            </div>
          )}
        </div>
      )}

      {expanded && (
        <ul className="space-y-0.5 px-1.5">
          {isLoading ? (
            <li className="flex items-center gap-1.5 px-3 py-1 text-caption text-text-faint">
              <Loader2 size={12} className="animate-spin" />
              {t("common.loading")}
            </li>
          ) : error ? (
            <li className="px-3 py-1 text-caption text-danger-text">
              {t("submodules.loadFailed")}
            </li>
          ) : submodules.length === 0 ? (
            <li className="px-3 py-1 text-caption text-text-faint italic">{t("common.none")}</li>
          ) : (
            submodules.map((entry) => (
              <SubmoduleTreeItem
                key={entry.path}
                repoId={repoId}
                entry={entry}
                depth={0}
                onSelectDetail={(target) =>
                  setDetailTarget({
                    path: target.path,
                    parentChain: target.parentChain,
                  })
                }
                onOpenInTab={(target) => void handleOpenInTab(target)}
                onContextMenu={(target, x, y) =>
                  setMenu({ entry: target, x, y })
                }
              />
            ))
          )}
          {submodules.length > 0 && (
            <li className="px-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => setSyncTarget({ path: null, parentChain: [] })}
                className="flex w-full items-center gap-1 rounded px-1.5 py-0.5 text-micro text-text-faint hover:bg-hover hover:text-text disabled:opacity-40"
              >
                <FolderGit2 size={11} />
                {t("submodules.syncAllUrls")}
              </button>
            </li>
          )}
        </ul>
      )}

      {menu && (
        <div
          role="menu"
          style={{
            left: Math.min(menu.x, window.innerWidth - 210),
            top: Math.min(menu.y, window.innerHeight - 280),
          }}
          className="fixed z-50 w-48 rounded-lg border border-border-strong bg-popover py-1 text-xs text-text shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover"
            onClick={() => {
              setDetailTarget({
                path: menu.entry.path,
                parentChain: menu.entry.parentChain,
              });
              setMenu(null);
            }}
          >
            <Info size={13} className="text-text-muted" />
            {t("submodules.viewDetails")}
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canOpenSubmoduleInTab(menu.entry)}
            title={menu.entry.actions.openInTab.reason ?? undefined}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-40"
            onClick={() => void handleOpenInTab(menu.entry)}
          >
            <ExternalLink size={13} className="text-info-icon" />
            {t("common.openInNewTab")}
          </button>
          <div className="my-1 border-t border-border" />
          <button
            type="button"
            role="menuitem"
            disabled={busy || !menu.entry.actions.init.enabled}
            title={menu.entry.actions.init.reason ?? undefined}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-40"
            onClick={() =>
              void loadDetailAndThen(menu.entry, (detail) => void runInit(detail))
            }
          >
            {t("submodules.initConfigOnly")}
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={busy || !menu.entry.actions.initAndUpdate.enabled}
            title={menu.entry.actions.initAndUpdate.reason ?? undefined}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-40"
            onClick={() =>
              void loadDetailAndThen(menu.entry, (detail) =>
                setUpdateTarget({
                  detail,
                  mode: "checkoutRecorded",
                  init: !detail.entry.isInitialized,
                }),
              )
            }
          >
            <Download size={13} className="text-accent-icon" />
            {menu.entry.isInitialized
              ? t("submodules.updateToRecorded")
              : t("submodules.initAndUpdate")}
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={busy || !menu.entry.actions.updateToRemote.enabled}
            title={menu.entry.actions.updateToRemote.reason ?? undefined}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-40"
            onClick={() =>
              void loadDetailAndThen(menu.entry, (detail) =>
                setUpdateTarget({
                  detail,
                  mode: "remote",
                  init: !detail.entry.isInitialized,
                }),
              )
            }
          >
            {t("submodules.updateToRemote")}
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={busy || !menu.entry.actions.sync.enabled}
            title={menu.entry.actions.sync.reason ?? undefined}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-40"
            onClick={() => {
              setSyncTarget(menu.entry);
              setMenu(null);
            }}
          >
            {t("submodules.syncUrl")}
          </button>
          <div className="my-1 border-t border-border" />
          <button
            type="button"
            role="menuitem"
            disabled={busy || !menu.entry.actions.deinit.enabled}
            title={menu.entry.actions.deinit.reason ?? undefined}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-warning-text hover:bg-hover disabled:opacity-40"
            onClick={() =>
              void loadDetailAndThen(menu.entry, (detail) =>
                setDangerTarget({ action: "deinit", detail }),
              )
            }
          >
            <Unplug size={13} />
            {t("submodules.deinit")}
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={busy || !menu.entry.actions.remove.enabled}
            title={menu.entry.actions.remove.reason ?? undefined}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-danger-text hover:bg-hover disabled:opacity-40"
            onClick={() =>
              void loadDetailAndThen(menu.entry, (detail) =>
                setDangerTarget({ action: "remove", detail }),
              )
            }
          >
            <Trash2 size={13} />
            {t("submodules.remove")}
          </button>
        </div>
      )}

      <Suspense fallback={null}>
        {detailTarget && (
          <SubmoduleDetailDialog
            repoId={repoId}
            path={detailTarget.path}
            parentChain={detailTarget.parentChain}
            busy={busy}
            onClose={() => setDetailTarget(null)}
            onInit={(detail) => void runInit(detail)}
            onOpenUpdate={(detail, mode, init) =>
              setUpdateTarget({ detail, mode, init })
            }
            onOpenSync={(detail) => setSyncTarget(detail.entry)}
            onOpenDeinit={(detail) =>
              setDangerTarget({ action: "deinit", detail })
            }
            onOpenRemove={(detail) =>
              setDangerTarget({ action: "remove", detail })
            }
            onOpenInTab={(detail) => void handleOpenInTab(detail.entry)}
            onOpenNetworkSettings={onOpenNetworkSettings}
          />
        )}
        {addOpen && (
          <AddSubmoduleDialog
            repoId={repoId}
            existingEntries={submodules}
            onClose={() => setAddOpen(false)}
            onAdded={(outcome) => {
              setAddOpen(false);
              notify(outcome.message, "success");
              void refreshParentAndAffected();
            }}
          />
        )}
        {syncTarget !== undefined && (
          <SyncSubmoduleDialog
            repoId={repoId}
            targetPath={syncTarget.path}
            parentChain={syncTarget.parentChain}
            busy={busy}
            onClose={() => setSyncTarget(undefined)}
            onConfirm={(recursive, snapshots) => void runSync(recursive, snapshots)}
          />
        )}
        {batchOpen && (
          <BatchUpdateDialog
            entries={submodules}
            busy={busy}
            onClose={() => setBatchOpen(false)}
            onConfirm={(mode, init, recursive) =>
              void runBatchUpdate(mode, init, recursive)
            }
          />
        )}
        {updateTarget && (
          <UpdateSubmoduleDialog
            detail={updateTarget.detail}
            mode={updateTarget.mode}
            init={updateTarget.init}
            busy={busy}
            onClose={() => setUpdateTarget(null)}
            onConfirm={() =>
              void runUpdate(
                updateTarget.detail,
                updateTarget.mode,
                updateTarget.init,
              )
            }
          />
        )}
        {dangerTarget && (
          <DangerSubmoduleDialog
            action={dangerTarget.action}
            detail={dangerTarget.detail}
            busy={busy}
            onClose={() => setDangerTarget(null)}
            onConfirm={() =>
              void runDanger(dangerTarget.action, dangerTarget.detail)
            }
          />
        )}
        {batchResult && (
          <BatchResultDialog
            result={batchResult}
            onClose={() => setBatchResult(null)}
          />
        )}
      </Suspense>
    </section>
  );
}
