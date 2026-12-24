import { AlertTriangle, CheckCircle2, Info, Loader2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ipc, normalizeAppError } from "@/lib/ipc";
import {
  COMMON_LFS_EXTENSIONS,
  formatLfsBytes,
  lfsHookStateLabel,
  redactLfsDiagnostic,
  validateTrackPatternInput,
} from "@/lib/lfsModel";
import type {
  LfsInitPreview,
  LfsPullPreview,
  LfsRenormalizePreview,
  LfsRulePreview,
  RemoteInfo,
} from "@/lib/types";

function ModalFrame({
  title,
  onClose,
  children,
  footer,
  maxWidth = "max-w-lg",
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer: React.ReactNode;
  maxWidth?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className={`m-auto w-[calc(100vw-2rem)] ${maxWidth} rounded-lg border border-border-strong bg-panel p-0 text-text shadow-2xl`}
    >
      <div className="flex max-h-[calc(100vh-2rem)] flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
          <h3 className="truncate text-sm font-semibold text-text-strong">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong"
          >
            <X size={15} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-xs">{children}</div>
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-4 py-2.5">
          {footer}
        </div>
      </div>
    </dialog>
  );
}

export function InitLfsDialog({
  repoId,
  initialSkipHooks = false,
  onClose,
  onSuccess,
}: {
  repoId: string;
  initialSkipHooks?: boolean;
  onClose: () => void;
  onSuccess: (message: string, partial: boolean) => void;
}) {
  const [skipHooks, setSkipHooks] = useState(initialSkipHooks);
  const [preview, setPreview] = useState<LfsInitPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void ipc
      .previewLfsInit(repoId, skipHooks)
      .then((res) => {
        if (active) setPreview(res);
      })
      .catch((err) => {
        if (active) setError(redactLfsDiagnostic(normalizeAppError(err).message));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [repoId, skipHooks]);

  const confirm = async () => {
    if (!preview || !preview.allowed || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await ipc.initLfsLocal(repoId, skipHooks, preview.hookState);
      if (result.ok) {
        onSuccess(result.message, false);
        onClose();
      } else if (result.partialConfigWritten) {
        onSuccess(result.message, true);
        setError(result.message);
      } else {
        setError(redactLfsDiagnostic(result.message));
      }
    } catch (err) {
      setError(redactLfsDiagnostic(normalizeAppError(err).message));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalFrame
      title="Initialize Git LFS (Repository Local)"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs text-text hover:bg-control-hover"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={loading || submitting || !preview?.allowed}
            onClick={() => void confirm()}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
          >
            {submitting && <Loader2 size={13} className="animate-spin" />}
            Initialize Locally
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-text-secondary">
          Tine only configures repository-local Git settings and never modifies your global Git
          configuration or overwrites custom hooks.
        </p>

        <label className="flex items-start gap-2 rounded border border-border bg-surface p-2.5 text-text">
          <input
            type="checkbox"
            checked={skipHooks}
            onChange={(e) => setSkipHooks(e.target.checked)}
            className="mt-0.5 accent-accent"
          />
          <span>
            <span className="font-medium">Configure filters only (--skip-repo)</span>
            <span className="mt-0.5 block text-caption text-text-muted">
              Skip installing pre-push hooks (recommended when you maintain custom or shared hooks).
            </span>
          </span>
        </label>

        {loading && (
          <div className="flex items-center gap-2 py-3 text-text-muted">
            <Loader2 size={14} className="animate-spin text-accent-icon" />
            Inspecting repository configuration and hooks…
          </div>
        )}

        {error && (
          <div className="rounded border border-danger-border bg-danger-soft p-2.5 text-danger-text">
            {error}
          </div>
        )}

        {preview && !loading && (
          <div className="space-y-2.5">
            <div className="rounded border border-border bg-surface p-2.5 font-mono text-caption text-accent-text">
              {preview.commandPreview}
            </div>
            <dl className="grid grid-cols-[120px_1fr] gap-x-2 gap-y-1.5 text-caption">
              <dt className="text-text-faint">Config scope</dt>
              <dd className="text-text">{preview.configScopeDescription}</dd>
              <dt className="text-text-faint">Config file</dt>
              <dd className="break-all font-mono text-text-secondary">
                {preview.configFilePath ?? "—"}
              </dd>
              <dt className="text-text-faint">Hook state</dt>
              <dd className="text-text">{lfsHookStateLabel(preview.hookState)}</dd>
              <dt className="text-text-faint">pre-push path</dt>
              <dd className="break-all font-mono text-text-secondary">
                {preview.prePushHookPath ?? "—"}
              </dd>
            </dl>

            {preview.existingFilterSummary.length > 0 && (
              <div className="rounded border border-border bg-surface p-2">
                <p className="mb-1 text-micro font-semibold uppercase text-text-muted">
                  Existing filter configuration
                </p>
                {preview.existingFilterSummary.map((line) => (
                  <p key={line} className="break-all font-mono text-micro text-text-secondary">
                    {line}
                  </p>
                ))}
              </div>
            )}

            {preview.blockReason && (
              <div className="flex gap-2 rounded border border-danger-border bg-danger-soft p-2.5 text-danger-text">
                <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger-icon" />
                <span>{preview.blockReason}</span>
              </div>
            )}

            {preview.warnings.map((w) => (
              <div
                key={w}
                className="flex gap-2 rounded border border-warning-border bg-warning-soft p-2 text-caption text-warning-text"
              >
                <Info size={13} className="mt-0.5 shrink-0 text-warning-icon" />
                <span>{w}</span>
              </div>
            ))}

            {preview.manualInstructions && (
              <div className="rounded border border-border-strong bg-surface p-2.5">
                <p className="mb-1 text-micro font-semibold uppercase text-text-muted">
                  Manual pre-push hook integration
                </p>
                <pre className="whitespace-pre-wrap break-all font-mono text-micro text-text-secondary">
                  {preview.manualInstructions}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    </ModalFrame>
  );
}

export function TrackPatternDialog({
  repoId,
  initialPattern = "",
  initialLiteral = false,
  onClose,
  onTracked,
}: {
  repoId: string;
  initialPattern?: string;
  initialLiteral?: boolean;
  onClose: () => void;
  onTracked: (affectedTrackedFiles: string[]) => void;
}) {
  const [pattern, setPattern] = useState(initialPattern);
  const [literal, setLiteral] = useState(initialLiteral);
  const [lockable, setLockable] = useState(false);
  const [preview, setPreview] = useState<LfsRulePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const previewSeq = useRef(0);

  const clientError = validateTrackPatternInput(pattern, literal);

  useEffect(() => {
    if (clientError) {
      setPreview(null);
      return;
    }
    const seq = ++previewSeq.current;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      void ipc
        .previewLfsTrack(repoId, pattern, literal, lockable)
        .then((res) => {
          if (seq === previewSeq.current) setPreview(res);
        })
        .catch((err) => {
          if (seq === previewSeq.current) {
            setError(redactLfsDiagnostic(normalizeAppError(err).message));
          }
        })
        .finally(() => {
          if (seq === previewSeq.current) setLoading(false);
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [repoId, pattern, literal, lockable, clientError]);

  const submit = async () => {
    if (!preview || !preview.valid || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await ipc.trackLfsPattern(
        repoId,
        pattern,
        literal,
        lockable,
        preview.expectedRootAttributesHash,
      );
      onTracked(preview.affectedTrackedFiles);
      onClose();
    } catch (err) {
      setError(redactLfsDiagnostic(normalizeAppError(err).message));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalFrame
      title="Track Pattern with Git LFS"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs text-text hover:bg-control-hover"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={loading || submitting || Boolean(clientError) || !preview?.valid}
            onClick={() => void submit()}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
          >
            {submitting && <Loader2 size={13} className="animate-spin" />}
            Add Tracking Rule
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <div>
          <label className="mb-1 block text-caption font-medium text-text-secondary">
            {literal ? "Literal repository-relative file path" : "Glob pattern"}
          </label>
          <input
            type="text"
            autoFocus
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            placeholder={literal ? "assets/file [1].psd" : "*.psd or assets/**/*.bin"}
            className="w-full rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 font-mono text-xs text-text placeholder:text-text-faint outline-none focus:border-focus-ring"
          />
          {!literal && (
            <div className="mt-2 flex flex-wrap gap-1">
              {COMMON_LFS_EXTENSIONS.map((ext) => (
                <button
                  key={ext}
                  type="button"
                  onClick={() => setPattern(ext)}
                  className="rounded border border-border-strong bg-control-bg px-1.5 py-0.5 font-mono text-micro text-text-secondary hover:border-accent-border hover:text-accent-text"
                >
                  {ext}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-4">
          <label className="inline-flex items-center gap-1.5 text-text">
            <input
              type="checkbox"
              checked={literal}
              onChange={(e) => setLiteral(e.target.checked)}
              className="accent-accent"
            />
            Literal filename (--filename)
          </label>
          <label className="inline-flex items-center gap-1.5 text-text">
            <input
              type="checkbox"
              checked={lockable}
              onChange={(e) => setLockable(e.target.checked)}
              className="accent-accent"
            />
            Mark lockable
          </label>
        </div>

        {clientError && pattern.length > 0 && (
          <p className="text-caption text-danger-text">{clientError}</p>
        )}
        {error && (
          <div className="rounded border border-danger-border bg-danger-soft p-2 text-danger-text">
            {error}
          </div>
        )}
        {loading && (
          <div className="flex items-center gap-2 text-text-muted">
            <Loader2 size={13} className="animate-spin text-accent-icon" />
            Computing .gitattributes preview…
          </div>
        )}

        {preview && !loading && (
          <div className="space-y-2">
            {preview.errors.map((err) => (
              <div
                key={err}
                className="rounded border border-danger-border bg-danger-soft p-2 text-caption text-danger-text"
              >
                {err}
              </div>
            ))}
            {preview.diffPreview && (
              <div>
                <p className="mb-1 text-micro font-semibold uppercase text-text-muted">
                  Change to {preview.targetFile}
                </p>
                <pre className="overflow-x-auto rounded border border-border bg-surface p-2 font-mono text-caption text-success-text">
                  {preview.diffPreview}
                </pre>
              </div>
            )}
            {preview.warnings.map((w) => (
              <div
                key={w}
                className="flex gap-2 rounded border border-warning-border bg-warning-soft p-2 text-caption text-warning-text"
              >
                <Info size={13} className="mt-0.5 shrink-0 text-warning-icon" />
                <span>{w}</span>
              </div>
            ))}
            {preview.affectedTrackedCount > 0 && (
              <p className="text-caption text-text-muted">
                Matching already-tracked files: {preview.affectedTrackedCount}
              </p>
            )}
          </div>
        )}
      </div>
    </ModalFrame>
  );
}

export function UntrackPatternDialog({
  repoId,
  pattern,
  onClose,
  onUntracked,
}: {
  repoId: string;
  pattern: string;
  onClose: () => void;
  onUntracked: () => void;
}) {
  const [preview, setPreview] = useState<LfsRulePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void ipc
      .previewLfsUntrack(repoId, pattern)
      .then((res) => {
        if (active) setPreview(res);
      })
      .catch((err) => {
        if (active) setError(redactLfsDiagnostic(normalizeAppError(err).message));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [repoId, pattern]);

  const confirm = async () => {
    if (!preview?.valid || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await ipc.untrackLfsPattern(repoId, pattern, preview.expectedRootAttributesHash);
      onUntracked();
      onClose();
    } catch (err) {
      setError(redactLfsDiagnostic(normalizeAppError(err).message));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalFrame
      title={`Untrack "${pattern}"`}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs text-text hover:bg-control-hover"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={loading || submitting || !preview?.valid}
            onClick={() => void confirm()}
            className="inline-flex items-center gap-1.5 rounded-md bg-danger-solid px-3 py-1.5 text-xs font-semibold text-danger-fg hover:bg-danger-solid-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
          >
            {submitting && <Loader2 size={13} className="animate-spin" />}
            Remove LFS Rule
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {loading && (
          <div className="flex items-center gap-2 text-text-muted">
            <Loader2 size={13} className="animate-spin text-accent-icon" />
            Checking affected attributes…
          </div>
        )}
        {error && (
          <div className="rounded border border-danger-border bg-danger-soft p-2 text-danger-text">
            {error}
          </div>
        )}
        {preview && !loading && (
          <div className="space-y-2">
            {preview.errors.map((e) => (
              <div
                key={e}
                className="rounded border border-danger-border bg-danger-soft p-2 text-caption text-danger-text"
              >
                {e}
              </div>
            ))}
            {preview.diffPreview && (
              <pre className="overflow-x-auto rounded border border-border bg-surface p-2 font-mono text-caption text-warning-text">
                {preview.diffPreview}
              </pre>
            )}
            {preview.warnings.map((w) => (
              <div
                key={w}
                className="flex gap-2 rounded border border-warning-border bg-warning-soft p-2 text-caption text-warning-text"
              >
                <Info size={13} className="mt-0.5 shrink-0 text-warning-icon" />
                <span>{w}</span>
              </div>
            ))}
            {preview.otherCoveringRules.length > 0 && (
              <div className="rounded border border-border bg-surface p-2 text-caption">
                <p className="mb-1 font-semibold text-text-secondary">Other LFS rules present:</p>
                <ul className="space-y-0.5 font-mono text-micro text-text-muted">
                  {preview.otherCoveringRules.slice(0, 8).map((r) => (
                    <li key={r} className="truncate">
                      {r}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </ModalFrame>
  );
}

export function RenormalizeDialog({
  repoId,
  paths,
  onClose,
  onDone,
}: {
  repoId: string;
  paths: string[];
  onClose: () => void;
  onDone: (message: string, ok: boolean) => void;
}) {
  const [selected, setSelected] = useState<string[]>(paths);
  const [preview, setPreview] = useState<LfsRenormalizePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (selected.length === 0) {
      setPreview(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    void ipc
      .previewLfsRenormalize(repoId, selected)
      .then((res) => {
        if (active) setPreview(res);
      })
      .catch((err) => {
        if (active) setError(redactLfsDiagnostic(normalizeAppError(err).message));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [repoId, selected]);

  const execute = async () => {
    if (!preview?.valid || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await ipc.renormalizeLfsFiles(repoId, selected, preview.snapshotId);
      onDone(result.message, result.ok);
      onClose();
    } catch (err) {
      setError(redactLfsDiagnostic(normalizeAppError(err).message));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalFrame
      title="Renormalize Tracked Files into Git LFS"
      maxWidth="max-w-xl"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs text-text hover:bg-control-hover"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={loading || submitting || !preview?.valid}
            onClick={() => void execute()}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
          >
            {submitting && <Loader2 size={13} className="animate-spin" />}
            Renormalize {preview?.eligibleCount ?? 0} File(s)
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-text-secondary">
          Runs <code className="rounded bg-surface-subtle px-1 font-mono text-accent-text">git add --renormalize -- &lt;paths&gt;</code>{" "}
          only for the selected files. It stages LFS pointers in the index without auto-committing
          or rewriting history.
        </p>
        {loading && (
          <div className="flex items-center gap-2 text-text-muted">
            <Loader2 size={13} className="animate-spin text-accent-icon" />
            Inspecting selected files and index staging state…
          </div>
        )}
        {error && (
          <div className="rounded border border-danger-border bg-danger-soft p-2 text-danger-text">
            {error}
          </div>
        )}
        {preview && !loading && (
          <div className="space-y-2">
            {preview.warnings.map((w) => (
              <div
                key={w}
                className="flex gap-2 rounded border border-warning-border bg-warning-soft p-2 text-caption text-warning-text"
              >
                <Info size={13} className="mt-0.5 shrink-0 text-warning-icon" />
                <span>{w}</span>
              </div>
            ))}
            <ul className="max-h-56 divide-y divide-border-subtle overflow-y-auto rounded border border-border bg-surface">
              {preview.files.map((file) => (
                <li key={file.path} className="flex items-start gap-2 px-2.5 py-2 text-caption">
                  <input
                    type="checkbox"
                    checked={selected.includes(file.path)}
                    onChange={(e) =>
                      setSelected((prev) =>
                        e.target.checked
                          ? [...prev, file.path]
                          : prev.filter((p) => p !== file.path),
                      )
                    }
                    className="mt-0.5 accent-accent"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-mono text-text">{file.path}</span>
                      <span className="shrink-0 text-micro text-text-faint">
                        {formatLfsBytes(file.worktreeSize)}
                      </span>
                      {file.eligible ? (
                        <CheckCircle2 size={12} className="shrink-0 text-success-icon" />
                      ) : (
                        <AlertTriangle size={12} className="shrink-0 text-danger-icon" />
                      )}
                    </div>
                    {file.blockReason && (
                      <p className="mt-0.5 text-micro text-danger-text">{file.blockReason}</p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </ModalFrame>
  );
}

export function LfsFetchDialog({
  remotes,
  defaultRemote,
  defaultRef,
  onClose,
  onConfirm,
}: {
  remotes: RemoteInfo[];
  defaultRemote: string;
  defaultRef: string | null;
  onClose: () => void;
  onConfirm: (remote: string, reference: string | null) => void;
}) {
  const [remote, setRemote] = useState(defaultRemote);
  const [reference, setReference] = useState(defaultRef ?? "");

  return (
    <ModalFrame
      title="Git LFS Fetch"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs text-text hover:bg-control-hover"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!remote}
            onClick={() => onConfirm(remote, reference.trim() || null)}
            className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:bg-surface-subtle disabled:text-text-disabled"
          >
            Fetch Objects
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-text-secondary">
          Downloads Git LFS objects into the local cache only. The working tree is not modified.
        </p>
        <div>
          <label className="mb-1 block text-caption text-text-muted">Remote</label>
          <select
            value={remote}
            onChange={(e) => setRemote(e.target.value)}
            className="w-full rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 text-xs text-text"
          >
            {remotes.length === 0 && <option value="">No remotes configured</option>}
            {remotes.map((r) => (
              <option key={r.name} value={r.name}>
                {r.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-caption text-text-muted">
            Branch / ref (optional — defaults to current HEAD)
          </label>
          <input
            type="text"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="HEAD or branch name"
            className="w-full rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 font-mono text-xs text-text"
          />
        </div>
      </div>
    </ModalFrame>
  );
}

export function LfsPullDialog({
  repoId,
  remotes,
  defaultRemote,
  onClose,
  onConfirm,
}: {
  repoId: string;
  remotes: RemoteInfo[];
  defaultRemote: string;
  onClose: () => void;
  onConfirm: (remote: string, snapshotId: string) => void;
}) {
  const [remote, setRemote] = useState(defaultRemote);
  const [preview, setPreview] = useState<LfsPullPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!remote) return;
    let active = true;
    setLoading(true);
    setError(null);
    void ipc
      .previewLfsPull(repoId, remote, null, null, "fetchAndCheckout")
      .then((res) => {
        if (active) setPreview(res);
      })
      .catch((err) => {
        if (active) setError(redactLfsDiagnostic(normalizeAppError(err).message));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [repoId, remote]);

  return (
    <ModalFrame
      title="Git LFS Pull (Fetch & Checkout)"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs text-text hover:bg-control-hover"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={loading || !preview?.allowed}
            onClick={() => preview && onConfirm(remote, preview.snapshotId)}
            className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
          >
            Pull LFS Objects
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-text-secondary">
          Fetches missing Git LFS objects for the current HEAD and checks out safe pointer files
          without running <code className="font-mono text-text">git pull</code> or moving HEAD.
          Modified and deleted files are protected.
        </p>
        <div>
          <label className="mb-1 block text-caption text-text-muted">Remote</label>
          <select
            value={remote}
            onChange={(e) => setRemote(e.target.value)}
            className="w-full rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 text-xs text-text"
          >
            {remotes.map((r) => (
              <option key={r.name} value={r.name}>
                {r.name}
              </option>
            ))}
          </select>
        </div>
        {loading && (
          <div className="flex items-center gap-2 text-text-muted">
            <Loader2 size={13} className="animate-spin text-accent-icon" />
            Checking working tree safety and missing objects…
          </div>
        )}
        {error && (
          <div className="rounded border border-danger-border bg-danger-soft p-2 text-danger-text">
            {error}
          </div>
        )}
        {preview && !loading && (
          <div className="space-y-2 text-caption">
            <dl className="grid grid-cols-[140px_1fr] gap-y-1">
              <dt className="text-text-faint">Endpoint</dt>
              <dd className="break-all font-mono text-text">
                {preview.endpointDisplay ?? "—"}
              </dd>
              <dt className="text-text-faint">Proxy policy</dt>
              <dd className="text-text">{preview.proxyInfo.source}</dd>
              <dt className="text-text-faint">Eligible pointer files</dt>
              <dd className="text-success-text">{preview.eligiblePaths.length}</dd>
              <dt className="text-text-faint">Missing from cache</dt>
              <dd className="text-warning-text">{preview.missingCachePaths.length}</dd>
              <dt className="text-text-faint">Protected (modified)</dt>
              <dd className="text-text-secondary">{preview.protectedModifiedPaths.length}</dd>
              <dt className="text-text-faint">Protected (deleted)</dt>
              <dd className="text-text-secondary">{preview.protectedDeletedPaths.length}</dd>
            </dl>
            {preview.blockReason && (
              <div className="rounded border border-danger-border bg-danger-soft p-2 text-danger-text">
                {preview.blockReason}
              </div>
            )}
            {preview.warnings.map((w) => (
              <div
                key={w}
                className="rounded border border-warning-border bg-warning-soft p-2 text-warning-text"
              >
                {w}
              </div>
            ))}
          </div>
        )}
      </div>
    </ModalFrame>
  );
}
