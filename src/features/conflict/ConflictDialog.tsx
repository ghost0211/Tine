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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && onCancel && !busy) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${wide ? "max-w-2xl" : "max-w-md"} rounded-xl border bg-[var(--tine-panel)] text-xs text-slate-200 shadow-2xl ${
          tone === "danger"
            ? "border-rose-500/50"
            : tone === "warning"
              ? "border-amber-500/40"
              : "border-slate-700"
        }`}
      >
        <header className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            {tone !== "default" && (
              <AlertTriangle
                className={`h-4 w-4 ${tone === "danger" ? "text-rose-400" : "text-amber-400"}`}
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
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </header>
        <div className="space-y-3 px-4 py-4 leading-5 text-slate-300">
          {children}
        </div>
        {footer && (
          <footer className="flex flex-wrap justify-end gap-2 border-t border-slate-800 px-4 py-3">
            {footer}
          </footer>
        )}
      </div>
    </div>
  );
}

export const dialogSecondaryButton =
  "rounded-md border border-slate-600 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40";
export const dialogPrimaryButton =
  "rounded-md bg-emerald-400 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-300 disabled:opacity-40";
export const dialogDangerButton =
  "rounded-md bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-40";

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
      <p className="rounded-md border border-amber-500/30 bg-amber-950/25 p-2.5 text-[11px] text-amber-100">
        Your editor content has not been overwritten. You can copy it first,
        then reload the latest conflict from disk to continue safely. Saving
        again with the old snapshot will be rejected.
      </p>
    </ConflictDialog>
  );
}
