import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Loader2, Pencil, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { refreshRepo } from "@/lib/repoRefresh";
import type { AppError, RebaseMessageRequest } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";

interface RebaseMessageDialogProps {
  repoId: string;
  request: RebaseMessageRequest;
}

function titleFor(request: RebaseMessageRequest): string {
  switch (request.kind) {
    case "reword":
      return "Edit Commit Message (Reword)";
    case "squash":
      return "Edit Combined Commit Message (Squash)";
    case "other":
      return "Confirm Commit Message";
  }
}

export function RebaseMessageDialog({ repoId, request }: RebaseMessageDialogProps) {
  const queryClient = useQueryClient();
  const setLastError = (error: AppError | null) =>
    useUiStore.getState().setRepoError(repoId, error);
  const [content, setContent] = useState(request.content);
  const [submitting, setSubmitting] = useState(false);
  const [confirmAbort, setConfirmAbort] = useState(false);
  const [aborting, setAborting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  const busy = submitting || aborting;
  const hasContent = content.split("\n").some((line) => {
    const trimmed = line.trimStart();
    return trimmed.trimEnd().length > 0 && !trimmed.startsWith("#");
  });

  const handleSubmit = async () => {
    if (busy || !hasContent) return;
    setSubmitting(true);
    setLocalError(null);
    setLastError(null);
    try {
      const state = await ipc.submitRebaseMessage(repoId, {
        requestId: request.id,
        content,
      });
      queryClient.setQueryData(["repo", repoId, "rebaseState"], state);
      await refreshRepo(queryClient, repoId, true);
      void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
    } catch (err) {
      const error = normalizeAppError(err);
      setLocalError(error.message);
      setLastError(error);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAbort = async () => {
    if (busy) return;
    setAborting(true);
    setLocalError(null);
    setLastError(null);
    try {
      const state = await ipc.cancelRebase(repoId);
      queryClient.setQueryData(["repo", repoId, "rebaseState"], state);
      await refreshRepo(queryClient, repoId, true);
      void queryClient.invalidateQueries({ queryKey: ["commandLog"] });
    } catch (err) {
      const error = normalizeAppError(err);
      setLocalError(error.message);
      setLastError(error);
    } finally {
      setAborting(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      void handleSubmit();
    }
  };

  const commitLabel = request.commitShortOid
    ? `${request.commitShortOid}${request.commitSubject ? ` · ${request.commitSubject}` : ""}`
    : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="rebase-message-title"
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-[var(--tine-panel)] shadow-2xl"
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-800 px-4 py-3">
          <div className="min-w-0">
            <h2
              id="rebase-message-title"
              className="flex items-center gap-2 text-sm font-semibold text-white"
            >
              <Pencil className="h-4 w-4 text-sky-400" />
              {titleFor(request)}
            </h2>
            {commitLabel && (
              <p className="mt-1 truncate font-mono text-[11px] text-slate-400">
                {commitLabel}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirmAbort(true)}
            aria-label="Close and abort rebase"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <p className="mb-2 text-[11px] text-slate-400">
            Git is paused waiting for this commit message. Lines starting with{" "}
            <code className="rounded bg-slate-800 px-1">#</code> are ignored by Git.
            Press <kbd className="rounded bg-slate-800 px-1">Ctrl+Enter</kbd> to
            continue.
          </p>

          {localError && (
            <div
              role="alert"
              className="mb-3 rounded-md border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-100"
            >
              {localError}
            </div>
          )}

          <textarea
            ref={textareaRef}
            value={content}
            onChange={(event) => {
              setContent(event.target.value);
              setLocalError(null);
              if (confirmAbort) setConfirmAbort(false);
            }}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            rows={14}
            aria-label="Commit message"
            className="w-full resize-y rounded-md border border-slate-700 bg-slate-900 p-2.5 font-mono text-xs leading-5 text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500/70"
          />

          {confirmAbort && (
            <div className="mt-3 flex items-start gap-2 rounded-md border border-rose-500/40 bg-rose-950/35 px-3 py-2 text-[11px] text-rose-100">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <div>
                <p className="font-medium text-rose-200">Abort this rebase?</p>
                <p className="mt-0.5 text-rose-100/85">
                  Cancelling the message editor aborts the entire in-progress rebase
                  and restores the branch to its original state.
                </p>
              </div>
            </div>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-800 bg-slate-950/70 px-4 py-3">
          <div className="text-[11px] text-slate-500">
            {!hasContent
              ? "Commit message cannot be empty"
              : `${content.length.toLocaleString()} characters`}
          </div>
          <div className="flex items-center gap-2">
            {confirmAbort ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmAbort(false)}
                  className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                >
                  Keep Editing
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleAbort()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-50"
                >
                  {aborting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Confirm Abort Rebase
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmAbort(true)}
                  className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                >
                  Abort Rebase
                </button>
                <button
                  type="button"
                  disabled={busy || !hasContent}
                  onClick={() => void handleSubmit()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
                >
                  {submitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  Save & Continue
                </button>
              </>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
