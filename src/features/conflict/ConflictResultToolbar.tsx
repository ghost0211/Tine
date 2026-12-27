import { useEffect, useRef, useState } from "react";
import {
  ArrowDownAZ,
  CheckCircle2,
  ChevronDown,
  Eraser,
  FileCheck2,
  GitMerge,
  Redo2,
  Replace,
  RotateCcw,
  Search,
  Undo2,
  Unlink,
  Columns3,
} from "lucide-react";
import { useI18n } from "@/i18n";
import { formatShortcut } from "@/lib/shortcutParser";
import type { ConflictSide, DocumentMapping } from "@/lib/types";
import {
  formatWithShortcut,
  useCommandShortcutLabel,
} from "@/stores/settingsStore";
import type {
  BlockChoice,
  BlockMeta,
  BlockStatus,
} from "./conflictModel";

interface ConflictResultToolbarProps {
  mapping: DocumentMapping;
  activeBlock: BlockMeta | null;
  activeStatus: BlockStatus;
  canBlockActions: boolean;
  canBatchActions: boolean;
  activeBlockNumber: number;
  activeBlockCount: number;
  baseAvailable: boolean;
  showBase: boolean;
  eolLabel: string;
  bom: boolean;
  syncScroll: boolean;
  canUseOurs: boolean;
  canUseTheirs: boolean;
  disabled: boolean;
  canResetToMerge: boolean;
  onAccept: (choice: BlockChoice) => void;
  onMarkResolved: (resolved: boolean) => void;
  onResetBlock: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSearch: () => void;
  onToggleBase: () => void;
  onToggleSyncScroll: () => void;
  onAcceptAll: (choice: "ours" | "theirs") => void;
  onWholeFile: (side: ConflictSide) => void;
  onResetToMerge: () => void;
}

const actionButton =
  "inline-flex items-center gap-1 rounded-md border border-border-strong bg-control-bg px-2 py-1 text-caption text-text hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-35";

export function ConflictResultToolbar({
  mapping,
  activeBlock,
  activeStatus,
  canBlockActions,
  canBatchActions,
  activeBlockNumber,
  activeBlockCount,
  baseAvailable,
  showBase,
  eolLabel,
  bom,
  syncScroll,
  canUseOurs,
  canUseTheirs,
  disabled,
  canResetToMerge,
  onAccept,
  onMarkResolved,
  onResetBlock,
  onUndo,
  onRedo,
  onSearch,
  onToggleBase,
  onToggleSyncScroll,
  onAcceptAll,
  onWholeFile,
  onResetToMerge,
}: ConflictResultToolbarProps) {
  const { t } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const findShortcut = useCommandShortcutLabel("conflict.find");
  const undoShortcut = formatShortcut("Mod+Z");
  const redoShortcut = formatShortcut("Mod+Shift+Z");

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menuOpen]);

  const blockDisabled = disabled || !canBlockActions;
  const batchDisabled = disabled || !canBatchActions;
  const noBlock = !activeBlock || !canBlockActions;
  const mappingLabel =
    mapping === "worktree"
      ? t("conflict.mappingWorktree")
      : mapping === "generated"
        ? t("conflict.mappingGenerated")
        : t("conflict.mappingManual");

  return (
    <div className="shrink-0 border-b border-border bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-caption">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-semibold tracking-wide text-accent-text uppercase">
            {t("conflict.resultTitle")}
          </span>
          <span
            className={`hidden xl:inline rounded border px-1.5 py-0.5 text-micro ${
              mapping === "manual"
                ? "border-warning-border bg-warning-soft text-warning-text"
                : "border-border-strong bg-surface text-text-secondary"
            }`}
            title={
              mapping === "manual"
                ? t("conflict.mappingManualTooltip")
                : t("conflict.mappingDefaultTooltip")
            }
          >
            {mappingLabel}
          </span>
          <span className="hidden rounded border border-border bg-surface-subtle px-1.5 py-0.5 text-micro text-text-muted xl:inline">
            {eolLabel}
            {bom ? " · BOM" : ""}
          </span>
          <span className="text-caption text-text-muted">
            {activeBlock
              ? t("conflict.blockCounter", {
                  current: activeBlockNumber,
                  total: activeBlockCount,
                  status:
                    activeStatus === "resolved"
                      ? t("conflict.resolved")
                      : t("conflict.unresolved"),
                })
              : t("conflict.noBlock")}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            onClick={onUndo}
            className={actionButton}
            title={formatWithShortcut(t("conflict.undo"), undoShortcut)}
          >
            <Undo2 className="h-3.5 w-3.5" />
            {t("conflict.undo")}
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onRedo}
            className={actionButton}
            title={formatWithShortcut(t("conflict.redo"), redoShortcut)}
          >
            <Redo2 className="h-3.5 w-3.5" />
            {t("conflict.redo")}
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onSearch}
            className={actionButton}
            title={formatWithShortcut(t("conflict.findReplace"), findShortcut)}
          >
            <Search className="h-3.5 w-3.5" />
            {t("conflict.find")}
          </button>
          <button
            type="button"
            disabled={disabled || !baseAvailable}
            onClick={onToggleBase}
            className={`${actionButton} ${
              showBase
                ? "border-selected-border bg-selected text-text-strong"
                : ""
            }`}
            title={
              baseAvailable
                ? t("conflict.showBaseTooltip")
                : t("conflict.noBaseTooltip")
            }
          >
            <Columns3 className="h-3.5 w-3.5" />
            {showBase ? t("conflict.hideBase") : t("conflict.base")}
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onToggleSyncScroll}
            className={`${actionButton} ${
              syncScroll ? "border-accent-border bg-accent-soft text-accent-text" : ""
            }`}
            title={
              syncScroll
                ? t("conflict.syncScrollLinkedTooltip")
                : t("conflict.syncScrollUnlinkedTooltip")
            }
          >
            <Unlink className="h-3.5 w-3.5" />
            {syncScroll ? t("conflict.syncScrollOn") : t("conflict.syncScrollOff")}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1 xl:gap-1.5 border-t border-border-subtle px-2 xl:px-3 py-1.5 max-xl:[&_button]:px-1.5 max-xl:[&>button>svg]:hidden">
        <button
          type="button"
          disabled={blockDisabled}
          onClick={() => activeBlock && onAccept("ours")}
          className={`${actionButton} border-info-border bg-info-soft text-info-text hover:bg-hover`}
          title={t("conflict.toolbar.acceptOursTooltip")}
        >
          <span className="hidden xl:inline">{t("conflict.acceptOurs")}</span>
          <span className="xl:hidden">{t("conflict.oursShort")}</span>
        </button>
        <button
          type="button"
          disabled={blockDisabled}
          onClick={() => activeBlock && onAccept("theirs")}
          className={`${actionButton} border-purple-border bg-purple-soft text-purple-text hover:bg-hover`}
          title={t("conflict.toolbar.acceptTheirsTooltip")}
        >
          <span className="hidden xl:inline">{t("conflict.acceptTheirs")}</span>
          <span className="xl:hidden">{t("conflict.theirsShort")}</span>
        </button>
        <button
          type="button"
          disabled={blockDisabled}
          onClick={() => activeBlock && onAccept("bothOursTheirs")}
          className={actionButton}
          title={t("conflict.toolbar.bothOursTheirsTooltip")}
        >
          <GitMerge className="h-3.5 w-3.5" />
          {t("conflict.bothOursTheirs")}
        </button>
        <button
          type="button"
          disabled={blockDisabled}
          onClick={() => activeBlock && onAccept("bothTheirsOurs")}
          className={actionButton}
          title={t("conflict.toolbar.bothTheirsOursTooltip")}
        >
          <GitMerge className="h-3.5 w-3.5" />
          {t("conflict.bothTheirsOurs")}
        </button>
        <button
          type="button"
          disabled={blockDisabled || !activeBlock || activeBlock.baseText === null}
          onClick={() => activeBlock && onAccept("base")}
          className={actionButton}
          title={
            activeBlock?.baseText === null
              ? t("conflict.toolbar.noBaseBlockTooltip")
              : t("conflict.toolbar.useBaseTooltip")
          }
        >
          {t("conflict.useBase")}
        </button>
        <button
          type="button"
          disabled={blockDisabled}
          onClick={() => onMarkResolved(activeStatus !== "resolved")}
          className={`${actionButton} ${
            activeStatus === "resolved"
              ? "border-success-border bg-success-soft text-success-text"
              : ""
          }`}
          title={
            activeStatus === "resolved"
              ? t("conflict.toolbar.reopenBlockTooltip")
              : t("conflict.toolbar.markResolvedTooltip")
          }
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          {activeStatus === "resolved"
            ? t("conflict.reopenBlock")
            : t("conflict.markResolved")}
        </button>
        <button
          type="button"
          disabled={blockDisabled || noBlock}
          onClick={onResetBlock}
          className={actionButton}
          title={t("conflict.toolbar.resetBlockTooltip")}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {t("conflict.resetBlock")}
        </button>

        <div className="ml-auto flex items-center gap-1.5">
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => setMenuOpen((open) => !open)}
              className={`${actionButton} bg-surface-subtle`}
              title={t("conflict.toolbar.batchMenuTooltip")}
            >
              <ArrowDownAZ className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">{t("conflict.batchWholeFile")}</span>
              <span className="xl:hidden">{t("common.more")}</span>
              <ChevronDown className="h-3 w-3" />
            </button>
            {menuOpen && (
              <div className="absolute bottom-full right-0 z-30 mb-1 max-h-[38vh] w-80 overflow-y-auto rounded-lg border border-border-strong bg-popover py-1 text-caption text-text shadow-2xl">
                <p className="px-3 pt-1.5 pb-1 text-micro font-semibold tracking-wide text-text-faint uppercase">
                  {t("conflict.allBlocksHeading")}
                </p>
                <button
                  type="button"
                  disabled={batchDisabled}
                  onClick={() => {
                    setMenuOpen(false);
                    onAcceptAll("ours");
                  }}
                  className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-40"
                >
                  <Replace className="mt-0.5 h-3.5 w-3.5 shrink-0 text-info-icon" />
                  <span>
                    {t("conflict.acceptAllOurs")}
                    <span className="block text-micro text-text-faint">
                      {t("conflict.acceptAllOursDesc")}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  disabled={batchDisabled}
                  onClick={() => {
                    setMenuOpen(false);
                    onAcceptAll("theirs");
                  }}
                  className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-40"
                >
                  <Replace className="mt-0.5 h-3.5 w-3.5 shrink-0 text-purple-icon" />
                  <span>
                    {t("conflict.acceptAllTheirs")}
                    <span className="block text-micro text-text-faint">
                      {t("conflict.acceptAllTheirsDesc")}
                    </span>
                  </span>
                </button>
                <div className="my-1 h-px bg-border" />
                <p className="px-3 pt-1 pb-1 text-micro font-semibold tracking-wide text-text-faint uppercase">
                  {t("conflict.wholeFileHeading")}
                </p>
                <button
                  type="button"
                  disabled={batchDisabled || !canUseOurs}
                  onClick={() => {
                    setMenuOpen(false);
                    onWholeFile("ours");
                  }}
                  className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-40"
                >
                  <FileCheck2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-info-icon" />
                  <span>
                    {t("conflict.useOursWholeFile")}
                    <span className="block text-micro text-text-faint">
                      {t("conflict.useOursWholeFileDesc")}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  disabled={batchDisabled || !canUseTheirs}
                  onClick={() => {
                    setMenuOpen(false);
                    onWholeFile("theirs");
                  }}
                  className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-40"
                >
                  <FileCheck2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-purple-icon" />
                  <span>
                    {t("conflict.useTheirsWholeFile")}
                    <span className="block text-micro text-text-faint">
                      {t("conflict.useTheirsWholeFileDesc")}
                    </span>
                  </span>
                </button>
                <div className="my-1 h-px bg-border" />
                <button
                  type="button"
                  disabled={disabled || !canResetToMerge}
                  onClick={() => {
                    setMenuOpen(false);
                    onResetToMerge();
                  }}
                  className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-40"
                >
                  <Eraser className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
                  <span>
                    {t("conflict.resetToMerge")}
                    <span className="block text-micro text-text-faint">
                      {t("conflict.resetToMergeDesc")}
                    </span>
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
