import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Info,
  Loader2,
  Save,
  ShieldCheck,
} from "lucide-react";
import { conflictLabel } from "@/lib/format";
import type { ConflictFile, MergeDocument } from "@/lib/types";
import type { ConflictProgress } from "./conflictModel";

interface ConflictToolbarProps {
  file: ConflictFile;
  doc: MergeDocument | null;
  progress: ConflictProgress | null;
  dirty: boolean;
  busy: "save" | "resolve" | "whole" | null;
  onPrev: () => void;
  onNext: () => void;
  onSave: () => void;
  onSaveResolve: () => void;
  onClose: () => void;
}

export function ConflictToolbar({
  file,
  doc,
  progress,
  dirty,
  busy,
  onPrev,
  onNext,
  onSave,
  onSaveResolve,
  onClose,
}: ConflictToolbarProps) {
  const disabled = busy !== null;
  return (
    <header className="shrink-0 border-b border-slate-800 bg-[var(--tine-panel)]">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            disabled={disabled}
            onClick={onClose}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-slate-600 hover:text-white disabled:opacity-40"
            title="Back to Local Changes (Esc)"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Conflicts
          </button>
          <span
            className="min-w-0 max-w-[48vw] truncate font-mono text-xs font-medium text-slate-100"
            title={file.path}
          >
            {file.path}
          </span>
          <span className="hidden xl:inline shrink-0 rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-200">
            {conflictLabel(file.conflictKind)}
          </span>
          <span
            className="hidden shrink-0 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 xl:inline"
            title={file.sources.operationLabel}
          >
            {file.sources.operationLabel}
          </span>
          {dirty && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-200">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
              Unsaved
            </span>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {progress && (
            <span
              className="mr-1 max-w-[135px] truncate xl:max-w-none rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300"
              title={progress.manualMapping ? "Manual resolution required" : `${progress.remaining} conflicts remaining`}
            >
              {progress.manualMapping
                ? `${progress.total} blocks · manual`
                : `${progress.resolved}/${progress.total} resolved`}
            </span>
          )}
          <div className="flex items-center overflow-hidden rounded-md border border-slate-700 bg-slate-900">
            <button
              type="button"
              disabled={disabled || !doc || doc.blocks.length === 0}
              onClick={onPrev}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40"
              title="Previous conflict (Shift+F7)"
            >
              <ChevronUp className="h-3.5 w-3.5" />
              Prev
            </button>
            <span className="h-4 w-px bg-slate-700" />
            <button
              type="button"
              disabled={disabled || !doc || doc.blocks.length === 0}
              onClick={onNext}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40"
              title="Next conflict (F7)"
            >
              Next
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          </div>
          <button
            type="button"
            disabled={disabled || !doc}
            onClick={onSave}
            className="inline-flex items-center gap-1 rounded-md border border-slate-600 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-100 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
            title="Save result to working tree without resolving (Ctrl/Cmd+S)"
          >
            {busy === "save" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save
          </button>
          <button
            type="button"
            disabled={disabled || !doc}
            onClick={onSaveResolve}
            className="inline-flex items-center gap-1 rounded-md bg-emerald-400 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-40"
            title="Save and mark this file resolved"
          >
            {busy === "resolve" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" />
            )}
            Save & Mark Resolved
          </button>
        </div>
      </div>

      {doc && (
        <div className="hidden min-[1200px]:flex items-center gap-2 border-t border-slate-800/80 px-3 py-1 text-[10px] text-slate-500">
          <Info className="h-3 w-3 shrink-0" />
          <span className="truncate" title={file.sources.note}>
            {file.sources.ours.title} · {file.sources.ours.description}
            {"  ↔  "}
            {file.sources.theirs.title} · {file.sources.theirs.description}
          </span>
          {progress?.allResolved && (
            <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-emerald-300">
              <Check className="h-3 w-3" />
              All conflict blocks resolved
            </span>
          )}
        </div>
      )}
    </header>
  );
}
