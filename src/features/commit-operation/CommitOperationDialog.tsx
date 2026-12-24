import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Copy,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Info,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { formatExactDate } from "@/lib/format";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { refreshRelatedWorktrees } from "@/lib/repoRefresh";
import type {
  AppError,
  CommitOperationKind,
  CommitOperationPreview,
  CommitOperationResult,
  RebaseStateResponse,
} from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";
import {
  buildExecuteRequest,
  samePreviewDestination,
  buildPreviewRequest,
  canSubmitCommitOperation,
  classifyCommitOperationError,
  effectiveCommitOperationBlockers,
  makeOperationTarget,
  operationKindLabel,
  shouldAcceptPreviewResponse,
  SubmitGate,
  type CommitOperationErrorView,
} from "./commitOperation";
import { dialogSecondaryButton } from "@/features/conflict/ConflictDialog";

interface CommitOperationDialogProps {
  repoId: string;
  kind: CommitOperationKind;
  sourceOid: string;
  onClose: () => void;
  onResult: (result: CommitOperationResult) => void;
}

const primaryButton =
  "inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled";

export function CommitOperationDialog({
  repoId,
  kind,
  sourceOid,
  onClose,
  onResult,
}: CommitOperationDialogProps) {
  const queryClient = useQueryClient();
  const activeRepoId = useUiStore((s) => s.activeRepoId);
  const setLastError = (error: AppError | null) =>
    useUiStore.getState().setRepoError(repoId, error);
  const target = useMemo(
    () => makeOperationTarget(repoId, kind, sourceOid),
    [repoId, kind, sourceOid],
  );
  const label = operationKindLabel(kind);

  const [preview, setPreview] = useState<CommitOperationPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(true);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [mainlineParent, setMainlineParent] = useState<number | null>(null);
  const [recordSource, setRecordSource] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<{
    view: CommitOperationErrorView;
    error: AppError;
  } | null>(null);

  const seqRef = useRef(0);
  const submitGateRef = useRef(new SubmitGate());
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const busyRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const busy = submitting || previewLoading;
  busyRef.current = submitting;

  const loadPreview = useCallback(
    async (parent: number | null = null, previous?: CommitOperationPreview) => {
      const seq = ++seqRef.current;
      setPreviewLoading(true);
      setPreviewError(null);
      try {
        const request = buildPreviewRequest(target, parent);
        const data = await ipc.previewCommitOperation(target.repoId, request);
        if (
          !shouldAcceptPreviewResponse(
            { seq, repoId: target.repoId, target },
            seqRef.current,
            useUiStore.getState().activeRepoId,
            target,
          )
        ) {
          return;
        }
        if (previous && !samePreviewDestination(previous, data)) {
          throw new Error("The target branch or HEAD changed. Retry the preview and review the new target.");
        }
        setPreview(data);
        setMainlineParent(parent);
      } catch (err) {
        if (seq !== seqRef.current) return;
        setPreview(null);
        setPreviewError(normalizeAppError(err).message);
      } finally {
        if (seq === seqRef.current) setPreviewLoading(false);
      }
    },
    [target],
  );

  useEffect(() => {
    setPreview(null);
    setMainlineParent(null);
    setRecordSource(false);
    setLocalError(null);
    setPreviewError(null);
    setSubmitting(false);
    submitGateRef.current = new SubmitGate();
    void loadPreview();
    return () => {
      seqRef.current += 1;
    };
  }, [loadPreview]);

  useEffect(() => {
    if (activeRepoId && activeRepoId !== repoId) {
      onCloseRef.current();
    }
  }, [activeRepoId, repoId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (busyRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.offsetParent !== null);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  useEffect(() => {
    if (previewLoading && preview) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.contains(document.activeElement)) {
      const firstFocusable = dialog.querySelector<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      );
      (firstFocusable ?? dialog).focus();
    }
  }, [preview, previewLoading]);

  const blockers = useMemo(
    () =>
      preview
        ? effectiveCommitOperationBlockers(preview, mainlineParent)
        : [],
    [preview, mainlineParent],
  );
  const canExecute = canSubmitCommitOperation(preview, mainlineParent, busy);
  const disabledReason =
    blockers.map((blocker) => blocker.message).join(" ") ||
    (busy ? "Waiting for the current step to finish." : "");

  const handleCopySha = () => {
    const oid = preview?.sourceOid ?? sourceOid;
    void ipc.copyText(oid).catch((err) => {
      setLastError(normalizeAppError(err));
    });
  };

  const handleExecute = async () => {
    if (!canExecute || !preview || useUiStore.getState().activeRepoId !== repoId) {
      return;
    }
    if (!submitGateRef.current.tryAcquire()) return;
    setSubmitting(true);
    setLocalError(null);
    setLastError(null);
    let result: CommitOperationResult | null = null;
    try {
      const request = buildExecuteRequest(preview, mainlineParent, recordSource);
      result = await ipc.executeCommitOperation(repoId, request);
      const state: RebaseStateResponse = {
        operation: result.operation,
        pendingPlan: null,
        pendingMessage: null,
        busy: false,
        sessionActive: false,
        outcome: null,
      };
      queryClient.setQueryData(["repo", repoId, "rebaseState"], state);
      await refreshRelatedWorktrees(queryClient, repoId, true);
      void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
    } catch (err) {
      const error = normalizeAppError(err);
      const view = classifyCommitOperationError(error);
      setLocalError({ view, error });
      // Git may have changed the index or started a sequencer even on failure.
      void refreshRelatedWorktrees(queryClient, repoId, true);
      void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
      if (useUiStore.getState().activeRepoId === repoId) {
        await loadPreview();
      }
    } finally {
      submitGateRef.current.release();
      setSubmitting(false);
    }
    if (result) onResult(result);
  };

  const isMerge = preview?.requiresMainlineParent ?? false;
  const hasPreview = preview !== null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-overlay p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="commit-operation-title"
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border-strong bg-panel text-xs text-text shadow-2xl outline-none"
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2
              id="commit-operation-title"
              className="flex items-center gap-2 text-sm font-semibold text-text-strong"
            >
              {kind === "cherryPick" ? (
                <GitCommitHorizontal className="h-4 w-4 shrink-0 text-accent-icon" />
              ) : (
                <RotateCcw className="h-4 w-4 shrink-0 text-danger-icon" />
              )}
              {label} commit
              {preview && (
                <span className="font-mono text-caption font-normal text-text-muted">
                  {preview.sourceShortOid}
                </span>
              )}
            </h2>
            <p className="mt-1 text-caption text-text-muted">
              {kind === "cherryPick"
                ? "Apply the selected commit's changes as a new commit on the current branch."
                : "Create a new commit that reverses the selected commit's changes."}
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label={`Close ${label} dialog`}
            className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {previewLoading && !preview ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-accent-icon" />
              Loading commit details...
            </div>
          ) : previewError ? (
            <div className="space-y-3 py-4">
              <div
                role="alert"
                className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-danger-text"
              >
                <p className="font-medium">Unable to preview this commit</p>
                <p className="mt-0.5 text-caption">{previewError}</p>
              </div>
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={() => void loadPreview()}
                  className={dialogSecondaryButton}
                >
                  Retry Preview
                </button>
              </div>
            </div>
          ) : preview ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <InfoCell label="Operation" value={label} />
                <InfoCell
                  label="Target branch"
                  value={
                    preview.targetBranch ? (
                      <span className="inline-flex items-center gap-1 text-accent-text">
                        <GitBranch className="h-3 w-3" />
                        {preview.targetBranch}
                      </span>
                    ) : (
                      "Detached HEAD"
                    )
                  }
                />
                <InfoCell
                  label="Current HEAD"
                  value={
                    <span className="font-mono" title={preview.targetHeadOid ?? undefined}>
                      {preview.targetHeadShortOid ?? "unborn"}
                    </span>
                  }
                />
                <InfoCell
                  label="Author"
                  value={
                    <span title={`${preview.sourceAuthorName} <${preview.sourceAuthorEmail}>`}>
                      {preview.sourceAuthorName}
                    </span>
                  }
                />
                <InfoCell
                  label="Commit time"
                  value={formatExactDate(preview.sourceCommitTime)}
                />
                <InfoCell
                  label="Commit type"
                  value={
                    preview.isMerge
                      ? "Merge commit"
                      : preview.isRoot
                        ? "Root commit"
                        : "Regular commit"
                  }
                />
              </div>

              <div className="rounded-md border border-border bg-surface p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-micro font-semibold tracking-wider text-text-faint uppercase">
                      Source commit
                    </div>
                    <p className="mt-1 text-sm font-medium break-words text-text-strong">
                      {preview.sourceSubject || "(no commit message)"}
                    </p>
                    <p className="mt-1 text-caption text-text-muted">
                      {preview.sourceAuthorName}{" "}
                      <span className="text-text-faint">
                        &lt;{preview.sourceAuthorEmail}&gt;
                      </span>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopySha}
                    title="Copy full commit SHA"
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-border-strong bg-control-bg px-2 py-1 font-mono text-caption text-text-secondary hover:bg-control-hover hover:text-text-strong"
                  >
                    <Copy className="h-3 w-3" />
                    {preview.sourceShortOid}
                  </button>
                </div>
                <div className="mt-2 flex items-center gap-1.5 text-micro text-text-faint">
                  <span className="shrink-0">Full SHA</span>
                  <code
                    className="min-w-0 flex-1 break-all font-mono text-text-muted"
                    title={preview.sourceOid}
                  >
                    {preview.sourceOid}
                  </code>
                </div>
              </div>

              {isMerge && (
                <fieldset className="rounded-md border border-warning-border bg-warning-soft p-3">
                  <legend className="flex items-center gap-1.5 px-1 text-caption font-semibold text-warning-text">
                    <GitMerge className="h-3.5 w-3.5 text-warning-icon" />
                    Mainline Parent
                  </legend>
                  <p className="text-caption leading-5 text-warning-text">
                    This is a merge commit with {preview.parents.length} parents. Git needs
                    to know which parent is the mainline:{" "}
                    {kind === "cherryPick"
                      ? "the changes brought in from the other parent(s) are applied."
                      : "the changes introduced relative to this parent are reverted."}
                  </p>
                  <div
                    role="radiogroup"
                    aria-label="Mainline parent"
                    className="mt-2 space-y-1.5"
                  >
                    {preview.parents.map((parent) => {
                      const selected = mainlineParent === parent.number;
                      return (
                        <label
                          key={parent.number}
                          className={`flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-2 transition ${
                            selected
                              ? "border-selected-border bg-selected"
                              : "border-border bg-surface hover:border-border-strong"
                          }`}
                        >
                          <input
                            type="radio"
                            name="mainline-parent"
                            value={parent.number}
                            checked={selected}
                            disabled={busy}
                            onChange={() => void loadPreview(parent.number, preview)}
                            className="mt-0.5 h-3.5 w-3.5 accent-accent"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-text-strong">
                                Parent {parent.number}
                              </span>
                              <span className="font-mono text-caption text-text-muted">
                                {parent.shortOid}
                              </span>
                              {parent.refs.map((ref) => (
                                <span
                                  key={ref.fullName}
                                  className="rounded border border-border-strong bg-surface-subtle px-1 py-0.5 text-micro text-text-secondary"
                                >
                                  {ref.name}
                                </span>
                              ))}
                            </span>
                            <span className="mt-0.5 block truncate text-caption text-text-secondary">
                              {parent.subject || "(no commit message)"}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                  {!mainlineParent && (
                    <p className="mt-2 flex items-center gap-1.5 text-caption text-warning-text">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning-icon" />
                      Select a mainline parent to continue.
                    </p>
                  )}
                  {kind === "revert" && (
                    <p className="mt-2 rounded border border-danger-border bg-danger-soft px-2.5 py-2 text-caption leading-5 text-danger-text">
                      Reverting a merge commit can affect future merges of the same
                      branch: Git records a revert against the selected mainline parent
                      and may reapply the reverted changes when the branch is merged
                      again, unless you revert the revert or resolve the conflict.
                    </p>
                  )}
                </fieldset>
              )}

              {(!isMerge || mainlineParent !== null) && !previewLoading && (
                <div className="rounded-md border border-border bg-surface p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-medium text-text">
                      <FileText className="h-3.5 w-3.5 text-text-muted" />
                      {preview.changedFiles.length} changed file
                      {preview.changedFiles.length === 1 ? "" : "s"}
                    </span>
                    <span className="font-mono text-caption">
                      {preview.changedFiles.length > 0 ? (
                        <>
                          <span className="text-diff-add-sign">+{preview.additions}</span>{" "}
                          <span className="text-diff-del-sign">-{preview.deletions}</span>
                        </>
                      ) : (
                        <span className="text-text-faint">No changes</span>
                      )}
                    </span>
                  </div>
                  {preview.changedFiles.length > 0 && (
                    <ul className="mt-2 max-h-28 space-y-1 overflow-y-auto border-t border-border pt-2">
                      {preview.changedFiles.map((file) => (
                        <li
                          key={`${file.path}-${file.origPath ?? ""}`}
                          className="flex items-center gap-2 text-caption"
                        >
                          <span className="min-w-0 flex-1 truncate font-mono text-text-secondary">
                            {file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                          </span>
                          {file.isBinary ? (
                            <span className="text-micro text-text-faint">binary</span>
                          ) : (
                            <span className="shrink-0 font-mono text-micro">
                              {file.additions !== null && (
                                <span className="text-diff-add-sign">+{file.additions}</span>
                              )}{" "}
                              {file.deletions !== null && (
                                <span className="text-diff-del-sign">-{file.deletions}</span>
                              )}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {preview.isRoot && (
                <p className="flex items-start gap-2 rounded-md border border-border bg-surface px-3 py-2 text-caption text-text-secondary">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-info-icon" />
                  This is a root commit with no parents, so no mainline parent is
                  required.
                </p>
              )}

              {kind === "cherryPick" && preview.supportsRecordSource && (
                <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border bg-surface px-3 py-2 text-caption text-text">
                  <input
                    type="checkbox"
                    checked={recordSource}
                    disabled={submitting}
                    onChange={(event) => setRecordSource(event.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 accent-accent"
                  />
                  <span>
                    <span className="font-medium text-text-strong">
                      Record source commit in message (-x)
                    </span>
                    <span className="mt-0.5 block text-text-muted">
                      Appends “(cherry picked from commit{" "}
                      <span className="font-mono">{preview.sourceOid.slice(0, 7)}</span>…)” to
                      the new commit message.
                    </span>
                  </span>
                </label>
              )}

              <div className="rounded-md border border-border bg-surface px-3 py-2 text-caption leading-5 text-text-secondary">
                {kind === "cherryPick" ? (
                  <p>
                    A new commit will be created on{" "}
                    <span className="font-semibold text-text-strong">
                      {preview.targetBranch ?? "the current branch"}
                    </span>{" "}
                    above <span className="font-mono">{preview.targetHeadShortOid ?? "HEAD"}</span>.
                    The source commit and its branch stay unchanged.
                    {preview.isMerge && " Only the changes relative to the selected mainline parent are applied."}
                  </p>
                ) : (
                  <p>
                    A new reverse commit will be created on{" "}
                    <span className="font-semibold text-text-strong">
                      {preview.targetBranch ?? "the current branch"}
                    </span>{" "}
                    above <span className="font-mono">{preview.targetHeadShortOid ?? "HEAD"}</span>.
                    The original commit and earlier history are preserved.
                    {preview.isMerge && " Only the changes relative to the selected mainline parent are reverted."}
                  </p>
                )}
              </div>

              {localError && (
                <div
                  role="alert"
                  className={`rounded-md border px-3 py-2 text-caption ${
                    localError.view.kind === "stalePreview" ||
                    localError.view.kind === "blocked"
                      ? "border-warning-border bg-warning-soft text-warning-text"
                      : "border-danger-border bg-danger-soft text-danger-text"
                  }`}
                >
                  <p className="font-semibold">{localError.view.title}</p>
                  <p className="mt-0.5">{localError.view.message}</p>
                  {localError.error.command && (
                    <p className="mt-1 truncate font-mono text-micro opacity-80">
                      $ {localError.error.command}
                    </p>
                  )}
                </div>
              )}

              {blockers.length > 0 && (
                <div
                  role="alert"
                  className="rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-caption text-warning-text"
                >
                  <p className="flex items-center gap-1.5 font-semibold text-warning-text">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning-icon" />
                    This operation is currently blocked
                  </p>
                  <ul className="mt-1 space-y-0.5">
                    {blockers.map((blocker) => (
                      <li key={`${blocker.code}-${blocker.message}`} className="flex gap-1.5">
                        <ChevronRight className="mt-0.5 h-3 w-3 shrink-0 text-warning-icon" />
                        <span>{blocker.message}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : null}
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-chrome px-4 py-3">
          <div className="min-w-0 flex-1 text-caption">
            {previewLoading ? (
              <span className="inline-flex items-center gap-1.5 text-text-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-icon" />
                Checking repository state...
              </span>
            ) : !hasPreview ? (
              <span className="text-text-faint">No commit preview available.</span>
            ) : blockers.length > 0 ? (
              <span className="text-warning-text">Resolve the items above to continue.</span>
            ) : (
              <span className="text-text-muted">
                Ready to {kind === "cherryPick" ? "cherry-pick" : "revert"} onto{" "}
                <span className="font-mono text-text-secondary">
                  {preview?.targetBranch ?? "current branch"}
                </span>
                .
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className={dialogSecondaryButton}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canExecute}
              title={!canExecute ? disabledReason : undefined}
              onClick={() => void handleExecute()}
              className={primaryButton}
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              {submitting ? (kind === "cherryPick" ? "Cherry-picking..." : "Reverting...") : label}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

function InfoCell({
  label,
  value,
}: {
  label: string;
  value: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-md border border-border bg-surface px-2.5 py-1.5">
      <div className="text-micro tracking-wide text-text-faint uppercase">{label}</div>
      <div className="mt-0.5 truncate text-caption font-medium text-text">{value}</div>
    </div>
  );
}
