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

  const virtualizer = useVirtualizer({
    count: filteredFiles.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: () => 40,
    overscan: 16,
  });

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
      className="m-auto w-[calc(100vw-2rem)] max-w-5xl rounded-lg border border-slate-700 bg-[var(--tine-panel)] p-0 text-slate-100 shadow-2xl backdrop:bg-black/65"
    >
      <div className="flex h-[min(86vh,720px)] max-h-[calc(100vh-2rem)] flex-col overflow-hidden">
        {/* Header */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <HardDrive size={16} className="shrink-0 text-emerald-400" />
            <h2 className="truncate text-sm font-semibold text-white">Git LFS — {info.name}</h2>
            {env?.versionRaw && (
              <span className="hidden rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 sm:inline">
                {env.major}.{env.minor}.{env.patch}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void recheckEnv()}
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
            >
              <RefreshCw size={12} className={envQuery.isFetching ? "animate-spin" : ""} />
              Re-detect
            </button>
            <button
              type="button"
              disabled={Boolean(task)}
              onClick={onClose}
              aria-label="Close Git LFS manager"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-40"
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {/* Tabs */}
        <nav className="flex shrink-0 items-center gap-1 border-b border-slate-800 bg-slate-950/50 px-3 pt-1.5">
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
                  ? "border-emerald-400 bg-[var(--tine-panel)] text-white"
                  : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {/* Active task banner */}
        {task && (
          <div className="flex shrink-0 items-center gap-3 border-b border-emerald-500/30 bg-emerald-950/25 px-4 py-2 text-xs">
            <Loader2 size={14} className="shrink-0 animate-spin text-emerald-400" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-emerald-200">{task.label}</span>
                <span className="font-mono text-[10px] text-slate-300">
                  {task.progress.percent !== null ? `${task.progress.percent}% ` : ""}
                  {formatLfsSpeed(task.progress.speedBytesPerSec) ?? ""}
                </span>
              </div>
              <p className="truncate text-[11px] text-slate-300">
                {task.stopping ? "Cancelling transfer…" : task.progress.message}
              </p>
              {task.progress.percent !== null && (
                <div className="mt-1 h-1 w-full overflow-hidden rounded bg-slate-800">
                  <div
                    className="h-full bg-emerald-400 transition-all"
                    style={{ width: `${task.progress.percent}%` }}
                  />
                </div>
              )}
            </div>
            <button
              type="button"
              disabled={task.stopping}
              onClick={() => void cancelTask()}
              className="rounded border border-rose-500/40 bg-rose-950/40 px-2.5 py-1 text-[11px] text-rose-200 hover:bg-rose-900/50 disabled:opacity-40"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Inline feedback */}
        {localNotice && (
          <div
            className={`flex shrink-0 items-center justify-between gap-2 border-b px-4 py-1.5 text-[11px] ${
              localNotice.tone === "success"
                ? "border-emerald-500/30 bg-emerald-950/25 text-emerald-200"
                : localNotice.tone === "warning"
                  ? "border-amber-500/30 bg-amber-950/25 text-amber-200"
                  : "border-rose-500/35 bg-rose-950/30 text-rose-200"
            }`}
          >
            <span className="min-w-0 flex-1 break-words">{localNotice.text}</span>
            <button
              type="button"
              onClick={() => setLocalNotice(null)}
              className="shrink-0 text-slate-300 hover:text-white"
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
                <div className="flex items-center gap-2 text-slate-400">
                  <Loader2 size={14} className="animate-spin" />
                  Inspecting Git LFS environment…
                </div>
              ) : (
                <>
                  {/* Status summary & init */}
                  <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/50 p-3.5">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2">
                        {env.installed && env.supported ? (
                          <CheckCircle2 size={16} className="text-emerald-400" />
                        ) : (
                          <AlertTriangle size={16} className="text-amber-400" />
                        )}
                        <h3 className="text-sm font-semibold text-white">
                          {!env.installed
                            ? "Git LFS is not installed"
                            : !env.supported
                              ? "Git LFS version is unsupported"
                              : env.configuredOk
                                ? "Git LFS is configured and ready"
                                : "Git LFS needs local setup"}
                        </h3>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {env.versionRaw ?? "git-lfs was not found on Git's PATH."}
                      </p>
                      {env.autoInitBlockReason && env.installed && (
                        <p className="text-[11px] text-amber-300">{env.autoInitBlockReason}</p>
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
                              ? "rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 hover:text-white"
                              : "rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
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
                          className="rounded-md border border-amber-500/40 bg-amber-950/30 px-3 py-1.5 text-xs text-amber-200 hover:bg-amber-950/50"
                        >
                          Configure Filters Only…
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Installation guidance when missing */}
                  {!env.installed && (
                    <div className="space-y-2 rounded-lg border border-amber-500/35 bg-amber-950/20 p-3.5 text-[11px]">
                      <p className="font-semibold text-amber-200">
                        Git LFS is an optional external dependency. Regular Git workflows remain
                        available without it.
                      </p>
                      <dl className="grid grid-cols-[72px_1fr] gap-y-1 text-slate-300">
                        <dt className="text-slate-400">Windows</dt>
                        <dd className="font-mono">{env.installGuidance.windows}</dd>
                        <dt className="text-slate-400">macOS</dt>
                        <dd className="font-mono">{env.installGuidance.macos}</dd>
                        <dt className="text-slate-400">Linux</dt>
                        <dd className="font-mono">{env.installGuidance.linux}</dd>
                      </dl>
                      <div className="flex items-center gap-2 pt-1">
                        <a
                          href={env.installGuidance.officialUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-sky-300 hover:text-sky-200"
                        >
                          <ExternalLink size={12} />
                          Official page ({env.installGuidance.officialUrl})
                        </a>
                        <button
                          type="button"
                          onClick={() => copyText(env.installGuidance.officialUrl, "official URL")}
                          className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-300 hover:text-white"
                        >
                          Copy URL
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Details grid */}
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                      <h4 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        Filters & Hooks
                      </h4>
                      <dl className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-1.5 text-[11px]">
                        <dt className="text-slate-500">Filter scope</dt>
                        <dd className="text-slate-200">{lfsScopeLabel(env.filterScope)}</dd>
                        <dt className="text-slate-500">Filter clean</dt>
                        <dd className="break-all font-mono text-slate-300">
                          {env.filterClean ?? "—"}
                        </dd>
                        <dt className="text-slate-500">Filter smudge</dt>
                        <dd className="break-all font-mono text-slate-300">
                          {env.filterSmudge ?? "—"}
                        </dd>
                        <dt className="text-slate-500">Hook state</dt>
                        <dd className="text-slate-200">{lfsHookStateLabel(env.hookState)}</dd>
                        <dt className="text-slate-500">pre-push path</dt>
                        <dd className="break-all font-mono text-slate-300">
                          {env.prePushHookPath ?? "—"}
                        </dd>
                      </dl>
                    </div>

                    <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                      <h4 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        Storage & Endpoint
                      </h4>
                      <dl className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-1.5 text-[11px]">
                        <dt className="text-slate-500">Endpoint</dt>
                        <dd className="break-all font-mono text-slate-200">
                          {env.defaultEndpoint?.endpointDisplay ?? "—"}
                        </dd>
                        <dt className="text-slate-500">LFS storage</dt>
                        <dd className="break-all font-mono text-slate-300">
                          {env.lfsStorageDir ?? "—"}
                          {env.customStorageConfigured && (
                            <span className="ml-1 rounded border border-sky-500/35 bg-sky-500/15 px-1 text-[9px] text-sky-200">
                              custom
                            </span>
                          )}
                        </dd>
                        <dt className="text-slate-500">Objects dir</dt>
                        <dd className="break-all font-mono text-slate-300">
                          {env.localMediaDir ?? "—"}
                        </dd>
                        <dt className="text-slate-500">Tracking rules</dt>
                        <dd className="text-slate-200">{env.hasTrackRules ? "Present" : "None"}</dd>
                        <dt className="text-slate-500">LFS pointers</dt>
                        <dd className="text-slate-200">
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
                          className="flex gap-2 rounded border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-200"
                        >
                          <Info size={13} className="mt-0.5 shrink-0" />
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
              <div className="flex min-h-0 min-w-0 flex-1 flex-col border-b border-slate-800 md:border-r md:border-b-0">
                <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-800 bg-slate-950/50 p-2">
                  <div className="relative min-w-[160px] flex-1">
                    <Search
                      size={12}
                      className="pointer-events-none absolute top-2 left-2 text-slate-500"
                    />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Filter by path or OID…"
                      className="w-full rounded border border-slate-700 bg-slate-900 py-1 pr-2 pl-7 text-[11px] text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500"
                    />
                  </div>
                  <select
                    value={filter}
                    onChange={(e) => setFilter(e.target.value as LfsFileFilter)}
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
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
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Fetch…
                  </button>
                  <button
                    type="button"
                    disabled={actionDisabled || !remotes.length || info.isBare}
                    onClick={() => setPullOpen(true)}
                    title={!env?.installed ? "Git LFS is not installed" : "Pull LFS objects"}
                    className="rounded border border-emerald-500/40 bg-emerald-950/30 px-2 py-1 text-[11px] text-emerald-200 hover:bg-emerald-950/50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Pull…
                  </button>
                </div>

                {checkedPaths.length > 0 && (
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-sky-500/30 bg-sky-950/20 px-2 py-1.5 text-[11px]">
                    <span className="text-sky-200">{checkedPaths.length} selected</span>
                    <button
                      type="button"
                      disabled={actionDisabled}
                      onClick={() => void runSelectedCheckout(checkedPaths, "localOnly")}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                    >
                      Checkout Local
                    </button>
                    <button
                      type="button"
                      disabled={actionDisabled || !remotes.length}
                      onClick={() => void runSelectedCheckout(checkedPaths, "fetchAndCheckout")}
                      className="rounded border border-emerald-500/40 bg-emerald-950/30 px-2 py-0.5 text-emerald-200 hover:bg-emerald-950/50 disabled:opacity-40"
                    >
                      Fetch & Checkout
                    </button>
                    <button
                      type="button"
                      onClick={() => setCheckedPaths([])}
                      className="ml-auto text-slate-400 hover:text-white"
                    >
                      Clear
                    </button>
                  </div>
                )}

                <div ref={listScrollRef} className="min-h-0 flex-1 overflow-y-auto">
                  {filesQuery.isLoading ? (
                    <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
                      <Loader2 size={14} className="animate-spin" />
                      Loading LFS files…
                    </div>
                  ) : filteredFiles.length === 0 ? (
                    <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-slate-500">
                      <HardDrive size={24} className="text-slate-700" />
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
                              height: `${vRow.size}px`,
                              transform: `translateY(${vRow.start}px)`,
                            }}
                            onClick={() => setSelectedPath(file.path)}
                            className={`flex cursor-pointer items-center gap-2 border-b border-slate-800/50 px-2.5 text-xs ${
                              isSelected ? "bg-emerald-500/15 text-white" : "hover:bg-slate-800/50"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => toggleChecked(file.path)}
                              className="shrink-0 accent-emerald-500"
                            />
                            <span
                              className={`shrink-0 rounded border px-1 py-0.5 font-mono text-[9px] font-bold ${meta.className}`}
                              title={file.statusReason ?? meta.label}
                            >
                              {meta.shortLabel}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-mono text-[11px]" title={file.path}>
                                {file.path}
                              </p>
                              <p className="truncate font-mono text-[9px] text-slate-500">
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
              <div className="flex w-full shrink-0 flex-col overflow-y-auto bg-slate-950/35 p-3 md:w-80">
                {!selectedPath ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-xs text-slate-500">
                    <Info size={20} className="text-slate-700" />
                    <p>Select an LFS file to inspect pointer metadata, cache state, and proxy info.</p>
                  </div>
                ) : detailQuery.isLoading ? (
                  <div className="flex items-center gap-2 py-8 text-xs text-slate-400">
                    <Loader2 size={14} className="animate-spin" />
                    Loading details…
                  </div>
                ) : !detail ? (
                  <p className="text-xs text-rose-300">Could not load file details.</p>
                ) : (
                  <div className="space-y-3 text-[11px]">
                    <div>
                      <p className="break-all font-mono text-xs font-semibold text-white">
                        {detail.entry.path}
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        <button
                          type="button"
                          onClick={() => copyText(detail.entry.path, "path")}
                          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:text-white"
                        >
                          <Copy size={10} />
                          Copy Path
                        </button>
                        {detail.entry.oid && (
                          <button
                            type="button"
                            onClick={() => copyText(detail.entry.oid!, "OID")}
                            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:text-white"
                          >
                            <Copy size={10} />
                            Copy OID
                          </button>
                        )}
                      </div>
                    </div>

                    <dl className="grid grid-cols-[90px_1fr] gap-x-2 gap-y-1">
                      <dt className="text-slate-500">Status</dt>
                      <dd className="text-slate-200">{lfsStatusMeta(detail.entry.status).label}</dd>
                      <dt className="text-slate-500">OID</dt>
                      <dd className="break-all font-mono text-[10px] text-slate-300">
                        {detail.entry.oid ?? "—"}
                      </dd>
                      <dt className="text-slate-500">Object size</dt>
                      <dd className="text-slate-200">{formatLfsBytes(detail.entry.size)}</dd>
                      <dt className="text-slate-500">Local cache</dt>
                      <dd className={detail.localCachePresent ? "text-emerald-300" : "text-amber-300"}>
                        {detail.localCachePresent
                          ? `Present (${formatLfsBytes(detail.localCacheSize)})`
                          : "Missing"}
                      </dd>
                      <dt className="text-slate-500">HEAD / Index</dt>
                      <dd className="text-slate-300">
                        {detail.headState.kind} / {detail.indexState.kind}
                      </dd>
                      <dt className="text-slate-500">Worktree</dt>
                      <dd className="text-slate-300">
                        {detail.worktreeState.kind} ({formatLfsBytes(detail.worktreeState.size)})
                      </dd>
                      <dt className="text-slate-500">Endpoint</dt>
                      <dd className="break-all font-mono text-[10px] text-slate-300">
                        {detail.endpointDisplay ?? "—"}
                      </dd>
                      <dt className="text-slate-500">Proxy</dt>
                      <dd className="text-slate-300">{detail.proxyInfo.source}</dd>
                    </dl>

                    {detail.effectiveAttributes.length > 0 && (
                      <div className="rounded border border-slate-800 bg-slate-900/50 p-2">
                        <p className="mb-1 text-[10px] font-semibold uppercase text-slate-400">
                          Effective Attributes
                        </p>
                        <div className="flex flex-wrap gap-1 font-mono text-[10px]">
                          {detail.effectiveAttributes
                            .filter((a) => a.value !== "unspecified")
                            .map((a) => (
                              <span
                                key={a.name}
                                className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-slate-300"
                              >
                                {a.name}={a.value}
                              </span>
                            ))}
                        </div>
                      </div>
                    )}

                    {detail.rawPointer && (
                      <div>
                        <p className="mb-1 text-[10px] font-semibold uppercase text-slate-400">
                          Pointer Content
                        </p>
                        <pre className="max-h-32 overflow-auto rounded border border-slate-800 bg-slate-950 p-2 font-mono text-[10px] text-sky-200">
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
                        className="inline-flex items-center justify-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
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
                        className="inline-flex items-center justify-center gap-1.5 rounded bg-emerald-500 px-2.5 py-1.5 text-[11px] font-semibold text-slate-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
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
                        className="inline-flex items-center justify-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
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
                <p className="text-[11px] text-slate-400">
                  Automatic edits apply only to root <code className="font-mono">.gitattributes</code>.
                  Subdirectory, <code className="font-mono">info/attributes</code>, and global rules
                  are shown read-only.
                </p>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={actionDisabled || info.isBare}
                    onClick={() => setTrackOpen(true)}
                    className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
                  >
                    <Plus size={13} />
                    Track Pattern…
                  </button>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/40">
                {!rulesQuery.data || rulesQuery.data.rules.length === 0 ? (
                  <div className="py-12 text-center text-xs text-slate-500">
                    No Git LFS tracking rules found in this repository.
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-800/70">
                    {rulesQuery.data.rules.map((rule) => (
                      <li
                        key={`${rule.sourcePath}:${rule.lineNumber}:${rule.rawPattern}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-xs text-white">{rule.pattern}</span>
                            {rule.lockable && (
                              <span className="rounded border border-sky-500/35 bg-sky-500/15 px-1 text-[9px] text-sky-200">
                                lockable
                              </span>
                            )}
                            {rule.isExcluded && (
                              <span className="rounded border border-amber-500/35 bg-amber-500/15 px-1 text-[9px] text-amber-200">
                                excluded
                              </span>
                            )}
                            {!rule.editable && (
                              <span
                                className="rounded border border-slate-700 bg-slate-900 px-1 text-[9px] text-slate-400"
                                title={rule.readOnlyReason ?? "Read-only"}
                              >
                                read-only
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-[10px] text-slate-500">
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
                          className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-400 hover:border-rose-500/50 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-35"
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
                <div className="flex flex-col items-center justify-center gap-2 py-12 text-slate-500">
                  <Activity size={24} className="text-slate-700" />
                  <p>No Git LFS transfers run during this dialog session.</p>
                </div>
              ) : (
                activityLog.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg border border-slate-800 bg-slate-950/50 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-white">{item.label}</span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] ${
                          item.outcome.succeeded
                            ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                            : item.outcome.partial || item.outcome.cancelled
                              ? "border-amber-500/35 bg-amber-500/15 text-amber-200"
                              : "border-rose-500/35 bg-rose-500/15 text-rose-200"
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
                    <p className="mt-1 text-[11px] text-slate-300">
                      {redactLfsDiagnostic(item.outcome.message)}
                    </p>
                    {item.outcome.perFileErrors.length > 0 && (
                      <ul className="mt-2 space-y-0.5 border-t border-slate-800 pt-1.5 text-[10px] text-rose-300">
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
