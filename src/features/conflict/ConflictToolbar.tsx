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
import { useI18n } from "@/i18n";
import { conflictLabel } from "@/lib/format";
import type { ConflictFile, MergeDocument } from "@/lib/types";
import {
  formatWithShortcut,
  useCommandShortcutLabel,
} from "@/stores/settingsStore";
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
  const { t } = useI18n();
  const disabled = busy !== null;
  const prevShortcut = useCommandShortcutLabel("conflict.previous");
  const nextShortcut = useCommandShortcutLabel("conflict.next");
  const saveShortcut = useCommandShortcutLabel("conflict.save");
  const saveResolveShortcut = useCommandShortcutLabel("conflict.saveAndResolve");
  return (
    <header className="shrink-0 border-b border-border bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            disabled={disabled}
            onClick={onClose}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border-strong bg-control-bg px-2 py-1 text-caption text-text-secondary hover:bg-control-hover hover:text-text-strong disabled:opacity-40"
            title={t("conflict.backTooltip")}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {t("conflict.backButton")}
          </button>
          <span
            className="min-w-0 max-w-[48vw] truncate font-mono text-xs font-medium text-text-strong"
            title={file.path}
          >
            {file.path}
          </span>
          <span className="hidden xl:inline shrink-0 rounded border border-danger-border bg-danger-soft px-1.5 py-0.5 text-micro font-medium text-danger-text">
            {conflictLabel(file.conflictKind)}
          </span>
          <span
            className="hidden shrink-0 rounded border border-border-strong bg-surface px-1.5 py-0.5 text-micro text-text-secondary xl:inline"
            title={file.sources.operationLabel}
          >
            {file.sources.operationLabel}
          </span>
          {dirty && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-micro text-warning-text">
              <span className="h-1.5 w-1.5 rounded-full bg-warning-solid" />
              {t("common.unsaved")}
            </span>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {progress && (
            <span
              className="mr-1 max-w-[135px] truncate xl:max-w-none rounded border border-border-strong bg-surface px-2 py-1 text-caption text-text-secondary"
              title={
                progress.manualMapping
                  ? t("conflict.manualMappingTooltip")
                  : t("conflict.remainingTooltip", { count: progress.remaining })
              }
            >
              {progress.manualMapping
                ? t("conflict.progressManual", { total: progress.total })
                : t("conflict.progressResolved", {
                    resolved: progress.resolved,
                    total: progress.total,
                  })}
            </span>
          )}
          <div className="flex items-center overflow-hidden rounded-md border border-border-strong bg-control-bg">
            <button
              type="button"
              disabled={disabled || !doc || doc.blocks.length === 0}
              onClick={onPrev}
              className="inline-flex items-center gap-1 px-2 py-1 text-caption text-text-secondary hover:bg-control-hover hover:text-text-strong disabled:opacity-40"
              title={formatWithShortcut(t("conflict.prevBlock"), prevShortcut)}
            >
              <ChevronUp className="h-3.5 w-3.5" />
              {t("common.prev")}
            </button>
            <span className="h-4 w-px bg-border" />
            <button
              type="button"
              disabled={disabled || !doc || doc.blocks.length === 0}
              onClick={onNext}
              className="inline-flex items-center gap-1 px-2 py-1 text-caption text-text-secondary hover:bg-control-hover hover:text-text-strong disabled:opacity-40"
              title={formatWithShortcut(t("conflict.nextBlock"), nextShortcut)}
            >
              {t("common.next")}
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          </div>
          <button
            type="button"
            disabled={disabled || !doc}
            onClick={onSave}
            className="inline-flex items-center gap-1 rounded-md border border-border-strong bg-control-bg px-2.5 py-1 text-caption font-medium text-text hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-40"
            title={formatWithShortcut(t("conflict.saveTooltip"), saveShortcut)}
          >
            {busy === "save" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            {t("common.save")}
          </button>
          <button
            type="button"
            disabled={disabled || !doc}
            onClick={onSaveResolve}
            className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-caption font-semibold text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
            title={formatWithShortcut(
              t("conflict.saveAndResolveTooltip"),
              saveResolveShortcut,
            )}
          >
            {busy === "resolve" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" />
            )}
            {t("conflict.saveAndResolve")}
          </button>
        </div>
      </div>

      {doc && (
        <div className="hidden min-[1200px]:flex items-center gap-2 border-t border-border-subtle px-3 py-1 text-micro text-text-faint">
          <Info className="h-3 w-3 shrink-0" />
          <span className="truncate" title={file.sources.note}>
            {file.sources.ours.title} · {file.sources.ours.description}
            {"  ↔  "}
            {file.sources.theirs.title} · {file.sources.theirs.description}
          </span>
          {progress?.allResolved && (
            <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-success-text">
              <Check className="h-3 w-3" />
              {t("conflict.allBlocksResolved")}
            </span>
          )}
        </div>
      )}
    </header>
  );
}
