import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Trash2,
  Unplug,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { redactSensitiveText } from "@/lib/proxyModel";
import {
  formatSubmoduleOid,
  redactSubmoduleUrl,
  suggestPathFromUrl,
  summarizeBatchOutcome,
  validateAddSubmoduleForm,
} from "@/lib/submoduleModel";
import type {
  SubmoduleAddOutcome,
  SubmoduleBatchResult,
  SubmoduleDetail,
  SubmoduleEntry,
  SubmoduleProgress,
  SubmoduleSyncPreviewItem,
  SubmoduleUpdateMode,
} from "@/lib/types";

const fieldClass =
  "mt-1 block w-full rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 font-mono text-xs text-text placeholder:text-text-faint outline-none focus:border-focus-ring disabled:opacity-50";

function ModalFrame({
  title,
  subtitle,
  busy,
  onClose,
  footer,
  widthClass = "w-[min(520px,calc(100vw-2rem))]",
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
      className={`m-auto ${widthClass} overflow-hidden rounded-xl border border-border-strong bg-panel p-0 text-xs text-text shadow-2xl`}
    >
      <div className="flex max-h-[calc(100vh-2rem)] flex-col overflow-hidden">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-sm font-semibold text-text-strong">
              {title}
            </h2>
            {subtitle && (
              <p className="mt-0.5 truncate font-mono text-caption text-text-muted" title={subtitle}>
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label="Close dialog"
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

export function AddSubmoduleDialog({
  repoId,
  existingEntries,
  onClose,
  onAdded,
}: {
  repoId: string;
  existingEntries: SubmoduleEntry[];
  onClose: () => void;
  onAdded: (outcome: SubmoduleAddOutcome) => void;
}) {
  const [url, setUrl] = useState("");
  const [path, setPath] = useState("");
  const [pathTouched, setPathTouched] = useState(false);
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [progress, setProgress] = useState<SubmoduleProgress | null>(null);
  const [outcomeError, setOutcomeError] = useState<SubmoduleAddOutcome | null>(null);
  const [rawError, setRawError] = useState<string | null>(null);

  const existingPaths = existingEntries.map((e) => e.path);
  const existingNames = existingEntries.map((e) => e.name);
  const errors = validateAddSubmoduleForm(
    { url, path, name, branch },
    existingPaths,
    existingNames,
  );
  const hasErrors = Object.keys(errors).length > 0;

  const submit = async () => {
    if (busy || hasErrors) return;
    const id = `sub-add-${crypto.randomUUID()}`;
    setBusy(true);
    setTaskId(id);
    setStopping(false);
    setOutcomeError(null);
    setRawError(null);
    setProgress({
      repoId,
      path: path.trim(),
      stage: "add",
      message: "Preparing submodule clone…",
      percent: null,
      completed: 0,
      total: 1,
    });
    try {
      const outcome = await ipc.addSubmodule(
        repoId,
        {
          url: url.trim(),
          path: path.trim(),
          name: name.trim() || null,
          branch: branch.trim() || null,
        },
        id,
        (evt) => {
          if (evt.repoId === repoId) setProgress(evt);
        },
      );
      if (outcome.ok) {
        onAdded(outcome);
      } else {
        setOutcomeError(outcome);
      }
    } catch (err) {
      setRawError(redactSensitiveText(normalizeAppError(err).message));
    } finally {
      setBusy(false);
      setTaskId(null);
      setStopping(false);
    }
  };

  const cancel = async () => {
    if (!taskId || stopping) return;
    setStopping(true);
    try {
      await ipc.cancelSubmoduleTask(repoId, taskId);
    } catch {
      setStopping(false);
    }
  };

  return (
    <ModalFrame
      title="Add Submodule"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          {busy && taskId ? (
            <button
              type="button"
              disabled={stopping}
              onClick={() => void cancel()}
              className="mr-auto rounded-md border border-danger-border bg-danger-soft px-3 py-1.5 text-xs text-danger-text hover:bg-hover disabled:opacity-50"
            >
              {stopping ? "Cancelling…" : "Cancel Operation"}
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-text-secondary hover:bg-hover disabled:opacity-40"
          >
            Close
          </button>
          <button
            type="button"
            disabled={busy || hasErrors}
            onClick={() => void submit()}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Add Submodule
          </button>
        </>
      }
    >
      <p className="rounded-md border border-border bg-surface px-3 py-2 text-caption text-text-secondary">
        Runs <code className="font-mono text-info-text">git submodule add</code>. The new{" "}
        <code className="font-mono text-text-strong">.gitmodules</code> entry and gitlink will be{" "}
        <strong>staged in the parent repository</strong> (never auto-committed).
      </p>

      <label className="block">
        <span className="text-caption font-medium text-text-secondary">Repository URL *</span>
        <input
          type="text"
          value={url}
          disabled={busy}
          autoFocus
          spellCheck={false}
          autoComplete="off"
          placeholder="https://example.com/org/lib.git or git@github.com:org/lib.git"
          onChange={(e) => {
            const next = e.target.value;
            setUrl(next);
            if (!pathTouched) {
              const suggestion = suggestPathFromUrl(next);
              if (suggestion) setPath(`libs/${suggestion}`);
            }
          }}
          className={fieldClass}
        />
        {url && errors.url && (
          <p className="mt-1 text-caption text-danger-text">{errors.url}</p>
        )}
      </label>

      <label className="block">
        <span className="text-caption font-medium text-text-secondary">Relative Path *</span>
        <input
          type="text"
          value={path}
          disabled={busy}
          spellCheck={false}
          autoComplete="off"
          placeholder="libs/example"
          onChange={(e) => {
            setPathTouched(true);
            setPath(e.target.value);
          }}
          className={fieldClass}
        />
        {path && errors.path && (
          <p className="mt-1 text-caption text-danger-text">{errors.path}</p>
        )}
      </label>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="text-caption font-medium text-text-secondary">
            Module Name (optional)
          </span>
          <input
            type="text"
            value={name}
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
            placeholder="Defaults to relative path"
            onChange={(e) => setName(e.target.value)}
            className={fieldClass}
          />
          {name && errors.name && (
            <p className="mt-1 text-caption text-danger-text">{errors.name}</p>
          )}
        </label>

        <label className="block">
          <span className="text-caption font-medium text-text-secondary">
            Tracking Branch (optional)
          </span>
          <input
            type="text"
            value={branch}
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
            placeholder="e.g. main"
            onChange={(e) => setBranch(e.target.value)}
            className={fieldClass}
          />
          {branch && errors.branch && (
            <p className="mt-1 text-caption text-danger-text">{errors.branch}</p>
          )}
        </label>
      </div>

      <p className="text-micro text-text-faint">
        HTTP/HTTPS credentials embedded in URLs are rejected. SSH usernames (such as git@host:org/repo.git) are allowed.
        Network requests reuse the repository&apos;s HTTP/HTTPS proxy configuration.
      </p>

      {busy && progress && (
        <div className="rounded-md border border-border-strong bg-surface px-3 py-2 text-caption">
          <div className="flex items-center gap-2 text-text">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent-icon" />
            <span className="truncate">{stopping ? "Cancelling…" : redactSensitiveText(progress.message)}</span>
          </div>
          {progress.percent !== null && (
            <div className="mt-1.5 h-1 rounded bg-surface-subtle">
              <div
                className="h-full rounded bg-accent transition-all"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          )}
        </div>
      )}

      {(rawError || outcomeError) && (
        <div
          role="alert"
          className="space-y-1.5 rounded-md border border-danger-border bg-danger-soft p-3 text-caption text-danger-text"
        >
          <p className="font-semibold">
            {rawError ?? redactSensitiveText(outcomeError?.message ?? "Failed to add submodule.")}
          </p>
          {outcomeError?.recoveryHints.map((hint) => (
            <p key={hint} className="opacity-90">
              • {hint}
            </p>
          ))}
        </div>
      )}
    </ModalFrame>
  );
}

export function SyncSubmoduleDialog({
  repoId,
  targetPath,
  parentChain,
  onClose,
  onConfirm,
  busy,
}: {
  repoId: string;
  targetPath: string | null;
  parentChain: string[];
  onClose: () => void;
  onConfirm: (recursive: boolean, snapshots: string[]) => void;
  busy: boolean;
}) {
  const [recursive, setRecursive] = useState(false);
  const [items, setItems] = useState<SubmoduleSyncPreviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void ipc
      .previewSubmoduleSync(repoId, targetPath, recursive, parentChain)
      .then((res) => {
        if (active) setItems(res);
      })
      .catch((err) => {
        if (active) setError(normalizeAppError(err).message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [repoId, targetPath, recursive, parentChain]);

  return (
    <ModalFrame
      title={targetPath ? "Sync Submodule URL" : "Sync All Submodule URLs"}
      subtitle={targetPath ? [...parentChain, targetPath].join("/") : "All submodules declared in .gitmodules"}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-text-secondary hover:bg-hover disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || loading || Boolean(error) || !items.length || items.every((item) => item.blockedReason)}
            onClick={() => onConfirm(recursive, items.map((item) => item.snapshotId))}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Sync URL
          </button>
        </>
      }
    >
      <p className="text-caption text-text-secondary">
        Updates local Git configuration (<code className="font-mono">submodule.&lt;name&gt;.url</code> and submodule remote URL) from{" "}
        <code className="font-mono">.gitmodules</code>. Proxy settings are never modified.
      </p>

      <label className="inline-flex cursor-pointer items-center gap-2 text-caption text-text select-none">
        <input
          type="checkbox"
          checked={recursive}
          disabled={busy}
          onChange={(e) => setRecursive(e.target.checked)}
          className="h-3.5 w-3.5 accent-accent"
        />
        Recursively sync initialized nested submodules
      </label>

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-text-muted">
          <Loader2 className="h-4 w-4 animate-spin text-accent-icon" />
          Computing URL changes…
        </div>
      ) : error ? (
        <div className="rounded border border-danger-border bg-danger-soft p-2.5 text-caption text-danger-text">
          {redactSensitiveText(error)}
        </div>
      ) : items.length === 0 ? (
        <p className="py-3 text-caption text-text-faint italic">No submodules to sync.</p>
      ) : (
        <ul className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
          {items.map((item) => (
            <li
              key={`${item.depth}:${item.path}`}
              className="rounded border border-border bg-surface p-2 text-caption"
              style={{ marginLeft: `${item.depth * 12}px` }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-text-strong" title={item.path}>
                  {item.path}
                </span>
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-micro ${
                    item.blockedReason
                      ? "bg-danger-soft text-danger-text"
                      : item.willChange
                        ? "bg-warning-soft text-warning-text"
                        : "bg-surface-subtle text-text-muted"
                  }`}
                >
                  {item.blockedReason ? "Blocked" : item.willChange ? "Will update" : "Unchanged"}
                </span>
              </div>
              <p className="mt-1 break-all font-mono text-micro text-text-muted">
                Current: {item.currentUrlDisplay ? redactSubmoduleUrl(item.currentUrlDisplay) : "(not registered)"}
              </p>
              <p className="break-all font-mono text-micro text-info-text">
                Target: {item.targetUrlDisplay ? redactSubmoduleUrl(item.targetUrlDisplay) : "(unavailable)"}
              </p>
              {item.blockedReason && (
                <p className="mt-1 text-micro text-danger-text">{item.blockedReason}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </ModalFrame>
  );
}

export function UpdateSubmoduleDialog({
  detail,
  mode,
  init,
  busy,
  onClose,
  onConfirm,
}: {
  detail: SubmoduleDetail;
  mode: SubmoduleUpdateMode;
  init: boolean;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const isRemote = mode === "remote";
  return (
    <ModalFrame
      title={
        isRemote
          ? "Update Submodule to Remote Branch"
          : init
            ? "Initialize & Update Submodule"
            : "Update Submodule to Recorded Commit"
      }
      subtitle={`${detail.entry.name} (${detail.entry.path})`}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-text-secondary hover:bg-hover disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold disabled:opacity-50 ${
              isRemote
                ? "border border-info-border bg-info-soft text-info-text hover:bg-hover"
                : "bg-accent text-accent-fg hover:bg-accent-hover"
            }`}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {isRemote ? "Fetch & Update to Remote" : init ? "Init & Checkout" : "Update to Recorded"}
          </button>
        </>
      }
    >
      {isRemote ? (
        <div className="space-y-2 text-caption text-text-secondary">
          <p>
            Fetches from <strong className="text-text-strong">{detail.resolvedRemoteName ?? "origin"}</strong>{" "}
            and checks out{" "}
            <strong className="font-mono text-info-text">
              {detail.resolvedRemoteBranch
                ? `${detail.resolvedRemoteName ?? "origin"}/${detail.resolvedRemoteBranch}`
                : "origin/HEAD"}
            </strong>{" "}
            (detached HEAD).
          </p>
          {detail.remoteTargetNote && (
            <p className="rounded border border-info-border bg-info-soft px-2.5 py-1.5 text-info-text">
              {detail.remoteTargetNote}
            </p>
          )}
          <p className="text-warning-text">
            Unlike normal Update, this moves the submodule to the latest remote commit. If it differs from the parent index gitlink, Local Changes will show an unstaged gitlink update (never auto-committed).
          </p>
        </div>
      ) : (
        <div className="space-y-2 text-caption text-text-secondary">
          <p>
            {init
              ? "Registers configuration (if needed), clones if missing, and checks out "
              : "Checks out "}
            the commit recorded in the parent repository <strong>index</strong>:{" "}
            <code className="font-mono text-accent-text">
              {formatSubmoduleOid(detail.entry.indexOid)}
            </code>{" "}
            (detached HEAD).
          </p>
          <p className="text-text-muted">
            Uses explicit safe checkout mode without <code className="font-mono">--force</code>. Any dirty files, untracked content, conflicts, or unreferenced local commits will block the update.
          </p>
        </div>
      )}
    </ModalFrame>
  );
}

export function BatchUpdateDialog({
  entries,
  busy,
  onClose,
  onConfirm,
}: {
  entries: SubmoduleEntry[];
  busy: boolean;
  onClose: () => void;
  onConfirm: (mode: SubmoduleUpdateMode, init: boolean, recursive: boolean) => void;
}) {
  const [mode, setMode] = useState<SubmoduleUpdateMode>("checkoutRecorded");
  const [init, setInit] = useState(true);
  const [recursive, setRecursive] = useState(false);

  return (
    <ModalFrame
      title="Batch Initialize & Update Submodules"
      subtitle={`${entries.length} level-1 submodule(s)`}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-text-secondary hover:bg-hover disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || entries.length === 0}
            onClick={() => onConfirm(mode, init, recursive)}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:opacity-50"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Run Batch Update
          </button>
        </>
      }
    >
      <p className="text-caption text-text-secondary">
        Processes each submodule individually so every module retains its own dirty-state safety checks and HTTP/HTTPS proxy isolation. Partial failures are never rolled back blindly.
      </p>

      <div className="space-y-1.5">
        <label className="flex cursor-pointer items-start gap-2 rounded border border-border bg-surface p-2">
          <input
            type="radio"
            name="batchMode"
            checked={mode === "checkoutRecorded"}
            onChange={() => setMode("checkoutRecorded")}
            className="mt-0.5 accent-accent"
          />
          <div>
            <p className="font-medium text-text-strong">Update to recorded commit (Index)</p>
            <p className="text-micro text-text-muted">
              Checks out the exact gitlink commit recorded in each parent index.
            </p>
          </div>
        </label>
        <label className="flex cursor-pointer items-start gap-2 rounded border border-border bg-surface p-2">
          <input
            type="radio"
            name="batchMode"
            checked={mode === "remote"}
            onChange={() => setMode("remote")}
            className="mt-0.5 accent-accent"
          />
          <div>
            <p className="font-medium text-text-strong">Update to remote tracking branch</p>
            <p className="text-micro text-text-muted">
              Fetches and updates each submodule to its configured tracking branch (or origin/HEAD).
            </p>
          </div>
        </label>
      </div>

      <div className="flex flex-col gap-1.5 text-caption">
        <label className="inline-flex cursor-pointer items-center gap-2 select-none">
          <input
            type="checkbox"
            checked={init}
            onChange={(e) => setInit(e.target.checked)}
            className="h-3.5 w-3.5 accent-accent"
          />
          Initialize uninitialized submodules first
        </label>
        <label className="inline-flex cursor-pointer items-center gap-2 select-none">
          <input
            type="checkbox"
            checked={recursive}
            onChange={(e) => setRecursive(e.target.checked)}
            className="h-3.5 w-3.5 accent-accent"
          />
          Discover and process nested submodules step by step
        </label>
      </div>
    </ModalFrame>
  );
}

export function DangerSubmoduleDialog({
  action,
  detail,
  busy,
  onClose,
  onConfirm,
}: {
  action: "deinit" | "remove";
  detail: SubmoduleDetail;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const isRemove = action === "remove";
  const Icon = isRemove ? Trash2 : Unplug;
  const blocked = isRemove ? detail.entry.actions.remove : detail.entry.actions.deinit;

  return (
    <ModalFrame
      title={isRemove ? "Remove Submodule" : "Deinitialize Submodule"}
      subtitle={`${detail.entry.name} (${detail.entry.path})`}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-xs text-text-secondary hover:bg-hover disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || !blocked.enabled}
            onClick={onConfirm}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${
              isRemove
                ? "bg-danger-solid text-danger-fg hover:bg-danger-solid-hover"
                : "border border-warning-border bg-warning-soft text-warning-text hover:bg-hover"
            }`}
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />}
            {isRemove ? "Remove Submodule" : "Deinitialize Submodule"}
          </button>
        </>
      }
    >
      {isRemove ? (
        <div className="space-y-2 text-caption text-text">
          <p className="flex items-start gap-2 rounded border border-danger-border bg-danger-soft p-2.5 text-danger-text">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger-icon" />
            <span>
              Removes submodule <strong className="font-mono">{detail.entry.path}</strong> from the parent repository index and deletes its section from <code className="font-mono">.gitmodules</code>. Changes are staged, <strong>not committed</strong>.
            </span>
          </p>
          <ul className="space-y-1 text-text-secondary">
            <li>• Affected path: <span className="font-mono text-text-strong">{detail.entry.path}</span></li>
            <li>• Unrelated edits in <code className="font-mono">.gitmodules</code> are protected.</li>
            <li>• Repository data under <code className="font-mono">.git/modules/{detail.entry.name}</code> is <strong>NOT</strong> deleted automatically.</li>
            <li>• Any open tab for this submodule must be closed before removal.</li>
            <li>• Dirty working trees and unpushed local commits will block removal.</li>
          </ul>
        </div>
      ) : (
        <div className="space-y-2 text-caption text-text">
          <p className="flex items-start gap-2 rounded border border-warning-border bg-warning-soft p-2.5 text-warning-text">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-icon" />
            <span>
              Unregisters <strong className="font-mono">{detail.entry.name}</strong> and clears the checked-out files in{" "}
              <strong className="font-mono">{detail.entry.path}</strong>.
            </span>
          </p>
          <ul className="space-y-1 text-text-secondary">
            <li>• The <code className="font-mono">.gitmodules</code> entry and parent gitlink <strong>remain intact</strong>.</li>
            <li>• You can re-initialize this submodule later.</li>
            <li>• Runs without <code className="font-mono">--force</code>; dirty files, untracked content, or conflicts block deinit.</li>
          </ul>
        </div>
      )}

      {!blocked.enabled && blocked.reason && (
        <p className="rounded border border-danger-border bg-danger-soft px-2.5 py-2 text-caption text-danger-text">
          Blocked: {blocked.reason}
        </p>
      )}
    </ModalFrame>
  );
}

export function BatchResultDialog({
  result,
  onClose,
}: {
  result: SubmoduleBatchResult;
  onClose: () => void;
}) {
  const summary = summarizeBatchOutcome(result);
  return (
    <ModalFrame
      title={`Submodule ${result.operation} Result`}
      subtitle={summary.headline}
      onClose={onClose}
      footer={
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs text-text hover:bg-control-hover"
        >
          Close
        </button>
      }
    >
      <div
        className={`rounded-md border px-3 py-2 text-caption ${
          summary.tone === "success"
            ? "border-success-border bg-success-soft text-success-text"
            : summary.tone === "error"
              ? "border-danger-border bg-danger-soft text-danger-text"
              : "border-warning-border bg-warning-soft text-warning-text"
        }`}
      >
        {summary.headline}
      </div>

      <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
        {result.items.map((item, idx) => (
          <li
            key={`${item.depth}:${item.path}:${idx}`}
            className="rounded border border-border bg-surface px-2.5 py-2 text-caption"
            style={{ marginLeft: `${item.depth * 12}px` }}
          >
            <div className="flex items-center gap-2">
              {item.status === "succeeded" ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success-icon" />
              ) : item.status === "failed" ? (
                <XCircle className="h-3.5 w-3.5 shrink-0 text-danger-icon" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning-icon" />
              )}
              <span className="min-w-0 flex-1 truncate font-mono text-text-strong" title={item.path}>
                {item.path}
              </span>
              <span className="shrink-0 rounded bg-surface-subtle px-1.5 py-0.5 text-micro text-text-secondary uppercase">
                {item.status}
              </span>
            </div>
            <p className="mt-1 break-words text-micro text-text-muted">
              {redactSensitiveText(item.message)}
            </p>
            {item.warnings.map((w) => (
              <p key={w} className="mt-0.5 break-words text-micro text-warning-text">
                {redactSensitiveText(w)}
              </p>
            ))}
          </li>
        ))}
      </ul>
    </ModalFrame>
  );
}
