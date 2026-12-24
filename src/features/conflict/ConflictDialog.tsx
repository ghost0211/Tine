import { useEffect, type ReactNode } from "react";
import { AlertTriangle, X } from "lucide-react";
import type { AppError } from "@/lib/types";

interface ConflictDialogProps {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onCancel?: () => void;
  busy?: boolean;
  wide?: boolean;
  tone?: "default" | "danger" | "warning";
}

export function ConflictDialog({
  title,
  children,
  footer,
  onCancel,
  busy = false,
  wide = false,
  tone = "default",
}: ConflictDialogProps) {
  useEffect(() => {
    if (!onCancel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onCancel]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && onCancel && !busy) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${wide ? "max-w-2xl" : "max-w-md"} rounded-xl border bg-panel text-xs text-text shadow-2xl ${
          tone === "danger"
            ? "border-danger-border"
            : tone === "warning"
              ? "border-warning-border"
              : "border-border-strong"
        }`}
      >
        <header className="flex items-center justify-between border-b border-border bg-chrome px-4 py-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-text-strong">
            {tone !== "default" && (
              <AlertTriangle
                className={`h-4 w-4 ${tone === "danger" ? "text-danger-icon" : "text-warning-icon"}`}
              />
            )}
            {title}
          </h2>
          {onCancel && (
            <button
              type="button"
              disabled={busy}
              aria-label="Close dialog"
              onClick={onCancel}
              className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </header>
        <div className="space-y-3 px-4 py-4 leading-5 text-text-secondary">
          {children}
        </div>
        {footer && (
          <footer className="flex flex-wrap justify-end gap-2 border-t border-border bg-chrome px-4 py-3">
            {footer}
          </footer>
        )}
      </div>
    </div>
  );
}

export const dialogSecondaryButton =
  "rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs font-medium text-text hover:bg-control-hover hover:text-text-strong disabled:opacity-40";
export const dialogPrimaryButton =
  "rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover disabled:opacity-40";
export const dialogDangerButton =
  "rounded-md bg-danger-solid px-3 py-1.5 text-xs font-semibold text-danger-fg hover:bg-danger-solid-hover disabled:opacity-40";

export function StaleSnapshotDialog({
  error,
  onKeepEditing,
  onReload,
  onCopy,
  hasEditorContent,
}: {
  error: AppError;
  onKeepEditing: () => void;
  onReload: () => void;
  onCopy?: () => void;
  hasEditorContent?: boolean;
}) {
  return (
    <ConflictDialog
      title="Conflict changed on disk"
      tone="warning"
      onCancel={onKeepEditing}
      footer={
        <>
          <button type="button" onClick={onKeepEditing} className={dialogSecondaryButton}>
            Keep Editing
          </button>
          {onCopy && hasEditorContent && (
            <button type="button" onClick={onCopy} className={dialogSecondaryButton}>
              Copy My Result
            </button>
          )}
          <button type="button" onClick={onReload} className={dialogPrimaryButton}>
            Reload from Disk
          </button>
        </>
      }
    >
      <p>{error.message}</p>
      <p className="rounded-md border border-warning-border bg-warning-soft p-2.5 text-caption text-warning-text">
        Your editor content has not been overwritten. You can copy it first,
        then reload the latest conflict from disk to continue safely. Saving
        again with the old snapshot will be rejected.
      </p>
    </ConflictDialog>
  );
}
