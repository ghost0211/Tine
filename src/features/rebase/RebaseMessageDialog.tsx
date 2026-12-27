import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Loader2, Pencil, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { formatLocalizedNumber, useI18n, type TranslateFn } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { refreshRepo } from "@/lib/repoRefresh";
import { formatShortcut, isImeEvent } from "@/lib/shortcutParser";
import type { AppError, RebaseMessageRequest } from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";

interface RebaseMessageDialogProps {
  repoId: string;
  request: RebaseMessageRequest;
}

function titleFor(request: RebaseMessageRequest, translate: TranslateFn): string {
  switch (request.kind) {
    case "reword":
      return translate("rebase.message.titleReword");
    case "squash":
      return translate("rebase.message.titleSquash");
    case "other":
      return translate("rebase.message.titleConfirm");
  }
}

export function RebaseMessageDialog({ repoId, request }: RebaseMessageDialogProps) {
  const { t, locale } = useI18n();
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
    if (isImeEvent(event) || event.repeat) return;
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      void handleSubmit();
    }
  };
  const submitShortcut = formatShortcut("Mod+Enter") ?? "Ctrl+Enter";

  const commitLabel = request.commitShortOid
    ? `${request.commitShortOid}${request.commitSubject ? ` · ${request.commitSubject}` : ""}`
    : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="rebase-message-title"
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border-strong bg-panel shadow-2xl"
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2
              id="rebase-message-title"
              className="flex items-center gap-2 text-sm font-semibold text-text-strong"
            >
              <Pencil className="h-4 w-4 text-info-icon" />
              {titleFor(request, t)}
            </h2>
            {commitLabel && (
              <p className="mt-1 truncate font-mono text-caption text-text-muted">
                {commitLabel}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirmAbort(true)}
            aria-label={t("rebase.message.closeAbortAria")}
            className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <p className="mb-2 text-caption text-text-muted">
            {t("rebase.message.hint", { shortcut: submitShortcut })}
          </p>

          {localError && (
            <div
              role="alert"
              className="mb-3 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-text"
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
            aria-label={t("rebase.message.ariaLabel")}
            className="w-full resize-y rounded-md border border-input-border bg-input-bg p-2.5 font-mono text-code leading-5 text-text placeholder:text-text-faint outline-none focus:border-focus-ring"
          />

          {confirmAbort && (
            <div className="mt-3 flex items-start gap-2 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-caption text-danger-text">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
              <div>
                <p className="font-medium text-danger-text">{t("rebase.message.abortTitle")}</p>
                <p className="mt-0.5 opacity-90">{t("rebase.message.abortBody")}</p>
              </div>
            </div>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-chrome px-4 py-3">
          <div className="text-caption text-text-faint">
            {!hasContent
              ? t("rebase.message.cannotBeEmpty")
              : t("rebase.message.charCount", {
                  count: formatLocalizedNumber(content.length, locale),
                })}
          </div>
          <div className="flex items-center gap-2">
            {confirmAbort ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmAbort(false)}
                  className="rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs font-medium text-text hover:bg-control-hover disabled:opacity-50"
                >
                  {t("common.keepEditing")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleAbort()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-danger-solid px-3 py-1.5 text-xs font-semibold text-danger-fg hover:bg-danger-solid-hover disabled:opacity-50"
                >
                  {aborting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t("rebase.message.confirmAbortButton")}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmAbort(true)}
                  className="rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs font-medium text-text-secondary hover:bg-control-hover disabled:opacity-50"
                >
                  {t("rebase.message.abortButton")}
                </button>
                <button
                  type="button"
                  disabled={busy || !hasContent}
                  onClick={() => void handleSubmit()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
                >
                  {submitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  {t("rebase.message.saveAndContinue")}
                </button>
              </>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
