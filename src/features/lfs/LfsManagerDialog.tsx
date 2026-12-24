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
  lfsHookStateLabel,
  lfsRuleSourceLabel,
  lfsRulesQueryKey,
  lfsScopeLabel,
  lfsStatusMeta,
  redactLfsDiagnostic,
  type LfsFileFilter,
} from "@/lib/lfsModel";
import { refreshRelatedWorktrees } from "@/lib/repoRefresh";
import type {
  LfsCheckoutMode,
  LfsProgress,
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
          ? `Detected Git LFS ${fresh.major ?? "?"}.${fresh.minor ?? "?"}.${fresh.patch ?? "?"}.`
          : "Git LFS is not installed or unavailable on PATH.",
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
        message: "Preparing Git LFS operation…",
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
      setLocalNotice({ text: "No remote configured for downloading LFS objects.", tone: "error" });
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
          text: preview.blockReason ?? "Checkout cannot proceed safely.",
          tone: "error",
        });
        return;
      }
      await runTransfer(
        mode === "localOnly"
          ? `Checkout local (${paths.length})`
          : `Fetch & Checkout (${paths.length})`,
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
      .then(() => setLocalNotice({ text: `Copied ${label}.`, tone: "success" }))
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
            <h2 className="truncate text-sm font-semibold text-text-strong">Git LFS — {info.name}</h2>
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
              Re-detect
            </button>
            <button
              type="button"
              disabled={Boolean(task)}
              onClick={onClose}
              aria-label="Close Git LFS manager"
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
              ["overview", "Overview"],
              ["files", `Files (${filesQuery.data?.totalCount ?? "…"})`],
              ["rules", `Tracking Rules (${rulesQuery.data?.rules.length ?? "…"})`],
              ["activity", `Activity${task ? " •" : ""}`],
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
                {task.stopping ? "Cancelling transfer…" : task.progress.message}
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
              Cancel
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
              Dismiss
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
                  Inspecting Git LFS environment…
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
                            ? "Git LFS is not installed"
                            : !env.supported
                              ? "Git LFS version is unsupported"
                              : env.configuredOk
                                ? "Git LFS is configured and ready"
                                : "Git LFS needs local setup"}
                        </h3>
                      </div>
                      <p className="text-caption text-text-muted">
                        {env.versionRaw ?? "git-lfs was not found on Git's PATH."}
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
                          {env.configuredOk ? "Re-run Local Setup…" : "Initialize Locally…"}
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
                          Configure Filters Only…
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Installation guidance when missing */}
                  {!env.installed && (
                    <div className="space-y-2 rounded-lg border border-warning-border bg-warning-soft p-3.5 text-caption">
                      <p className="font-semibold text-warning-text">
                        Git LFS is an optional external dependency. Regular Git workflows remain
                        available without it.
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
                          Official page ({env.installGuidance.officialUrl})
                        </a>
                        <button
                          type="button"
                          onClick={() => copyText(env.installGuidance.officialUrl, "official URL")}
                          className="rounded border border-border-strong bg-control-bg px-2 py-1 text-text-secondary hover:bg-control-hover hover:text-text-strong"
                        >
                          Copy URL
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Details grid */}
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div className="space-y-2 rounded-lg border border-border bg-surface p-3">
                      <h4 className="text-caption font-semibold uppercase tracking-wide text-text-muted">
                        Filters & Hooks
                      </h4>
                      <dl className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-1.5 text-caption">
                        <dt className="text-text-faint">Filter scope</dt>
                        <dd className="text-text">{lfsScopeLabel(env.filterScope)}</dd>
                        <dt className="text-text-faint">Filter clean</dt>
                        <dd className="break-all font-mono text-text-secondary">
                          {env.filterClean ?? "—"}
                        </dd>
                        <dt className="text-text-faint">Filter smudge</dt>
                        <dd className="break-all font-mono text-text-secondary">
                          {env.filterSmudge ?? "—"}
                        </dd>
                        <dt className="text-text-faint">Hook state</dt>
                        <dd className="text-text">{lfsHookStateLabel(env.hookState)}</dd>
                        <dt className="text-text-faint">pre-push path</dt>
                        <dd className="break-all font-mono text-text-secondary">
                          {env.prePushHookPath ?? "—"}
                        </dd>
                      </dl>
                    </div>

                    <div className="space-y-2 rounded-lg border border-border bg-surface p-3">
                      <h4 className="text-caption font-semibold uppercase tracking-wide text-text-muted">
                        Storage & Endpoint
                      </h4>
                      <dl className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-1.5 text-caption">
                        <dt className="text-text-faint">Endpoint</dt>
                        <dd className="break-all font-mono text-text">
                          {env.defaultEndpoint?.endpointDisplay ?? "—"}
                        </dd>
                        <dt className="text-text-faint">LFS storage</dt>
                        <dd className="break-all font-mono text-text-secondary">
                          {env.lfsStorageDir ?? "—"}
                          {env.customStorageConfigured && (
                            <span className="ml-1 rounded border border-info-border bg-info-soft px-1 text-micro text-info-text">
                              custom
                            </span>
                          )}
                        </dd>
                        <dt className="text-text-faint">Objects dir</dt>
                        <dd className="break-all font-mono text-text-secondary">
                          {env.localMediaDir ?? "—"}
                        </dd>
                        <dt className="text-text-faint">Tracking rules</dt>
                        <dd className="text-text">{env.hasTrackRules ? "Present" : "None"}</dd>
                        <dt className="text-text-faint">LFS pointers</dt>
                        <dd className="text-text">
                          {env.hasLfsPointers ? "Detected" : "None"}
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
                      placeholder="Filter by path or OID…"
                      className="w-full rounded border border-input-border bg-input-bg py-1 pr-2 pl-7 text-caption text-text placeholder:text-text-faint outline-none focus:border-focus-ring"
                    />
                  </div>
                  <select
                    value={filter}
                    onChange={(e) => setFilter(e.target.value as LfsFileFilter)}
                    className="rounded border border-input-border bg-input-bg px-2 py-1 text-caption text-text"
                  >
                    <option value="all">All ({allFiles.length})</option>
                    <option value="checkedOut">Checked out</option>
                    <option value="pointerOnly">Pointer (cached)</option>
                    <option value="missingObject">Missing object</option>
                    <option value="modified">Modified / New</option>
                    <option value="deleted">Deleted</option>
                    <option value="invalid">Invalid / Conflict</option>
                  </select>
                  <button
                    type="button"
                    disabled={actionDisabled || !remotes.length}
                    onClick={() => setFetchOpen(true)}
                    title={!env?.installed ? "Git LFS is not installed" : "Fetch LFS objects"}
                    className="rounded border border-border-strong bg-control-bg px-2 py-1 text-caption text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Fetch…
                  </button>
                  <button
                    type="button"
                    disabled={actionDisabled || !remotes.length || info.isBare}
                    onClick={() => setPullOpen(true)}
                    title={!env?.installed ? "Git LFS is not installed" : "Pull LFS objects"}
                    className="rounded border border-accent-border bg-accent-soft px-2 py-1 text-caption text-accent-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Pull…
                  </button>
                </div>

                {checkedPaths.length > 0 && (
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-info-border bg-info-soft px-2 py-1.5 text-caption">
                    <span className="text-info-text">{checkedPaths.length} selected</span>
                    <button
                      type="button"
                      disabled={actionDisabled}
                      onClick={() => void runSelectedCheckout(checkedPaths, "localOnly")}
                      className="rounded border border-border-strong bg-control-bg px-2 py-0.5 text-text hover:bg-control-hover disabled:opacity-40"
                    >
                      Checkout Local
                    </button>
                    <button
                      type="button"
                      disabled={actionDisabled || !remotes.length}
                      onClick={() => void runSelectedCheckout(checkedPaths, "fetchAndCheckout")}
                      className="rounded border border-accent-border bg-accent-soft px-2 py-0.5 text-accent-text hover:bg-hover disabled:opacity-40"
                    >
                      Fetch & Checkout
                    </button>
                    <button
                      type="button"
                      onClick={() => setCheckedPaths([])}
                      className="ml-auto text-text-muted hover:text-text-strong"
                    >
                      Clear
                    </button>
                  </div>
                )}

                <div ref={listScrollRef} className="min-h-0 flex-1 overflow-y-auto">
                  {filesQuery.isLoading ? (
                    <div className="flex items-center justify-center gap-2 py-12 text-xs text-text-muted">
                      <Loader2 size={14} className="animate-spin text-accent-icon" />
                      Loading LFS files…
                    </div>
                  ) : filteredFiles.length === 0 ? (
                    <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-text-faint">
                      <HardDrive size={24} className="text-text-disabled" />
                      <p>
                        {allFiles.length === 0
                          ? "No Git LFS files found in this repository."
                          : "No LFS files match the current search or filter."}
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
                              title={file.statusReason ?? meta.label}
                            >
                              {meta.shortLabel}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-mono text-caption" title={file.path}>
                                {file.path}
                              </p>
                              <p className="truncate font-mono text-micro text-text-faint">
                                {formatShortLfsOid(file.oid)} · {formatLfsBytes(file.size)}
                                {file.downloaded === true
                                  ? " · cached"
                                  : file.downloaded === false
                                    ? " · not cached"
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
                    <p>Select an LFS file to inspect pointer metadata, cache state, and proxy info.</p>
                  </div>
                ) : detailQuery.isLoading ? (
                  <div className="flex items-center gap-2 py-8 text-xs text-text-muted">
                    <Loader2 size={14} className="animate-spin text-accent-icon" />
                    Loading details…
                  </div>
                ) : !detail ? (
                  <p className="text-xs text-danger-text">Could not load file details.</p>
                ) : (
                  <div className="space-y-3 text-caption">
                    <div>
                      <p className="break-all font-mono text-xs font-semibold text-text-strong">
                        {detail.entry.path}
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        <button
                          type="button"
                          onClick={() => copyText(detail.entry.path, "path")}
                          className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-1.5 py-0.5 text-micro text-text-secondary hover:bg-control-hover hover:text-text-strong"
                        >
                          <Copy size={10} />
                          Copy Path
                        </button>
                        {detail.entry.oid && (
                          <button
                            type="button"
                            onClick={() => copyText(detail.entry.oid!, "OID")}
                            className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-1.5 py-0.5 text-micro text-text-secondary hover:bg-control-hover hover:text-text-strong"
                          >
                            <Copy size={10} />
                            Copy OID
                          </button>
                        )}
                      </div>
                    </div>

                    <dl className="grid grid-cols-[90px_1fr] gap-x-2 gap-y-1">
                      <dt className="text-text-faint">Status</dt>
                      <dd className="text-text">{lfsStatusMeta(detail.entry.status).label}</dd>
                      <dt className="text-text-faint">OID</dt>
                      <dd className="break-all font-mono text-micro text-text-secondary">
                        {detail.entry.oid ?? "—"}
                      </dd>
                      <dt className="text-text-faint">Object size</dt>
                      <dd className="text-text">{formatLfsBytes(detail.entry.size)}</dd>
                      <dt className="text-text-faint">Local cache</dt>
                      <dd className={detail.localCachePresent ? "text-success-text" : "text-warning-text"}>
                        {detail.localCachePresent
                          ? `Present (${formatLfsBytes(detail.localCacheSize)})`
                          : "Missing"}
                      </dd>
                      <dt className="text-text-faint">HEAD / Index</dt>
                      <dd className="text-text-secondary">
                        {detail.headState.kind} / {detail.indexState.kind}
                      </dd>
                      <dt className="text-text-faint">Worktree</dt>
                      <dd className="text-text-secondary">
                        {detail.worktreeState.kind} ({formatLfsBytes(detail.worktreeState.size)})
                      </dd>
                      <dt className="text-text-faint">Endpoint</dt>
                      <dd className="break-all font-mono text-micro text-text-secondary">
                        {detail.endpointDisplay ?? "—"}
                      </dd>
                      <dt className="text-text-faint">Proxy</dt>
                      <dd className="text-text-secondary">{detail.proxyInfo.source}</dd>
                    </dl>

                    {detail.effectiveAttributes.length > 0 && (
                      <div className="rounded border border-border bg-surface p-2">
                        <p className="mb-1 text-micro font-semibold uppercase text-text-muted">
                          Effective Attributes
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
                          Pointer Content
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
                          (!detail.localCachePresent ? "Object missing from local cache" : "")
                        }
                        onClick={() => void runSelectedCheckout([detail.entry.path], "localOnly")}
                        className="inline-flex items-center justify-center gap-1.5 rounded border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <FolderOpen size={12} />
                        Checkout Local Object
                      </button>
                      <button
                        type="button"
                        disabled={
                          !detail.entry.canCheckout || !defaultRemote || Boolean(task)
                        }
                        title={
                          detail.entry.checkoutDisabledReason ??
                          (!defaultRemote ? "No remote configured" : "")
                        }
                        onClick={() =>
                          void runSelectedCheckout([detail.entry.path], "fetchAndCheckout")
                        }
                        className="inline-flex items-center justify-center gap-1.5 rounded bg-accent px-2.5 py-1.5 text-caption font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
                      >
                        <Download size={12} />
                        Fetch & Checkout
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
                        Locate in Local Changes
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
                  Automatic edits apply only to root <code className="font-mono">.gitattributes</code>.
                  Subdirectory, <code className="font-mono">info/attributes</code>, and global rules
                  are shown read-only.
                </p>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={actionDisabled || info.isBare}
                    onClick={() => setTrackOpen(true)}
                    className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
                  >
                    <Plus size={13} />
                    Track Pattern…
                  </button>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-surface">
                {!rulesQuery.data || rulesQuery.data.rules.length === 0 ? (
                  <div className="py-12 text-center text-xs text-text-faint">
                    No Git LFS tracking rules found in this repository.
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
                                lockable
                              </span>
                            )}
                            {rule.isExcluded && (
                              <span className="rounded border border-warning-border bg-warning-soft px-1 text-micro text-warning-text">
                                excluded
                              </span>
                            )}
                            {!rule.editable && (
                              <span
                                className="rounded border border-border-strong bg-surface-subtle px-1 text-micro text-text-muted"
                                title={rule.readOnlyReason ?? "Read-only"}
                              >
                                read-only
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-micro text-text-faint">
                            {lfsRuleSourceLabel(rule.source)} · {rule.sourcePath}:{rule.lineNumber}
                            {rule.parseError ? ` · Error: ${rule.parseError}` : ""}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={!rule.editable || actionDisabled || rule.isExcluded}
                          title={
                            rule.readOnlyReason ??
                            (!env?.installed ? "Git LFS is not installed" : "Remove tracking rule")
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
                  <p>No Git LFS transfers run during this dialog session.</p>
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
                          ? "Succeeded"
                          : item.outcome.cancelled
                            ? "Cancelled"
                            : item.outcome.partial
                              ? "Partial"
                              : "Failed"}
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
                  ? `Rule added. ${affected.length} existing tracked file(s) can now be renormalized.`
                  : "Git LFS tracking rule added to .gitattributes.",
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
              text: "Removed Git LFS tracking rule from root .gitattributes.",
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
            void runTransfer(`Fetch (${remote}${reference ? ` · ${reference}` : ""})`, (id, cb) =>
              ipc.lfsFetch(repoId, id, remote, reference, null, cb),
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
            void runTransfer(`Pull (${remote})`, (id, cb) =>
              ipc.lfsPull(repoId, id, remote, null, null, snapshotId, cb),
            );
          }}
        />
      )}
    </dialog>
  );
}
