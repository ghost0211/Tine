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
      ? "Working tree preserved"
      : mapping === "generated"
        ? "Generated merge"
        : "Manual mapping";

  return (
    <div className="shrink-0 border-b border-border bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-caption">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-semibold tracking-wide text-accent-text uppercase">
            Result
          </span>
          <span
            className={`hidden xl:inline rounded border px-1.5 py-0.5 text-micro ${
              mapping === "manual"
                ? "border-warning-border bg-warning-soft text-warning-text"
                : "border-border-strong bg-surface text-text-secondary"
            }`}
            title={
              mapping === "manual"
                ? "Working tree content was preserved but conflict markers could not be mapped. Reset to generated merge to restore block actions."
                : "How the initial result was derived"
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
              ? `Block ${activeBlockNumber}/${activeBlockCount} · ${
                  activeStatus === "resolved" ? "resolved" : "unresolved"
                }`
              : "No block"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            onClick={onUndo}
            className={actionButton}
            title={formatWithShortcut("Undo", undoShortcut)}
          >
            <Undo2 className="h-3.5 w-3.5" />
            Undo
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onRedo}
            className={actionButton}
            title={formatWithShortcut("Redo", redoShortcut)}
          >
            <Redo2 className="h-3.5 w-3.5" />
            Redo
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onSearch}
            className={actionButton}
            title={formatWithShortcut("Find / Replace", findShortcut)}
          >
            <Search className="h-3.5 w-3.5" />
            Find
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
                ? "Show Base (stage 1) alongside Ours and Theirs"
                : "No Base stage exists (for example both sides added the file)"
            }
          >
            <Columns3 className="h-3.5 w-3.5" />
            {showBase ? "Hide Base" : "Base"}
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
                ? "Scrolling is linked across panes; click to unlink"
                : "Scrolling is independent; click to link panes"
            }
          >
            <Unlink className="h-3.5 w-3.5" />
            {syncScroll ? "Sync Scroll On" : "Sync Scroll Off"}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1 xl:gap-1.5 border-t border-border-subtle px-2 xl:px-3 py-1.5 max-xl:[&_button]:px-1.5 max-xl:[&>button>svg]:hidden">
        <button
          type="button"
          disabled={blockDisabled}
          onClick={() => activeBlock && onAccept("ours")}
          className={`${actionButton} border-info-border bg-info-soft text-info-text hover:bg-hover`}
          title="Accept Ours for the active conflict block"
        >
          <span className="hidden xl:inline">Accept</span> Ours
        </button>
        <button
          type="button"
          disabled={blockDisabled}
          onClick={() => activeBlock && onAccept("theirs")}
          className={`${actionButton} border-purple-border bg-purple-soft text-purple-text hover:bg-hover`}
          title="Accept Theirs for the active conflict block"
        >
          <span className="hidden xl:inline">Accept</span> Theirs
        </button>
        <button
          type="button"
          disabled={blockDisabled}
          onClick={() => activeBlock && onAccept("bothOursTheirs")}
          className={actionButton}
          title="Accept both versions for this block (Ours then Theirs)"
        >
          <GitMerge className="h-3.5 w-3.5" />
          Both Ours → Theirs
        </button>
        <button
          type="button"
          disabled={blockDisabled}
          onClick={() => activeBlock && onAccept("bothTheirsOurs")}
          className={actionButton}
          title="Accept both versions for this block (Theirs then Ours)"
        >
          <GitMerge className="h-3.5 w-3.5" />
          Both Theirs → Ours
        </button>
        <button
          type="button"
          disabled={blockDisabled || !activeBlock || activeBlock.baseText === null}
          onClick={() => activeBlock && onAccept("base")}
          className={actionButton}
          title={
            activeBlock?.baseText === null
              ? "No Base content exists for this block"
              : "Use the Base version for this block"
          }
        >
          Use Base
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
              ? "Mark the active block unresolved again"
              : "Mark the active block resolved without changing text"
          }
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          {activeStatus === "resolved" ? "Reopen Block" : "Mark Resolved"}
        </button>
        <button
          type="button"
          disabled={blockDisabled || noBlock}
          onClick={onResetBlock}
          className={actionButton}
          title="Reset the active block to its initial conflict markers"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset Block
        </button>

        <div className="ml-auto flex items-center gap-1.5">
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => setMenuOpen((open) => !open)}
              className={`${actionButton} bg-surface-subtle`}
              title="Batch and whole-file actions"
            >
              <ArrowDownAZ className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Batch / Whole File</span>
              <span className="xl:hidden">More</span>
              <ChevronDown className="h-3 w-3" />
            </button>
            {menuOpen && (
              <div className="absolute bottom-full right-0 z-30 mb-1 max-h-[38vh] w-80 overflow-y-auto rounded-lg border border-border-strong bg-popover py-1 text-caption text-text shadow-2xl">
                <p className="px-3 pt-1.5 pb-1 text-micro font-semibold tracking-wide text-text-faint uppercase">
                  All conflict blocks in editor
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
                    Accept All Ours
                    <span className="block text-micro text-text-faint">
                      Replaces conflict blocks only; keeps auto-merged clean
                      content.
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
                    Accept All Theirs
                    <span className="block text-micro text-text-faint">
                      Replaces conflict blocks only; keeps auto-merged clean
                      content.
                    </span>
                  </span>
                </button>
                <div className="my-1 h-px bg-border" />
                <p className="px-3 pt-1 pb-1 text-micro font-semibold tracking-wide text-text-faint uppercase">
                  Whole file (staged & resolved)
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
                    Use Ours — whole file
                    <span className="block text-micro text-text-faint">
                      Replaces the entire file & marks resolved (no auto-merge
                      content preserved).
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
                    Use Theirs — whole file
                    <span className="block text-micro text-text-faint">
                      Replaces the entire file & marks resolved.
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
                    Reset to Merge
                    <span className="block text-micro text-text-faint">
                      Regenerates conflict blocks from Git stages; working tree
                      is unchanged until Save.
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
