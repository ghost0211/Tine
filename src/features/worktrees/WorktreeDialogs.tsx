import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  FolderOpen,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import type {
  RefInfo,
  WorktreeActionResult,
  WorktreeCreateMode,
  WorktreeCreatePreview,
  WorktreeDetail,
  WorktreeEntry,
  WorktreePrunePreview,
  WorktreePruneResult,
} from "@/lib/types";
import {
  formatWorktreeOid,
  validateCreateWorktreeClient,
  worktreeMoveDestination,
} from "@/lib/worktreeModel";
import { useRepoConfigStore } from "@/stores/repoConfigStore";

const fieldClass =
  "mt-1 block w-full rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 font-mono text-xs text-text placeholder:text-text-faint outline-none focus:border-focus-ring disabled:opacity-50";

function ModalFrame({
  title,
  subtitle,
  busy,
  onClose,
  footer,
  widthClass = "w-[min(560px,calc(100vw-2rem))]",
  children,
}: {
  title: string;
  subtitle?: string;
  busy?: boolean;
  onClose: () => void;
  footer: React.ReactNode;
  widthClass?: string;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
      className={`m-auto ${widthClass} overflow-hidden rounded-xl border border-border-strong bg-panel p-0 text-xs text-text shadow-2xl`}
    >
      <div className="flex max-h-[calc(100vh-2rem)] flex-col overflow-hidden">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-sm font-semibold text-text-strong">
              {title}
            </h2>
            {subtitle && (
              <p
                className="mt-0.5 truncate font-mono text-caption text-text-muted"
                title={subtitle}
              >
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label={t("common.closeDialog")}
            onClick={onClose}
            className="shrink-0 rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">{children}</div>
        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-4 py-2.5">
          {footer}
        </footer>
      </div>
    </dialog>
  );
}

async function syncBackendConfig() {
  try {
    const latest = await ipc.getRepoConfig();
    useRepoConfigStore.getState().setConfig(() => latest);
  } catch {
    // Non-fatal: backend already persisted authoritative config or reported a warning.
  }
}

export interface CreateWorktreeInitial {
  mode?: WorktreeCreateMode;
  branchName?: string;
  startPoint?: string;
}

export function CreateWorktreeDialog({
  repoId,
  refs,
  worktrees,
  initial,
  onClose,
  onCreated,
}: {
  repoId: string;
  refs: RefInfo[];
  worktrees: WorktreeEntry[];
  initial?: CreateWorktreeInitial;
  onClose: () => void;
  onCreated: (result: WorktreeActionResult, openAfterCreate: boolean) => void;
}) {
  const { t } = useI18n();
  const localBranches = useMemo(
    () => refs.filter((r) => r.kind === "localBranch").map((r) => r.name),
    [refs],
  );
  const remoteBranches = useMemo(
    () => refs.filter((r) => r.kind === "remoteBranch").map((r) => r.name),
    [refs],
  );
  const tags = useMemo(
    () => refs.filter((r) => r.kind === "tag").map((r) => r.name),
    [refs],
  );

  const defaultExisting = useMemo(() => {
    const occupied = new Set(worktrees.map((w) => w.headBranch).filter(Boolean));
    return localBranches.find((b) => !occupied.has(b)) ?? localBranches[0] ?? "";
  }, [localBranches, worktrees]);

  const [mode, setMode] = useState<WorktreeCreateMode>(
    initial?.mode ?? "newBranch",
  );
  const [branchName, setBranchName] = useState(
    initial?.branchName ??
      (initial?.mode === "existingBranch"
        ? defaultExisting
        : initial?.mode === "trackRemoteBranch" && initial?.startPoint
          ? initial.startPoint.split("/").slice(1).join("/")
          : ""),
  );
  const [startPoint, setStartPoint] = useState(initial?.startPoint ?? "HEAD");
  const [targetPath, setTargetPath] = useState("");
  const [pathTouched, setPathTouched] = useState(false);
  const [interacted, setInteracted] = useState(false);
  const [openAfterCreate, setOpenAfterCreate] = useState(true);
  const [preview, setPreview] = useState<WorktreeCreatePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const previewSeqRef = useRef(0);
  const [previewRevision, setPreviewRevision] = useState(0);

  // Suggest a path when the user changes branch/start-point before editing target manually.
  const suggestSource =
    mode === "detached"
      ? startPoint.trim().slice(0, 12) || "detached"
      : branchName.trim() || (mode === "trackRemoteBranch" ? startPoint.trim() : "");

  useEffect(() => {
    if (pathTouched || !suggestSource || !ipc.isDesktop()) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void ipc
        .suggestWorktreePath(repoId, suggestSource)
        .then((suggested) => {
          if (!cancelled) setTargetPath(suggested);
        })
        .catch(() => {});
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pathTouched, repoId, suggestSource]);

  // Debounced backend validation & OID resolution preview.
  useEffect(() => {
    const seq = ++previewSeqRef.current;
    setPreview(null);
    if (!ipc.isDesktop() || !targetPath.trim()) {
      setPreviewLoading(false);
      return;
    }
    setPreviewLoading(true);
    const timer = window.setTimeout(() => {
      void ipc
        .previewCreateWorktree(repoId, {
          mode,
          targetPath: targetPath.trim(),
          branchName: mode === "detached" ? null : branchName.trim() || null,
          startPoint: mode === "existingBranch" ? null : startPoint.trim() || null,
        })
        .then((res) => {
          if (previewSeqRef.current === seq) setPreview(res);
        })
        .catch((err) => {
          if (previewSeqRef.current === seq) setError(normalizeAppError(err).message);
        })
        .finally(() => {
          if (previewSeqRef.current === seq) setPreviewLoading(false);
        });
    }, 240);
    return () => window.clearTimeout(timer);
  }, [branchName, mode, repoId, startPoint, targetPath, previewRevision]);

  const clientErrors = useMemo(
    () =>
      validateCreateWorktreeClient(
        { mode, targetPath, branchName, startPoint },
        localBranches,
        worktrees,
      ),
    [branchName, localBranches, mode, startPoint, targetPath, worktrees],
  );

  const displayErrors =
    !interacted && !branchName.trim() && !targetPath.trim()
      ? []
      : preview && !previewLoading
        ? preview.errors
        : clientErrors;
  const canSubmit =
    !busy &&
    !previewLoading &&
    targetPath.trim().length > 0 &&
    clientErrors.length === 0 &&
    preview?.valid === true;

  const browse = async () => {
    try {
      const selected = await ipc.pickDirectory({ title: t("worktrees.create.chooseDirTitle") });
      if (selected) {
        setPathTouched(true);
        setTargetPath(selected);
      }
    } catch (err) {
      setError(normalizeAppError(err).message);
    }
  };

  const applySuggested = async () => {
    const key = suggestSource || "worktree";
    try {
      const suggested = await ipc.suggestWorktreePath(repoId, key);
      setPathTouched(false);
      setTargetPath(suggested);
    } catch (err) {
      setError(normalizeAppError(err).message);
    }
  };

  const handleModeChange = (nextMode: WorktreeCreateMode) => {
    setMode(nextMode);
    setError(null);
    if (nextMode === "existingBranch") {
      setBranchName(defaultExisting);
    } else if (nextMode === "trackRemoteBranch") {
      const upstream = remoteBranches[0] ?? "";
      setStartPoint(upstream);
      setBranchName(upstream.includes("/") ? upstream.split("/").slice(1).join("/") : "");
    } else if (nextMode === "detached") {
      if (!startPoint.trim()) setStartPoint("HEAD");
      setBranchName("");
    } else if (nextMode === "newBranch") {
      if (!startPoint.trim()) setStartPoint("HEAD");
    }
  };

  const submit = async () => {
    if (!canSubmit || !preview) return;
    const id = `wt-create-${Date.now()}`;
    setBusy(true);
    setStopping(false);
    setTaskId(id);
    setError(null);
    try {
      const res = await ipc.createWorktree(
        repoId,
        {
          mode,
          targetPath: targetPath.trim(),
          branchName: mode === "detached" ? null : branchName.trim() || null,
          startPoint: mode === "existingBranch" ? null : startPoint.trim() || null,
        },
        preview,
        id,
      );
      onCreated(res, openAfterCreate);
    } catch (err) {
      setPreviewRevision((revision) => revision + 1);
      setError(normalizeAppError(err).message);
    } finally {
      setBusy(false);
      setTaskId(null);
      setStopping(false);
    }
  };

  const cancelCreate = () => {
    if (!taskId) return;
    setStopping(true);
    void ipc.cancelWorktreeTask(repoId, taskId).catch(() => {});
  };

  return (
    <ModalFrame
      title={t("worktrees.dialog.createTitle")}
      subtitle={t("worktrees.create.subtitle")}
      busy={busy}
      onClose={onClose}
      widthClass="w-[min(580px,calc(100vw-2rem))]"
      footer={
        <>
          {busy && taskId ? (
            <button
              type="button"
              disabled={stopping}
              onClick={cancelCreate}
              className="mr-auto rounded-md border border-warning-border bg-warning-soft px-3 py-1.5 text-xs text-warning-text hover:bg-hover disabled:opacity-50"
            >
              {stopping ? t("common.cancelling") : t("worktrees.create.cancelOperation")}
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-text-secondary hover:bg-hover hover:text-text-strong disabled:opacity-40"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => void submit()}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t("worktrees.dialog.createTitle")}
          </button>
        </>
      }
    >
      {/* Mode selector */}
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {(
          [
            { id: "newBranch", label: t("worktrees.create.tabNewBranch") },
            { id: "existingBranch", label: t("worktrees.create.tabExistingBranch") },
            { id: "trackRemoteBranch", label: t("worktrees.create.tabTrackRemote") },
            { id: "detached", label: t("worktrees.create.tabDetached") },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            disabled={busy}
            onClick={() => handleModeChange(tab.id)}
            className={`rounded-md border px-2 py-1.5 text-caption font-medium transition ${
              mode === tab.id
                ? "border-selected-border bg-selected text-accent-text"
                : "border-border bg-surface text-text-muted hover:border-border-strong hover:text-text"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Mode-specific fields */}
      {mode === "existingBranch" && (
        <label className="block">
          <span className="text-caption font-medium text-text-secondary">
            {t("worktrees.create.localBranch")}
          </span>
          <select
            disabled={busy}
            value={branchName}
            onChange={(e) => setBranchName(e.target.value)}
            className={fieldClass}
          >
            <option value="">{t("worktrees.create.selectLocalBranch")}</option>
            {localBranches.map((branch) => {
              const occ = worktrees.find((w) => w.headBranch === branch && !w.isCorrupt);
              return (
                <option key={branch} value={branch} disabled={Boolean(occ)}>
                  {branch}
                  {occ ? t("worktrees.create.checkedOutAt", { path: occ.path }) : ""}
                </option>
              );
            })}
          </select>
        </label>
      )}

      {mode === "newBranch" && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label className="block">
            <span className="text-caption font-medium text-text-secondary">
              {t("worktrees.create.newBranchName")}
            </span>
            <input
              type="text"
              disabled={busy}
              value={branchName}
              onChange={(e) => {
                setInteracted(true);
                setBranchName(e.target.value);
              }}
              placeholder={t("worktrees.create.newBranchPlaceholder")}
              spellCheck={false}
              autoComplete="off"
              className={fieldClass}
            />
          </label>
          <label className="block">
            <span className="text-caption font-medium text-text-secondary">
              {t("worktrees.create.startPoint")}
            </span>
            <input
              type="text"
              list="tine-wt-startpoints"
              disabled={busy}
              value={startPoint}
              onChange={(e) => setStartPoint(e.target.value)}
              placeholder={t("worktrees.create.startPointPlaceholder")}
              spellCheck={false}
              autoComplete="off"
              className={fieldClass}
            />
          </label>
        </div>
      )}

      {mode === "trackRemoteBranch" && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label className="block">
            <span className="text-caption font-medium text-text-secondary">
              {t("worktrees.create.remoteTrackingBranch")}
            </span>
            <select
              disabled={busy}
              value={startPoint}
              onChange={(e) => {
                const next = e.target.value;
                setStartPoint(next);
                if (next.includes("/")) {
                  setBranchName(next.split("/").slice(1).join("/"));
                }
              }}
              className={fieldClass}
            >
              <option value="">{t("worktrees.create.selectRemoteBranch")}</option>
              {remoteBranches.map((rb) => (
                <option key={rb} value={rb}>
                  {rb}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-caption font-medium text-text-secondary">
              {t("worktrees.create.localBranchName")}
            </span>
            <input
              type="text"
              disabled={busy}
              value={branchName}
              onChange={(e) => setBranchName(e.target.value)}
              placeholder={t("worktrees.create.localBranchPlaceholder")}
              spellCheck={false}
              autoComplete="off"
              className={fieldClass}
            />
          </label>
        </div>
      )}

      {mode === "detached" && (
        <label className="block">
          <span className="text-caption font-medium text-text-secondary">
            {t("worktrees.create.startRefLabel")}
          </span>
          <input
            type="text"
            list="tine-wt-startpoints"
            disabled={busy}
            value={startPoint}
            onChange={(e) => setStartPoint(e.target.value)}
            placeholder={t("worktrees.create.startRefPlaceholder")}
            spellCheck={false}
            autoComplete="off"
            className={fieldClass}
          />
        </label>
      )}

      <datalist id="tine-wt-startpoints">
        <option value="HEAD" />
        {localBranches.map((b) => (
          <option key={`l-${b}`} value={b} />
        ))}
        {remoteBranches.map((r) => (
          <option key={`r-${r}`} value={r} />
        ))}
        {tags.map((tItem) => (
          <option key={`t-${tItem}`} value={tItem} />
        ))}
      </datalist>

      {/* Target directory */}
      <div>
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="wt-target-path" className="text-caption font-medium text-text-secondary">
            {t("worktrees.create.targetDirLabel")}
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => void applySuggested()}
            className="text-micro text-info-text hover:underline disabled:opacity-40"
          >
            {t("worktrees.create.suggestPath")}
          </button>
        </div>
        <div className="mt-1 flex gap-1.5">
          <input
            id="wt-target-path"
            type="text"
            disabled={busy}
            value={targetPath}
            onChange={(e) => {
              setInteracted(true);
              setPathTouched(true);
              setTargetPath(e.target.value);
            }}
            placeholder={t("worktrees.create.targetDirPlaceholder")}
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 flex-1 rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 font-mono text-xs text-text placeholder:text-text-faint outline-none focus:border-focus-ring disabled:opacity-50"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void browse()}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-xs text-text hover:bg-control-hover disabled:opacity-40"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            {t("common.browse")}
          </button>
        </div>
      </div>

      {/* Preview */}
      <div className="rounded-md border border-border bg-surface p-2.5 text-caption">
        <div className="mb-1 flex items-center justify-between">
          <span className="font-semibold tracking-wide text-text-secondary uppercase">
            {t("worktrees.create.previewHeading")}
          </span>
          {previewLoading && <Loader2 className="h-3 w-3 animate-spin text-accent-icon" />}
        </div>
        <dl className="space-y-1 text-text-secondary">
          <div className="flex gap-2">
            <dt className="w-24 shrink-0 text-text-faint">{t("worktrees.create.previewPath")}</dt>
            <dd className="min-w-0 break-all font-mono">
              {preview?.resolvedPath || targetPath.trim() || "—"}
            </dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-24 shrink-0 text-text-faint">{t("worktrees.create.previewBranch")}</dt>
            <dd className="min-w-0 break-all font-mono">
              {mode === "detached"
                ? t("worktrees.create.previewDetached")
                : preview?.branchName || branchName.trim() || "—"}
            </dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-24 shrink-0 text-text-faint">
              {t("worktrees.create.previewStartCommit")}
            </dt>
            <dd className="min-w-0 break-words font-mono">
              {preview?.resolvedStartShortOid
                ? `${preview.resolvedStartShortOid}${preview.resolvedStartSubject ? ` · ${preview.resolvedStartSubject}` : ""}`
                : "—"}
            </dd>
          </div>
          {preview?.resolvedUpstream && (
            <div className="flex gap-2">
              <dt className="w-24 shrink-0 text-text-faint">
                {t("worktrees.create.previewUpstream")}
              </dt>
              <dd className="min-w-0 break-all font-mono">{preview.resolvedUpstream}</dd>
            </div>
          )}
        </dl>
      </div>

      {preview && preview.warnings.length > 0 && (
        <div className="space-y-1 rounded-md border border-warning-border bg-warning-soft p-2.5 text-caption text-warning-text">
          {preview.warnings.map((w) => (
            <div key={w} className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
              <span className="break-words">{w}</span>
            </div>
          ))}
        </div>
      )}

      {displayErrors.length > 0 && (
        <div className="space-y-1 rounded-md border border-danger-border bg-danger-soft p-2.5 text-caption text-danger-text">
          {displayErrors.map((msg) => (
            <div key={msg} className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
              <span className="break-words">{msg}</span>
            </div>
          ))}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-danger-border bg-danger-soft p-2.5 text-caption text-danger-text"
        >
          <p className="font-semibold">{t("worktrees.create.failedTitle")}</p>
          <p className="mt-1 break-words">{error}</p>
        </div>
      )}

      <label className="flex items-center gap-2 text-caption text-text-secondary">
        <input
          type="checkbox"
          disabled={busy}
          checked={openAfterCreate}
          onChange={(e) => setOpenAfterCreate(e.target.checked)}
          className="accent-accent"
        />
        {t("worktrees.create.openAfterCreate")}
      </label>
      <p className="text-micro text-text-faint">
        {t("worktrees.create.safetyNote")}
      </p>
    </ModalFrame>
  );
}

export function LockWorktreeDialog({
  repoId,
  detail,
  onClose,
  onCompleted,
}: {
  repoId: string;
  detail: WorktreeDetail;
  onClose: () => void;
  onCompleted: (result: WorktreeActionResult) => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await ipc.lockWorktree(
        repoId,
        detail.entry.path,
        reason.trim() || null,
        detail.snapshot,
      );
      onCompleted(res);
    } catch (err) {
      setError(normalizeAppError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title={t("worktrees.dialog.lockTitle")}
      subtitle={detail.entry.path}
      busy={busy}
      onClose={onClose}
      widthClass="w-[min(460px,calc(100vw-2rem))]"
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-text-secondary hover:bg-hover hover:text-text-strong disabled:opacity-40"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void submit()}
            className="inline-flex items-center gap-1.5 rounded-md border border-warning-border bg-warning-soft px-3 py-1.5 text-xs font-semibold text-warning-text hover:bg-hover disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Lock className="h-3.5 w-3.5" />}
            {t("worktrees.dialog.lockTitle")}
          </button>
        </>
      }
    >
      <p className="text-caption leading-5 text-text-secondary">
        {t("worktrees.lock.description")}
      </p>
      <label className="block">
        <span className="text-caption font-medium text-text-secondary">
          {t("worktrees.lock.reasonLabel")}
        </span>
        <input
          type="text"
          disabled={busy}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={t("worktrees.lock.reasonPlaceholder")}
          maxLength={512}
          className={fieldClass}
        />
      </label>
      {error && (
        <div role="alert" className="rounded-md border border-danger-border bg-danger-soft p-2.5 text-caption text-danger-text break-words">
          {error}
        </div>
      )}
    </ModalFrame>
  );
}

export function UnlockWorktreeDialog({
  repoId,
  detail,
  onClose,
  onCompleted,
}: {
  repoId: string;
  detail: WorktreeDetail;
  onClose: () => void;
  onCompleted: (result: WorktreeActionResult) => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await ipc.unlockWorktree(repoId, detail.entry.path, detail.snapshot);
      onCompleted(res);
    } catch (err) {
      setError(normalizeAppError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title={t("worktrees.dialog.unlockTitle")}
      subtitle={detail.entry.path}
      busy={busy}
      onClose={onClose}
      widthClass="w-[min(460px,calc(100vw-2rem))]"
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-text-secondary hover:bg-hover hover:text-text-strong disabled:opacity-40"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void submit()}
            className="inline-flex items-center gap-1.5 rounded-md border border-warning-border bg-warning-soft px-3 py-1.5 text-xs font-semibold text-warning-text hover:bg-hover disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Unlock className="h-3.5 w-3.5" />}
            {t("worktrees.dialog.unlockTitle")}
          </button>
        </>
      }
    >
      <p className="text-caption leading-5 text-text-secondary">
        {t("worktrees.unlock.description")}
      </p>
      <div className="rounded-md border border-border bg-surface p-2.5 text-caption">
        <span className="text-text-muted">{t("worktrees.unlock.currentReason")}</span>
        <span className="break-words text-text-strong">
          {detail.entry.lockReason ?? t("worktrees.unlock.noneRecorded")}
        </span>
      </div>
      {error && (
        <div role="alert" className="rounded-md border border-danger-border bg-danger-soft p-2.5 text-caption text-danger-text break-words">
          {error}
        </div>
      )}
    </ModalFrame>
  );
}

export function MoveWorktreeDialog({
  repoId,
  detail,
  onClose,
  onCompleted,
}: {
  repoId: string;
  detail: WorktreeDetail;
  onClose: () => void;
  onCompleted: (result: WorktreeActionResult) => void;
}) {
  const { t } = useI18n();
  const [targetPath, setTargetPath] = useState(`${detail.entry.path}-moved`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [partialResult, setPartialResult] = useState<WorktreeActionResult | null>(null);

  const browse = async () => {
    try {
      const selected = await ipc.pickDirectory({ title: t("worktrees.move.chooseParentTitle") });
      if (selected) setTargetPath(worktreeMoveDestination(selected, detail.entry.path));
    } catch (err) {
      setError(normalizeAppError(err).message);
    }
  };

  const submit = async () => {
    if (!targetPath.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await ipc.moveWorktree(
        repoId,
        detail.entry.path,
        targetPath.trim(),
        detail.snapshot,
      );
      await syncBackendConfig();
      if (res.configMigrationFailed) {
        setPartialResult(res);
      } else {
        onCompleted(res);
      }
    } catch (err) {
      setError(normalizeAppError(err).message);
    } finally {
      setBusy(false);
    }
  };

  if (partialResult) {
    return (
      <ModalFrame
        title={t("worktrees.move.configNoticeTitle")}
        subtitle={partialResult.newPath ?? partialResult.path}
        onClose={() => onCompleted(partialResult)}
        widthClass="w-[min(520px,calc(100vw-2rem))]"
        footer={
          <button
            type="button"
            onClick={() => onCompleted(partialResult)}
            className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover"
          >
            {t("common.done")}
          </button>
        }
      >
        <div className="rounded-md border border-warning-border bg-warning-soft p-3 text-caption text-warning-text">
          <p className="font-semibold">
            {t("worktrees.move.configNoticeHeading")}
          </p>
          <p className="mt-1 break-words">{partialResult.message}</p>
          {partialResult.configMigrationError && (
            <p className="mt-1 break-words font-mono text-micro opacity-85">
              {partialResult.configMigrationError}
            </p>
          )}
          <p className="mt-2 opacity-90">
            {t("worktrees.move.configNoticeHint")}
          </p>
        </div>
      </ModalFrame>
    );
  }

  return (
    <ModalFrame
      title={t("worktrees.dialog.moveTitle")}
      subtitle={detail.entry.path}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-text-secondary hover:bg-hover hover:text-text-strong disabled:opacity-40"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={busy || !targetPath.trim() || detail.moveBlockers.length > 0}
            onClick={() => void submit()}
            className="inline-flex items-center gap-1.5 rounded-md border border-info-border bg-info-soft px-3 py-1.5 text-xs font-semibold text-info-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ArrowRightLeft className="h-3.5 w-3.5" />
            )}
            {t("worktrees.dialog.moveTitle")}
          </button>
        </>
      }
    >
      <div className="space-y-2 text-caption">
        <div className="rounded-md border border-border bg-surface p-2.5">
          <p className="text-micro font-medium text-text-muted uppercase">
            {t("worktrees.move.currentPath")}
          </p>
          <p className="mt-0.5 break-all font-mono text-text-strong">{detail.entry.path}</p>
        </div>
        <div>
          <label htmlFor="wt-move-target" className="text-caption font-medium text-text-secondary">
            {t("worktrees.move.newDestPath")}
          </label>
          <div className="mt-1 flex gap-1.5">
            <input
              id="wt-move-target"
              type="text"
              disabled={busy}
              value={targetPath}
              onChange={(e) => setTargetPath(e.target.value)}
              spellCheck={false}
              className="min-w-0 flex-1 rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-focus-ring disabled:opacity-50"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void browse()}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-xs text-text hover:bg-control-hover"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {t("common.browse")}
            </button>
          </div>
        </div>
        <p className="leading-5 text-text-muted">{t("worktrees.move.hint")}</p>
        {detail.moveBlockers.length > 0 && (
          <div className="rounded-md border border-danger-border bg-danger-soft p-2.5 text-danger-text">
            {detail.moveBlockers.join(" ")}
          </div>
        )}
        {error && (
          <div role="alert" className="rounded-md border border-danger-border bg-danger-soft p-2.5 text-danger-text break-words">
            {error}
          </div>
        )}
      </div>
    </ModalFrame>
  );
}

export function RemoveWorktreeDialog({
  repoId,
  detail,
  onClose,
  onCompleted,
}: {
  repoId: string;
  detail: WorktreeDetail;
  onClose: () => void;
  onCompleted: (result: WorktreeActionResult) => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (detail.removalBlockers.length > 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await ipc.removeWorktree(repoId, detail.entry.path, detail.snapshot);
      await syncBackendConfig();
      onCompleted(res);
    } catch (err) {
      setError(normalizeAppError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const blocked = detail.removalBlockers.length > 0;

  return (
    <ModalFrame
      title={t("worktrees.dialog.removeTitle")}
      subtitle={t("worktrees.remove.subtitle")}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-text-secondary hover:bg-hover hover:text-text-strong disabled:opacity-40"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={busy || blocked}
            onClick={() => void submit()}
            className="inline-flex items-center gap-1.5 rounded-md bg-danger-solid px-3 py-1.5 text-xs font-semibold text-danger-fg hover:bg-danger-solid-hover disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            {t("worktrees.dialog.removeTitle")}
          </button>
        </>
      }
    >
      <div className="space-y-2.5 text-caption">
        <div className="rounded-md border border-border bg-surface p-2.5 space-y-1">
          <div>
            <span className="text-text-muted">{t("worktrees.remove.pathLabel")}</span>
            <span className="break-all font-mono text-text-strong">{detail.entry.path}</span>
          </div>
          <div>
            <span className="text-text-muted">{t("worktrees.remove.branchHeadLabel")}</span>
            <span className="break-all font-mono text-text-strong">
              {detail.entry.headBranch ??
                (detail.entry.isDetached
                  ? t("worktrees.detail.detachedAt", {
                      oid: detail.entry.headOid
                        ? formatWorktreeOid(detail.entry.headOid)
                        : t("common.none"),
                    })
                  : t("worktrees.badge.unborn"))}
            </span>
          </div>
          {detail.entry.headOid && (
            <div>
              <span className="text-text-muted">{t("worktrees.remove.commitShaLabel")}</span>
              <span className="break-all font-mono text-text">{detail.entry.headOid}</span>
            </div>
          )}
        </div>

        <div className="rounded-md border border-warning-border bg-warning-soft p-2.5 text-warning-text space-y-1">
          <p className="font-medium">{t("worktrees.remove.whatWillChange")}</p>
          <ul className="list-disc space-y-0.5 pl-4 opacity-90">
            <li>{t("worktrees.remove.bulletDelete")}</li>
            <li>
              {detail.entry.headBranch
                ? t("worktrees.remove.bulletKeepBranch", { branch: detail.entry.headBranch })
                : t("worktrees.remove.bulletKeepHistory")}
            </li>
            <li>{t("worktrees.remove.bulletProtect")}</li>
          </ul>
        </div>

        {blocked && (
          <div className="rounded-md border border-danger-border bg-danger-soft p-2.5 text-danger-text space-y-1">
            <p className="flex items-center gap-1.5 font-semibold">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              {t("worktrees.remove.blockedHeading")}
            </p>
            <ul className="list-disc space-y-0.5 pl-4">
              {detail.removalBlockers.map((b) => (
                <li key={b} className="break-words">{b}</li>
              ))}
            </ul>
          </div>
        )}

        {error && (
          <div role="alert" className="rounded-md border border-danger-border bg-danger-soft p-2.5 text-danger-text break-words">
            {error}
          </div>
        )}
      </div>
    </ModalFrame>
  );
}

export function PruneWorktreesDialog({
  repoId,
  onClose,
  onCompleted,
}: {
  repoId: string;
  onClose: () => void;
  onCompleted: (result: WorktreePruneResult) => void;
}) {
  const { t } = useI18n();
  const [expireNow, setExpireNow] = useState(false);
  const [preview, setPreview] = useState<WorktreePrunePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPreview = async (useExpireNow: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const data = await ipc.previewPruneWorktrees(repoId, useExpireNow ? "now" : null);
      setPreview(data);
    } catch (err) {
      setError(normalizeAppError(err).message);
      setPreview(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPreview(expireNow);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expireNow, repoId]);

  const submit = async () => {
    if (!preview || preview.candidates.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await ipc.pruneWorktrees(
        repoId,
        expireNow ? "now" : null,
        preview.snapshotId,
      );
      onCompleted(res);
    } catch (err) {
      setError(normalizeAppError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title={t("worktrees.prune.title")}
      subtitle={t("worktrees.prune.subtitle")}
      busy={busy}
      onClose={onClose}
      widthClass="w-[min(600px,calc(100vw-2rem))]"
      footer={
        <>
          <button
            type="button"
            disabled={busy || loading}
            onClick={() => void loadPreview(expireNow)}
            className="mr-auto inline-flex items-center gap-1 rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-xs text-text hover:bg-control-hover disabled:opacity-40"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            {t("worktrees.prune.refreshPreview")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-text-secondary hover:bg-hover hover:text-text-strong disabled:opacity-40"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={busy || loading || !preview || preview.candidates.length === 0}
            onClick={() => void submit()}
            className="inline-flex items-center gap-1.5 rounded-md bg-danger-solid px-3 py-1.5 text-xs font-semibold text-danger-fg hover:bg-danger-solid-hover disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            {t("worktrees.prune.submit", { count: preview?.candidates.length ?? 0 })}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-caption">
        <label className="flex items-start gap-2 rounded-md border border-border bg-surface p-2.5">
          <input
            type="checkbox"
            disabled={busy || loading}
            checked={expireNow}
            onChange={(e) => setExpireNow(e.target.checked)}
            className="mt-0.5 accent-accent"
          />
          <span>
            <span className="block font-medium text-text">
              {t("worktrees.prune.expireNowLabel")}
            </span>
            <span className="block text-micro text-text-muted">
              {t("worktrees.prune.expireNowHint")}
            </span>
          </span>
        </label>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent-icon" />
            {t("worktrees.prune.runningPreview")}
          </div>
        ) : preview ? (
          <>
            <p className="text-micro text-text-muted">
              {t("worktrees.prune.policyLabel")}{" "}
              <span className="font-mono text-text">{preview.effectiveExpireLabel}</span>
            </p>
            {preview.warnings.map((w) => (
              <div
                key={w}
                className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-soft p-2.5 text-warning-text"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
                <span className="break-words">{w}</span>
              </div>
            ))}

            <section>
              <h3 className="mb-1.5 text-micro font-semibold tracking-wide text-text-secondary uppercase">
                {t("worktrees.prune.candidatesHeading", { count: preview.candidates.length })}
              </h3>
              {preview.candidates.length === 0 ? (
                <div className="flex items-center gap-2 rounded-md border border-border bg-surface p-3 text-text-muted">
                  <CheckCircle2 className="h-4 w-4 text-success-icon" />
                  {t("worktrees.prune.noneMatch")}
                </div>
              ) : (
                <ul className="max-h-40 space-y-1.5 overflow-y-auto rounded-md border border-danger-border bg-danger-soft p-2">
                  {preview.candidates.map((c, idx) => (
                    <li key={`${c.adminDir ?? c.rawLine}-${idx}`} className="rounded border border-border bg-surface p-2">
                      <p className="break-all font-mono text-text-strong">
                        {c.worktreePath ?? c.adminDir ?? c.rawLine}
                      </p>
                      <p className="mt-0.5 break-words text-micro text-danger-text">
                        {c.adminDir ? `${c.adminDir} · ` : ""}
                        {c.reason}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {preview.protectedEntries.length > 0 && (
              <section>
                <h3 className="mb-1.5 text-micro font-semibold tracking-wide text-text-secondary uppercase">
                  {t("worktrees.prune.protectedHeading", {
                    count: preview.protectedEntries.length,
                  })}
                </h3>
                <ul className="max-h-32 space-y-1.5 overflow-y-auto rounded-md border border-border bg-surface p-2">
                  {preview.protectedEntries.map((p, idx) => (
                    <li key={`${p.worktreePath ?? p.rawLine}-${idx}`} className="rounded border border-border-subtle bg-surface-subtle p-2">
                      <p className="break-all font-mono text-text">
                        {p.worktreePath ?? p.adminDir ?? p.rawLine}
                      </p>
                      <p className="mt-0.5 break-words text-micro text-warning-text">
                        {[
                          p.isLocked ? t("worktrees.badge.locked") : null,
                          p.isMissing ? t("worktrees.badge.missing") : null,
                          p.isInaccessible ? t("worktrees.badge.inaccessible") : null,
                          p.isCorrupt ? t("worktrees.badge.corrupt") : null,
                          p.reason,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        ) : null}

        {error && (
          <div role="alert" className="rounded-md border border-danger-border bg-danger-soft p-2.5 text-danger-text break-words">
            {error}
          </div>
        )}
      </div>
    </ModalFrame>
  );
}
