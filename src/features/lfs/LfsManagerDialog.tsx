import { useVirtualRowLayout } from "@/lib/useVirtualRowLayout";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  History,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n, type TranslateFn } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { lfsFileRowHeight } from "@/lib/layoutMetrics";
import {
  filterLfsFiles,
  formatLfsBytes,
  formatLfsSpeed,
  formatShortLfsOid,
  lfsDetailQueryKey,
  lfsEnvQueryKey,
  lfsFilesQueryKey,
  lfsRulesQueryKey,
  lfsStatusMeta,
  redactLfsDiagnostic,
  type LfsFileFilter,
} from "@/lib/lfsModel";
import { refreshRelatedWorktrees } from "@/lib/repoRefresh";
import type {
  LfsCheckoutMode,
  LfsConfigScope,
  LfsFileStatus,
  LfsHookState,
  LfsProgress,
  LfsRuleSource,
  LfsTransferOutcome,
  OpenedRepo,
} from "@/lib/types";
import { useSettingsStore } from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";
import {
  InitLfsDialog,
  LfsFetchDialog,
  LfsPullDialog,
  RenormalizeDialog,
  TrackPatternDialog,
  UntrackPatternDialog,
} from "./LfsDialogs";

type LfsTab = "overview" | "files" | "rules" | "activity";

function localizedBytes(bytes: number | null | undefined, t: TranslateFn): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) {
    return t("common.unknown");
  }
  return formatLfsBytes(bytes);
}

function localizedStatusLabel(status: LfsFileStatus, t: TranslateFn): string {
  switch (status) {
    case "checkedOut":
      return t("lfs.status.checkedOut");
    case "pointerOnly":
      return t("lfs.status.pointerOnly");
    case "missingObject":
      return t("lfs.status.missingObject");
    case "modified":
      return t("lfs.status.modified");
    case "deleted":
      return t("lfs.status.deleted");
    case "stagedNew":
      return t("lfs.status.stagedNew");
    case "untrackedNew":
      return t("lfs.status.untrackedNew");
    case "conflicted":
      return t("lfs.status.conflicted");
    case "invalidPointer":
      return t("lfs.status.invalidPointer");
    default:
      return t("lfs.status.unknown");
  }
}

function localizedScopeLabel(scope: LfsConfigScope, t: TranslateFn): string {
  switch (scope) {
    case "local":
      return t("lfs.scope.local");
    case "worktree":
      return t("lfs.scope.worktree");
    case "global":
      return t("lfs.scope.global");
    case "system":
      return t("lfs.scope.system");
    case "mixed":
      return t("lfs.scope.mixed");
    case "none":
      return t("lfs.scope.none");
    default:
      return t("lfs.scope.unknown");
  }
}

function localizedHookLabel(state: LfsHookState, t: TranslateFn): string {
  switch (state) {
    case "lfsManaged":
      return t("lfs.hook.lfsManaged");
    case "missing":
      return t("lfs.hook.missing");
    case "customHook":
      return t("lfs.hook.customHook");
    case "sharedHooksDir":
      return t("lfs.hook.sharedHooksDir");
    case "unreadable":
      return t("lfs.hook.unreadable");
    case "notApplicable":
      return t("lfs.hook.notApplicable");
  }
}

function localizedRuleSourceLabel(source: LfsRuleSource, t: TranslateFn): string {
  switch (source) {
    case "rootGitattributes":
      return t("lfs.ruleSource.rootGitattributes");
    case "subdirGitattributes":
      return t("lfs.ruleSource.subdirGitattributes");
    case "infoAttributes":
      return t("lfs.ruleSource.infoAttributes");
    case "globalAttributes":
      return t("lfs.ruleSource.globalAttributes");
    case "systemAttributes":
      return t("lfs.ruleSource.systemAttributes");
  }
}

interface ActiveTask {
  id: string;
  label: string;
  progress: LfsProgress;
  stopping: boolean;
}

interface ActivityRecord {
  id: string;
  label: string;
  outcome: LfsTransferOutcome;
  at: number;
}

interface LfsManagerDialogProps {
  repo: OpenedRepo;
  initialTab?: LfsTab;
  initialSelectedPath?: string | null;
  openTrackInitially?: boolean;
  onClose: () => void;
  onNotice?: (message: string, tone?: "success" | "warning") => void;
}

export function LfsManagerDialog({
  repo,
  initialTab = "overview",
  initialSelectedPath = null,
  openTrackInitially = false,
  onClose,
  onNotice,
}: LfsManagerDialogProps) {
  const { t } = useI18n();
  const { repoId, info } = repo;
  const queryClient = useQueryClient();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);

  const [tab, setTab] = useState<LfsTab>(initialTab);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<LfsFileFilter>("all");
  const [selectedPath, setSelectedPath] = useState<string | null>(initialSelectedPath);
  const [checkedPaths, setCheckedPaths] = useState<string[]>([]);

  const [initOpen, setInitOpen] = useState(false);
  const [initSkipHooks, setInitSkipHooks] = useState(false);
  const [trackOpen, setTrackOpen] = useState(openTrackInitially);
  const [untrackPattern, setUntrackPattern] = useState<string | null>(null);
  const [renormalizePaths, setRenormalizePaths] = useState<string[] | null>(null);
  const [fetchOpen, setFetchOpen] = useState(false);
  const [pullOpen, setPullOpen] = useState(false);

  const [task, setTask] = useState<ActiveTask | null>(null);
  const [activityLog, setActivityLog] = useState<ActivityRecord[]>([]);
  const [localNotice, setLocalNotice] = useState<{
    text: string;
    tone: "success" | "warning" | "error";
  } | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const envQuery = useQuery({
    queryKey: lfsEnvQueryKey(repoId),
    queryFn: () => ipc.detectLfsEnv(repoId, false),
    enabled: ipc.isDesktop(),
    staleTime: 60_000,
  });
  const env = envQuery.data;

  const remotesQuery = useQuery({
    queryKey: ["repo", repoId, "remotes"],
    queryFn: () => ipc.listRemotes(repoId),
    enabled: ipc.isDesktop(),
    staleTime: 15_000,
  });
  const remotes = remotesQuery.data ?? [];
  const defaultRemote = remotes.find((r) => r.name === "origin")?.name ?? remotes[0]?.name ?? "";

  const rulesQuery = useQuery({
    queryKey: lfsRulesQueryKey(repoId),
    queryFn: () => ipc.listLfsRules(repoId),
    enabled: ipc.isDesktop(),
    staleTime: 20_000,
  });

  const filesQuery = useQuery({
    queryKey: lfsFilesQueryKey(repoId),
    queryFn: () => ipc.listLfsFiles(repoId),
    enabled: ipc.isDesktop() && tab === "files",
    staleTime: 20_000,
  });
  const allFiles = filesQuery.data?.files ?? [];

  const filteredFiles = useMemo(
    () => filterLfsFiles(allFiles, search, filter),
    [allFiles, search, filter],
  );

  const uiFontSize = useSettingsStore((s) => s.appearance.uiFontSize);
  const lfsRowHeight = lfsFileRowHeight(uiFontSize);

  const virtualizer = useVirtualizer({
    count: filteredFiles.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: () => lfsRowHeight,
    overscan: 16,
  });

  useVirtualRowLayout(virtualizer, lfsRowHeight);

  const detailQuery = useQuery({
    queryKey: lfsDetailQueryKey(repoId, selectedPath ?? ""),
    queryFn: () => ipc.getLfsFileDetail(repoId, selectedPath!, defaultRemote || null),
    enabled: ipc.isDesktop() && tab === "files" && Boolean(selectedPath),
    staleTime: 10_000,
  });
  const detail = detailQuery.data;

  const refreshAll = async () => {
    await refreshRelatedWorktrees(queryClient, repoId, true);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: lfsEnvQueryKey(repoId) }),
      queryClient.invalidateQueries({ queryKey: lfsRulesQueryKey(repoId) }),
      queryClient.invalidateQueries({ queryKey: lfsFilesQueryKey(repoId) }),
      selectedPath
        ? queryClient.invalidateQueries({ queryKey: lfsDetailQueryKey(repoId, selectedPath) })
        : Promise.resolve(),
    ]);
  };

  const recheckEnv = async () => {
    try {
      const fresh = await ipc.detectLfsEnv(repoId, true);
      queryClient.setQueryData(lfsEnvQueryKey(repoId), fresh);
      await refreshAll();
      setLocalNotice({
        text: fresh.installed
          ? t("lfs.manager.detectedVersionNotice", {
              version: `${fresh.major ?? "?"}.${fresh.minor ?? "?"}.${fresh.patch ?? "?"}`,
            })
          : t("lfs.manager.notFoundPathNotice"),
        tone: fresh.installed ? "success" : "warning",
      });
    } catch (err) {
      setLocalNotice({
        text: redactLfsDiagnostic(normalizeAppError(err).message),
        tone: "error",
      });
    }
  };

  const runTransfer = async (
    label: string,
    exec: (taskId: string, onProgress: (ev: LfsProgress) => void) => Promise<LfsTransferOutcome>,
  ) => {
    if (task) return;
    const taskId = crypto.randomUUID();
    setLocalNotice(null);
    setTask({
      id: taskId,
      label,
      progress: {
        taskId,
        stage: "preparing",
        message: t("lfs.manager.preparingOp"),
        filesDone: null,
        filesTotal: null,
        bytesDone: null,
        bytesTotal: null,
        speedBytesPerSec: null,
        percent: null,
      },
      stopping: false,
    });
    try {
      const outcome = await exec(taskId, (progress) =>
        setTask((prev) => (prev?.id === taskId ? { ...prev, progress } : prev)),
      );
      setActivityLog((prev) => [{ id: taskId, label, outcome, at: Date.now() }, ...prev.slice(0, 24)]);
      setLocalNotice({
        text: redactLfsDiagnostic(outcome.message),
        tone: outcome.succeeded
          ? "success"
          : outcome.partial || outcome.cancelled
            ? "warning"
            : "error",
      });
      onNotice?.(outcome.message, outcome.succeeded ? "success" : "warning");
    } catch (err) {
      const message = redactLfsDiagnostic(normalizeAppError(err).message);
      setLocalNotice({ text: message, tone: "error" });
      setActivityLog((prev) => [
        {
          id: taskId,
          label,
          outcome: {
            succeeded: false,
            partial: false,
            cancelled: false,
            filesRequested: 0,
            filesSucceeded: 0,
            filesFailed: 1,
            filesStillPointer: 0,
            filesSkipped: 0,
            stillPointerPaths: [],
            skippedPaths: [],
            perFileErrors: [],
            warnings: [],
            message,
            errorKind: "commandFailed",
          },
          at: Date.now(),
        },
        ...prev.slice(0, 24),
      ]);
    } finally {
      setTask(null);
      await refreshAll();
    }
  };

  const cancelTask = async () => {
    if (!task) return;
    setTask((prev) => (prev ? { ...prev, stopping: true } : prev));
    try {
      await ipc.cancelLfsTask(repoId, task.id);
    } catch {
      setTask((prev) => (prev ? { ...prev, stopping: false } : prev));
    }
  };

  const runSelectedCheckout = async (paths: string[], mode: LfsCheckoutMode) => {
    if (paths.length === 0 || task) return;
    const remote = defaultRemote || null;
    if (mode === "fetchAndCheckout" && !remote) {
      setLocalNotice({ text: t("lfs.manager.noRemoteError"), tone: "error" });
      return;
    }
    try {
      const preview = await ipc.previewLfsPull(
        repoId,
        remote ?? "origin",
        null,
        paths,
        mode,
      );
      if (!preview.allowed) {
        setLocalNotice({
          text: preview.blockReason ?? t("lfs.manager.checkoutBlocked"),
          tone: "error",
        });
        return;
      }
      await runTransfer(
        mode === "localOnly"
          ? t("lfs.manager.checkoutLocalLabel", { count: paths.length })
          : t("lfs.manager.fetchCheckoutLabel", { count: paths.length }),
        (taskId, onProgress) =>
          ipc.lfsCheckout(
            repoId,
            taskId,
            paths,
            mode,
            remote,
            null,
            preview.snapshotId,
            onProgress,
          ),
      );
    } catch (err) {
      setLocalNotice({
        text: redactLfsDiagnostic(normalizeAppError(err).message),
        tone: "error",
      });
    }
  };

  const copyText = (text: string, label: string) => {
    void ipc
      .copyText(text)
      .then(() =>
        setLocalNotice({ text: t("lfs.manager.copiedNotice", { label }), tone: "success" }),
      )
      .catch(() => {});
  };

  const toggleChecked = (path: string) => {
    setCheckedPaths((prev) =>
      prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path],
    );
  };

  const actionDisabled = Boolean(task) || !env?.installed || !env?.supported;

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        if (!task) onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current && !task) onClose();
      }}
      className="m-auto w-[calc(100vw-2rem)] max-w-5xl rounded-lg border border-border-strong bg-panel p-0 text-text shadow-2xl"
    >
      <div className="flex h-[min(86vh,720px)] max-h-[calc(100vh-2rem)] flex-col overflow-hidden">
        {/* Header */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <HardDrive size={16} className="shrink-0 text-accent-icon" />
            <h2 className="truncate text-sm font-semibold text-text-strong">
              {t("lfs.manager.titleWithRepo", { name: info.name })}
            </h2>
            {env?.versionRaw && (
              <span className="hidden rounded border border-border-strong bg-surface px-1.5 py-0.5 font-mono text-micro text-text-muted sm:inline">
                {env.major}.{env.minor}.{env.patch}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void recheckEnv()}
              className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2 py-1 text-caption text-text-secondary hover:bg-control-hover hover:text-text-strong"
            >
              <RefreshCw size={12} className={envQuery.isFetching ? "animate-spin text-accent-icon" : ""} />
              {t("lfs.manager.redetectButton")}
            </button>
            <button
              type="button"
              disabled={Boolean(task)}
              onClick={onClose}
              aria-label={t("lfs.manager.closeAria")}
              className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-40"
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {/* Tabs */}
        <nav className="flex shrink-0 items-center gap-1 border-b border-border bg-chrome px-3 pt-1.5">
          {(
            [
              ["overview", t("lfs.tab.overview")],
              [
                "files",
                t("lfs.manager.tabFilesCount", { count: filesQuery.data?.totalCount ?? "…" }),
              ],
              [
                "rules",
                t("lfs.manager.tabRulesCount", {
                  count: rulesQuery.data?.rules.length ?? "…",
                }),
              ],
              ["activity", task ? t("lfs.manager.tabActivityActive") : t("lfs.tab.activity")],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`rounded-t border-b-2 px-3 py-1.5 text-xs font-medium transition ${
                tab === id
                  ? "border-accent bg-panel text-text-strong"
                  : "border-transparent text-text-muted hover:text-text"
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {/* Active task banner */}
        {task && (
          <div className="flex shrink-0 items-center gap-3 border-b border-accent-border bg-accent-soft px-4 py-2 text-xs">
            <Loader2 size={14} className="shrink-0 animate-spin text-accent-icon" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-accent-text">{task.label}</span>
                <span className="font-mono text-micro text-text-secondary">
                  {task.progress.percent !== null ? `${task.progress.percent}% ` : ""}
                  {formatLfsSpeed(task.progress.speedBytesPerSec) ?? ""}
                </span>
              </div>
              <p className="truncate text-caption text-text-secondary">
                {task.stopping ? t("lfs.manager.cancellingTransfer") : task.progress.message}
              </p>
              {task.progress.percent !== null && (
                <div className="mt-1 h-1 w-full overflow-hidden rounded bg-surface-subtle">
                  <div
                    className="h-full bg-accent transition-all"
                    style={{ width: `${task.progress.percent}%` }}
                  />
                </div>
              )}
            </div>
            <button
              type="button"
              disabled={task.stopping}
              onClick={() => void cancelTask()}
              className="rounded border border-danger-border bg-danger-soft px-2.5 py-1 text-caption text-danger-text hover:bg-hover disabled:opacity-40"
            >
              {t("common.cancel")}
            </button>
          </div>
        )}

        {/* Inline feedback */}
        {localNotice && (
          <div
            className={`flex shrink-0 items-center justify-between gap-2 border-b px-4 py-1.5 text-caption ${
              localNotice.tone === "success"
                ? "border-success-border bg-success-soft text-success-text"
                : localNotice.tone === "warning"
                  ? "border-warning-border bg-warning-soft text-warning-text"
                  : "border-danger-border bg-danger-soft text-danger-text"
            }`}
          >
            <span className="min-w-0 flex-1 break-words">{localNotice.text}</span>
            <button
              type="button"
              onClick={() => setLocalNotice(null)}
              className="shrink-0 text-text-secondary hover:text-text-strong"
            >
              {t("common.dismiss")}
            </button>
          </div>
        )}

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-hidden">
          {tab === "overview" && (
            <div className="h-full space-y-4 overflow-y-auto p-4 text-xs">
              {!env ? (
                <div className="flex items-center gap-2 text-text-muted">
                  <Loader2 size={14} className="animate-spin text-accent-icon" />
                  {t("lfs.manager.inspectingEnv")}
                </div>
              ) : (
                <>
                  {/* Status summary & init */}
                  <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border bg-surface p-3.5">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2">
                        {env.installed && env.supported ? (
                          <CheckCircle2 size={16} className="text-success-icon" />
                        ) : (
                          <AlertTriangle size={16} className="text-warning-icon" />
                        )}
                        <h3 className="text-sm font-semibold text-text-strong">
                          {!env.installed
                            ? t("lfs.notInstalled")
                            : !env.supported
                              ? t("lfs.manager.statusUnsupported")
                              : env.configuredOk
                                ? t("lfs.manager.statusReady")
                                : t("lfs.manager.statusNeedsSetup")}
                        </h3>
                      </div>
                      <p className="text-caption text-text-muted">
                        {env.versionRaw ?? t("lfs.manager.notFoundPathDesc")}
                      </p>
                      {env.autoInitBlockReason && env.installed && (
                        <p className="text-caption text-warning-text">{env.autoInitBlockReason}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {env.canAutoInitLocal && (
                        <button
                          type="button"
                          onClick={() => {
                            setInitSkipHooks(false);
                            setInitOpen(true);
                          }}
                          className={
                            env.configuredOk
                              ? "rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs font-medium text-text hover:bg-control-hover hover:text-text-strong"
                              : "rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover"
                          }
                        >
                          {env.configuredOk
                            ? t("lfs.manager.rerunSetup")
                            : t("lfs.manager.initLocally")}
                        </button>
                      )}
                      {env.installed && env.canInitConfigOnly && !env.canAutoInitLocal && (
                        <button
                          type="button"
                          onClick={() => {
                            setInitSkipHooks(true);
                            setInitOpen(true);
                          }}
                          className="rounded-md border border-warning-border bg-warning-soft px-3 py-1.5 text-xs text-warning-text hover:bg-hover"
                        >
                          {t("lfs.manager.configFiltersOnly")}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Installation guidance when missing */}
                  {!env.installed && (
                    <div className="space-y-2 rounded-lg border border-warning-border bg-warning-soft p-3.5 text-caption">
                      <p className="font-semibold text-warning-text">
                        {t("lfs.manager.optionalNote")}
                      </p>
                      <dl className="grid grid-cols-[72px_1fr] gap-y-1 text-text-secondary">
                        <dt className="text-text-muted">Windows</dt>
                        <dd className="font-mono">{env.installGuidance.windows}</dd>
                        <dt className="text-text-muted">macOS</dt>
                        <dd className="font-mono">{env.installGuidance.macos}</dd>
                        <dt className="text-text-muted">Linux</dt>
                        <dd className="font-mono">{env.installGuidance.linux}</dd>
                      </dl>
                      <div className="flex items-center gap-2 pt-1">
                        <a
                          href={env.installGuidance.officialUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2 py-1 text-info-text hover:bg-control-hover"
                        >
                          <ExternalLink size={12} />
                          {t("lfs.manager.officialPage", {
                            url: env.installGuidance.officialUrl,
                          })}
                        </a>
                        <button
                          type="button"
                          onClick={() =>
                            copyText(
                              env.installGuidance.officialUrl,
                              t("lfs.manager.copyLabelOfficialUrl"),
                            )
                          }
                          className="rounded border border-border-strong bg-control-bg px-2 py-1 text-text-secondary hover:bg-control-hover hover:text-text-strong"
                        >
                          {t("lfs.manager.copyUrl")}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Details grid */}
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div className="space-y-2 rounded-lg border border-border bg-surface p-3">
                      <h4 className="text-caption font-semibold uppercase tracking-wide text-text-muted">
                        {t("lfs.manager.filtersHooksHeading")}
                      </h4>
                      <dl className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-1.5 text-caption">
                        <dt className="text-text-faint">{t("lfs.manager.filterScope")}</dt>
                        <dd className="text-text">{localizedScopeLabel(env.filterScope, t)}</dd>
                        <dt className="text-text-faint">{t("lfs.manager.filterClean")}</dt>
                        <dd className="break-all font-mono text-text-secondary">
                          {env.filterClean ?? "—"}
                        </dd>
                        <dt className="text-text-faint">{t("lfs.manager.filterSmudge")}</dt>
                        <dd className="break-all font-mono text-text-secondary">
                          {env.filterSmudge ?? "—"}
                        </dd>
                        <dt className="text-text-faint">{t("lfs.manager.hookState")}</dt>
                        <dd className="text-text">{localizedHookLabel(env.hookState, t)}</dd>
                        <dt className="text-text-faint">{t("lfs.manager.prePushPath")}</dt>
                        <dd className="break-all font-mono text-text-secondary">
                          {env.prePushHookPath ?? "—"}
                        </dd>
                      </dl>
                    </div>

                    <div className="space-y-2 rounded-lg border border-border bg-surface p-3">
                      <h4 className="text-caption font-semibold uppercase tracking-wide text-text-muted">
                        {t("lfs.manager.storageEndpointHeading")}
                      </h4>
                      <dl className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-1.5 text-caption">
                        <dt className="text-text-faint">{t("lfs.manager.endpoint")}</dt>
                        <dd className="break-all font-mono text-text">
                          {env.defaultEndpoint?.endpointDisplay ?? "—"}
                        </dd>
                        <dt className="text-text-faint">{t("lfs.manager.lfsStorage")}</dt>
                        <dd className="break-all font-mono text-text-secondary">
                          {env.lfsStorageDir ?? "—"}
                          {env.customStorageConfigured && (
                            <span className="ml-1 rounded border border-info-border bg-info-soft px-1 text-micro text-info-text">
                              {t("lfs.manager.customBadge")}
                            </span>
                          )}
                        </dd>
                        <dt className="text-text-faint">{t("lfs.manager.objectsDir")}</dt>
                        <dd className="break-all font-mono text-text-secondary">
                          {env.localMediaDir ?? "—"}
                        </dd>
                        <dt className="text-text-faint">{t("lfs.manager.trackingRules")}</dt>
                        <dd className="text-text">
                          {env.hasTrackRules ? t("lfs.manager.present") : t("common.none")}
                        </dd>
                        <dt className="text-text-faint">{t("lfs.manager.lfsPointers")}</dt>
                        <dd className="text-text">
                          {env.hasLfsPointers ? t("lfs.manager.detected") : t("common.none")}
                        </dd>
                      </dl>
                    </div>
                  </div>

                  {env.warnings.length > 0 && (
                    <div className="space-y-1.5">
                      {env.warnings.map((w) => (
                        <div
                          key={w}
                          className="flex gap-2 rounded border border-warning-border bg-warning-soft px-3 py-2 text-caption text-warning-text"
                        >
                          <Info size={13} className="mt-0.5 shrink-0 text-warning-icon" />
                          <span>{w}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {tab === "files" && (
            <div className="flex h-full min-h-0 flex-col md:flex-row">
              {/* Left: Search, filter, toolbar, virtualized file list */}
              <div className="flex min-h-0 min-w-0 flex-1 flex-col border-b border-border md:border-r md:border-b-0">
                <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-chrome p-2">
                  <div className="relative min-w-[160px] flex-1">
                    <Search
                      size={12}
                      className="pointer-events-none absolute top-2 left-2 text-text-faint"
                    />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder={t("lfs.manager.searchPlaceholder")}
                      className="w-full rounded border border-input-border bg-input-bg py-1 pr-2 pl-7 text-caption text-text placeholder:text-text-faint outline-none focus:border-focus-ring"
                    />
                  </div>
                  <select
                    value={filter}
                    onChange={(e) => setFilter(e.target.value as LfsFileFilter)}
                    className="rounded border border-input-border bg-input-bg px-2 py-1 text-caption text-text"
                  >
                    <option value="all">
                      {t("lfs.manager.filterAll", { count: allFiles.length })}
                    </option>
                    <option value="checkedOut">{t("lfs.status.checkedOut")}</option>
                    <option value="pointerOnly">{t("lfs.status.pointerOnly")}</option>
                    <option value="missingObject">{t("lfs.status.missingObject")}</option>
                    <option value="modified">{t("lfs.manager.filterModifiedNew")}</option>
                    <option value="deleted">{t("lfs.status.deleted")}</option>
                    <option value="invalid">{t("lfs.manager.filterInvalidConflict")}</option>
                  </select>
                  <button
                    type="button"
                    disabled={actionDisabled || !remotes.length}
                    onClick={() => setFetchOpen(true)}
                    title={
                      !env?.installed ? t("lfs.notInstalled") : t("lfs.manager.fetchTooltip")
                    }
                    className="rounded border border-border-strong bg-control-bg px-2 py-1 text-caption text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {t("lfs.manager.fetchButton")}
                  </button>
                  <button
                    type="button"
                    disabled={actionDisabled || !remotes.length || info.isBare}
                    onClick={() => setPullOpen(true)}
                    title={
                      !env?.installed ? t("lfs.notInstalled") : t("lfs.manager.pullTooltip")
                    }
                    className="rounded border border-accent-border bg-accent-soft px-2 py-1 text-caption text-accent-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {t("lfs.manager.pullButton")}
                  </button>
                </div>

                {checkedPaths.length > 0 && (
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-info-border bg-info-soft px-2 py-1.5 text-caption">
                    <span className="text-info-text">
                      {t("lfs.manager.selectedCount", { count: checkedPaths.length })}
                    </span>
                    <button
                      type="button"
                      disabled={actionDisabled}
                      onClick={() => void runSelectedCheckout(checkedPaths, "localOnly")}
                      className="rounded border border-border-strong bg-control-bg px-2 py-0.5 text-text hover:bg-control-hover disabled:opacity-40"
                    >
                      {t("lfs.manager.checkoutLocalButton")}
                    </button>
                    <button
                      type="button"
                      disabled={actionDisabled || !remotes.length}
                      onClick={() => void runSelectedCheckout(checkedPaths, "fetchAndCheckout")}
                      className="rounded border border-accent-border bg-accent-soft px-2 py-0.5 text-accent-text hover:bg-hover disabled:opacity-40"
                    >
                      {t("lfs.manager.fetchCheckoutButton")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setCheckedPaths([])}
                      className="ml-auto text-text-muted hover:text-text-strong"
                    >
                      {t("common.clear")}
                    </button>
                  </div>
                )}

                <div ref={listScrollRef} className="min-h-0 flex-1 overflow-y-auto">
                  {filesQuery.isLoading ? (
                    <div className="flex items-center justify-center gap-2 py-12 text-xs text-text-muted">
                      <Loader2 size={14} className="animate-spin text-accent-icon" />
                      {t("lfs.manager.loadingFiles")}
                    </div>
                  ) : filteredFiles.length === 0 ? (
                    <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-text-faint">
                      <HardDrive size={24} className="text-text-disabled" />
                      <p>
                        {allFiles.length === 0
                          ? t("lfs.manager.noFilesRepo")
                          : t("lfs.manager.noFilesMatch")}
                      </p>
                    </div>
                  ) : (
                    <div
                      style={{
                        height: `${virtualizer.getTotalSize()}px`,
                        width: "100%",
                        position: "relative",
                      }}
                    >
                      {virtualizer.getVirtualItems().map((vRow) => {
                        const file = filteredFiles[vRow.index];
                        const meta = lfsStatusMeta(file.status);
                        const isSelected = selectedPath === file.path;
                        const isChecked = checkedPaths.includes(file.path);
                        return (
                          <div
                            key={file.path}
                            data-index={vRow.index}
                            style={{
                              position: "absolute",
                              top: 0,
                              left: 0,
                              width: "100%",
                              height: `${lfsRowHeight}px`,
                              transform: `translateY(${vRow.start}px)`,
                            }}
                            onClick={() => setSelectedPath(file.path)}
                            className={`flex cursor-pointer items-center gap-2 border-b border-border-subtle px-2.5 text-xs ${
                              isSelected ? "bg-selected text-text-strong" : "hover:bg-hover"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => toggleChecked(file.path)}
                              className="shrink-0 accent-accent"
                            />
                            <span
                              className={`shrink-0 rounded border px-1 py-0.5 font-mono text-micro font-bold ${meta.className}`}
                              title={file.statusReason ?? localizedStatusLabel(file.status, t)}
                            >
                              {meta.shortLabel}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-mono text-caption" title={file.path}>
                                {file.path}
                              </p>
                              <p className="truncate font-mono text-micro text-text-faint">
                                {formatShortLfsOid(file.oid)} · {localizedBytes(file.size, t)}
                                {file.downloaded === true
                                  ? t("lfs.manager.cachedSuffix")
                                  : file.downloaded === false
                                    ? t("lfs.manager.notCachedSuffix")
                                    : ""}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Right: File detail pane */}
              <div className="flex w-full shrink-0 flex-col overflow-y-auto bg-surface-subtle p-3 md:w-80">
                {!selectedPath ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-xs text-text-faint">
                    <Info size={20} className="text-text-disabled" />
                    <p>{t("lfs.manager.selectFilePrompt")}</p>
                  </div>
                ) : detailQuery.isLoading ? (
                  <div className="flex items-center gap-2 py-8 text-xs text-text-muted">
                    <Loader2 size={14} className="animate-spin text-accent-icon" />
                    {t("lfs.manager.loadingDetails")}
                  </div>
                ) : !detail ? (
                  <p className="text-xs text-danger-text">{t("lfs.manager.detailLoadError")}</p>
                ) : (
                  <div className="space-y-3 text-caption">
                    <div>
                      <p className="break-all font-mono text-xs font-semibold text-text-strong">
                        {detail.entry.path}
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            copyText(detail.entry.path, t("lfs.manager.copyLabelPath"))
                          }
                          className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-1.5 py-0.5 text-micro text-text-secondary hover:bg-control-hover hover:text-text-strong"
                        >
                          <Copy size={10} />
                          {t("common.copyPath")}
                        </button>
                        {detail.entry.oid && (
                          <button
                            type="button"
                            onClick={() =>
                              copyText(detail.entry.oid!, t("lfs.manager.copyLabelOid"))
                            }
                            className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-1.5 py-0.5 text-micro text-text-secondary hover:bg-control-hover hover:text-text-strong"
                          >
                            <Copy size={10} />
                            {t("lfs.manager.copyOid")}
                          </button>
                        )}
                      </div>
                    </div>

                    <dl className="grid grid-cols-[90px_1fr] gap-x-2 gap-y-1">
                      <dt className="text-text-faint">{t("lfs.manager.detailStatus")}</dt>
                      <dd className="text-text">
                        {localizedStatusLabel(detail.entry.status, t)}
                      </dd>
                      <dt className="text-text-faint">{t("lfs.manager.detailOid")}</dt>
                      <dd className="break-all font-mono text-micro text-text-secondary">
                        {detail.entry.oid ?? "—"}
                      </dd>
                      <dt className="text-text-faint">{t("lfs.manager.detailObjectSize")}</dt>
                      <dd className="text-text">{localizedBytes(detail.entry.size, t)}</dd>
                      <dt className="text-text-faint">{t("lfs.manager.detailLocalCache")}</dt>
                      <dd className={detail.localCachePresent ? "text-success-text" : "text-warning-text"}>
                        {detail.localCachePresent
                          ? t("lfs.manager.detailCachePresent", {
                              size: localizedBytes(detail.localCacheSize, t),
                            })
                          : t("common.missing")}
                      </dd>
                      <dt className="text-text-faint">{t("lfs.manager.detailHeadIndex")}</dt>
                      <dd className="text-text-secondary">
                        {detail.headState.kind} / {detail.indexState.kind}
                      </dd>
                      <dt className="text-text-faint">{t("lfs.manager.detailWorktree")}</dt>
                      <dd className="text-text-secondary">
                        {detail.worktreeState.kind} ({localizedBytes(detail.worktreeState.size, t)})
                      </dd>
                      <dt className="text-text-faint">{t("lfs.manager.endpoint")}</dt>
                      <dd className="break-all font-mono text-micro text-text-secondary">
                        {detail.endpointDisplay ?? "—"}
                      </dd>
                      <dt className="text-text-faint">{t("lfs.manager.detailProxy")}</dt>
                      <dd className="text-text-secondary">{detail.proxyInfo.source}</dd>
                    </dl>

                    {detail.effectiveAttributes.length > 0 && (
                      <div className="rounded border border-border bg-surface p-2">
                        <p className="mb-1 text-micro font-semibold uppercase text-text-muted">
                          {t("lfs.manager.effectiveAttributes")}
                        </p>
                        <div className="flex flex-wrap gap-1 font-mono text-micro">
                          {detail.effectiveAttributes
                            .filter((a) => a.value !== "unspecified")
                            .map((a) => (
                              <span
                                key={a.name}
                                className="rounded border border-border-strong bg-surface-subtle px-1.5 py-0.5 text-text-secondary"
                              >
                                {a.name}={a.value}
                              </span>
                            ))}
                        </div>
                      </div>
                    )}

                    {detail.rawPointer && (
                      <div>
                        <p className="mb-1 text-micro font-semibold uppercase text-text-muted">
                          {t("lfs.manager.pointerContent")}
                        </p>
                        <pre className="max-h-32 overflow-auto rounded border border-border bg-surface p-2 font-mono text-micro text-info-text">
                          {detail.rawPointer}
                        </pre>
                      </div>
                    )}

                    <div className="flex flex-col gap-1.5 pt-1">
                      <button
                        type="button"
                        disabled={!detail.entry.canCheckout || !detail.localCachePresent || Boolean(task)}
                        title={
                          detail.entry.checkoutDisabledReason ??
                          (!detail.localCachePresent ? t("lfs.manager.objectMissingCache") : "")
                        }
                        onClick={() => void runSelectedCheckout([detail.entry.path], "localOnly")}
                        className="inline-flex items-center justify-center gap-1.5 rounded border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <FolderOpen size={12} />
                        {t("lfs.manager.checkoutLocalObject")}
                      </button>
                      <button
                        type="button"
                        disabled={
                          !detail.entry.canCheckout || !defaultRemote || Boolean(task)
                        }
                        title={
                          detail.entry.checkoutDisabledReason ??
                          (!defaultRemote ? t("lfs.manager.noRemoteConfigured") : "")
                        }
                        onClick={() =>
                          void runSelectedCheckout([detail.entry.path], "fetchAndCheckout")
                        }
                        className="inline-flex items-center justify-center gap-1.5 rounded bg-accent px-2.5 py-1.5 text-caption font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
                      >
                        <Download size={12} />
                        {t("lfs.manager.fetchCheckoutButton")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          useUiStore.getState().updateWorkspace(repoId, {
                            activeView: "changes",
                            pendingChangesPath: detail.entry.path,
                          });
                          onClose();
                        }}
                        className="inline-flex items-center justify-center gap-1.5 rounded border border-border-strong bg-control-bg px-2.5 py-1 text-caption text-text-secondary hover:bg-control-hover"
                      >
                        <History size={12} />
                        {t("lfs.manager.locateInChanges")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "rules" && (
            <div className="flex h-full flex-col overflow-hidden p-4 text-xs">
              <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2">
                <p className="text-caption text-text-muted">
                  {t("lfs.manager.rulesNote")}
                </p>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={actionDisabled || info.isBare}
                    onClick={() => setTrackOpen(true)}
                    className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
                  >
                    <Plus size={13} />
                    {t("lfs.manager.trackPatternButton")}
                  </button>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-surface">
                {!rulesQuery.data || rulesQuery.data.rules.length === 0 ? (
                  <div className="py-12 text-center text-xs text-text-faint">
                    {t("lfs.manager.noRules")}
                  </div>
                ) : (
                  <ul className="divide-y divide-border-subtle">
                    {rulesQuery.data.rules.map((rule) => (
                      <li
                        key={`${rule.sourcePath}:${rule.lineNumber}:${rule.rawPattern}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-xs text-text-strong">{rule.pattern}</span>
                            {rule.lockable && (
                              <span className="rounded border border-info-border bg-info-soft px-1 text-micro text-info-text">
                                {t("lfs.manager.badgeLockable")}
                              </span>
                            )}
                            {rule.isExcluded && (
                              <span className="rounded border border-warning-border bg-warning-soft px-1 text-micro text-warning-text">
                                {t("lfs.manager.badgeExcluded")}
                              </span>
                            )}
                            {!rule.editable && (
                              <span
                                className="rounded border border-border-strong bg-surface-subtle px-1 text-micro text-text-muted"
                                title={rule.readOnlyReason ?? t("common.readOnly")}
                              >
                                {t("lfs.manager.badgeReadOnly")}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-micro text-text-faint">
                            {localizedRuleSourceLabel(rule.source, t)} · {rule.sourcePath}:
                            {rule.lineNumber}
                            {rule.parseError
                              ? t("lfs.manager.parseErrorSuffix", { error: rule.parseError })
                              : ""}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={!rule.editable || actionDisabled || rule.isExcluded}
                          title={
                            rule.readOnlyReason ??
                            (!env?.installed
                              ? t("lfs.notInstalled")
                              : t("lfs.manager.removeRuleTooltip"))
                          }
                          onClick={() => setUntrackPattern(rule.rawPattern)}
                          className="rounded border border-border-strong bg-control-bg p-1 text-text-muted hover:border-danger-border hover:text-danger-text disabled:cursor-not-allowed disabled:opacity-35"
                        >
                          <Trash2 size={13} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {tab === "activity" && (
            <div className="h-full space-y-2 overflow-y-auto p-4 text-xs">
              {activityLog.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 py-12 text-text-faint">
                  <Activity size={24} className="text-text-disabled" />
                  <p>{t("lfs.manager.noActivity")}</p>
                </div>
              ) : (
                activityLog.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg border border-border bg-surface p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-text-strong">{item.label}</span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-micro ${
                          item.outcome.succeeded
                            ? "border-success-border bg-success-soft text-success-text"
                            : item.outcome.partial || item.outcome.cancelled
                              ? "border-warning-border bg-warning-soft text-warning-text"
                              : "border-danger-border bg-danger-soft text-danger-text"
                        }`}
                      >
                        {item.outcome.succeeded
                          ? t("lfs.manager.activitySucceeded")
                          : item.outcome.cancelled
                            ? t("lfs.manager.activityCancelled")
                            : item.outcome.partial
                              ? t("lfs.manager.activityPartial")
                              : t("lfs.manager.activityFailed")}
                      </span>
                    </div>
                    <p className="mt-1 text-caption text-text-secondary">
                      {redactLfsDiagnostic(item.outcome.message)}
                    </p>
                    {item.outcome.perFileErrors.length > 0 && (
                      <ul className="mt-2 space-y-0.5 border-t border-border pt-1.5 text-micro text-danger-text">
                        {item.outcome.perFileErrors.slice(0, 10).map((e) => (
                          <li key={e.path} className="break-all font-mono">
                            {e.path}: {e.reason}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      {initOpen && (
        <InitLfsDialog
          repoId={repoId}
          initialSkipHooks={initSkipHooks}
          onClose={() => setInitOpen(false)}
          onSuccess={(message, partial) => {
            setLocalNotice({ text: message, tone: partial ? "warning" : "success" });
            void refreshAll();
          }}
        />
      )}

      {trackOpen && (
        <TrackPatternDialog
          repoId={repoId}
          onClose={() => setTrackOpen(false)}
          onTracked={(affected) => {
            void refreshAll();
            setLocalNotice({
              text:
                affected.length > 0
                  ? t("lfs.manager.ruleAddedRenormalize", { count: affected.length })
                  : t("lfs.manager.ruleAddedNotice"),
              tone: "success",
            });
            if (affected.length > 0) {
              setRenormalizePaths(affected.slice(0, 50));
            }
          }}
        />
      )}

      {untrackPattern && (
        <UntrackPatternDialog
          repoId={repoId}
          pattern={untrackPattern}
          onClose={() => setUntrackPattern(null)}
          onUntracked={() => {
            void refreshAll();
            setLocalNotice({
              text: t("lfs.manager.ruleRemovedNotice"),
              tone: "success",
            });
          }}
        />
      )}

      {renormalizePaths && (
        <RenormalizeDialog
          repoId={repoId}
          paths={renormalizePaths}
          onClose={() => setRenormalizePaths(null)}
          onDone={(msg, ok) => {
            void refreshAll();
            setLocalNotice({ text: msg, tone: ok ? "success" : "warning" });
          }}
        />
      )}

      {fetchOpen && (
        <LfsFetchDialog
          remotes={remotes}
          defaultRemote={defaultRemote}
          defaultRef={info.headBranch}
          onClose={() => setFetchOpen(false)}
          onConfirm={(remote, reference) => {
            setFetchOpen(false);
            setTab("activity");
            void runTransfer(
              t("lfs.manager.fetchActivityLabel", {
                target: `${remote}${reference ? ` · ${reference}` : ""}`,
              }),
              (id, cb) => ipc.lfsFetch(repoId, id, remote, reference, null, cb),
            );
          }}
        />
      )}

      {pullOpen && (
        <LfsPullDialog
          repoId={repoId}
          remotes={remotes}
          defaultRemote={defaultRemote}
          onClose={() => setPullOpen(false)}
          onConfirm={(remote, snapshotId) => {
            setPullOpen(false);
            setTab("activity");
            void runTransfer(
              t("lfs.manager.pullActivityLabel", { remote }),
              (id, cb) => ipc.lfsPull(repoId, id, remote, null, null, snapshotId, cb),
            );
          }}
        />
      )}
    </dialog>
  );
}
