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
import type { ConflictSide, DocumentMapping } from "@/lib/types";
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
  "inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:border-slate-500 hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-35";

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
    <div className="shrink-0 border-b border-slate-800 bg-[var(--tine-panel)]">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[11px]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-semibold tracking-wide text-emerald-300 uppercase">
            Result
          </span>
          <span
            className={`hidden xl:inline rounded border px-1.5 py-0.5 text-[10px] ${
              mapping === "manual"
                ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                : "border-slate-700 bg-slate-900 text-slate-300"
            }`}
            title={
              mapping === "manual"
                ? "Working tree content was preserved but conflict markers could not be mapped. Reset to generated merge to restore block actions."
                : "How the initial result was derived"
            }
          >
            {mappingLabel}
          </span>
          <span className="hidden rounded border border-slate-800 bg-slate-900/60 px-1.5 py-0.5 text-[10px] text-slate-400 xl:inline">
            {eolLabel}
            {bom ? " · BOM" : ""}
          </span>
          <span className="text-[11px] text-slate-400">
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
            title="Undo (Ctrl/Cmd+Z)"
          >
            <Undo2 className="h-3.5 w-3.5" />
            Undo
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onRedo}
            className={actionButton}
            title="Redo (Ctrl/Cmd+Shift+Z)"
          >
            <Redo2 className="h-3.5 w-3.5" />
            Redo
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onSearch}
            className={actionButton}
            title="Find / Replace (Ctrl/Cmd+F)"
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
                ? "border-slate-500 bg-slate-800 text-white"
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
              syncScroll ? "border-emerald-500/40 text-emerald-200" : ""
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

      <div className="flex flex-wrap items-center gap-1 xl:gap-1.5 border-t border-slate-800/80 px-2 xl:px-3 py-1.5 max-xl:[&_button]:px-1.5 max-xl:[&>button>svg]:hidden">
        <button
          type="button"
          disabled={blockDisabled}
          onClick={() => activeBlock && onAccept("ours")}
          className={`${actionButton} border-sky-500/40 text-sky-100 hover:bg-sky-500/15`}
          title="Accept Ours for the active conflict block"
        >
          <span className="hidden xl:inline">Accept</span> Ours
        </button>
        <button
          type="button"
          disabled={blockDisabled}
          onClick={() => activeBlock && onAccept("theirs")}
          className={`${actionButton} border-violet-500/40 text-violet-100 hover:bg-violet-500/15`}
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
              ? "border-emerald-500/40 text-emerald-200"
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
              className={`${actionButton} border-slate-600 bg-slate-800/80`}
              title="Batch and whole-file actions"
            >
              <ArrowDownAZ className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Batch / Whole File</span>
              <span className="xl:hidden">More</span>
              <ChevronDown className="h-3 w-3" />
            </button>
            {menuOpen && (
              <div className="absolute bottom-full right-0 z-30 mb-1 max-h-[38vh] w-80 overflow-y-auto rounded-lg border border-slate-700 bg-slate-950 py-1 text-[11px] shadow-2xl">
                <p className="px-3 pt-1.5 pb-1 text-[10px] font-semibold tracking-wide text-slate-500 uppercase">
                  All conflict blocks in editor
                </p>
                <button
                  type="button"
                  disabled={batchDisabled}
                  onClick={() => {
                    setMenuOpen(false);
                    onAcceptAll("ours");
                  }}
                  className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-slate-800 disabled:opacity-40"
                >
                  <Replace className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                  <span>
                    Accept All Ours
                    <span className="block text-[10px] text-slate-500">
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
                  className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-slate-800 disabled:opacity-40"
                >
                  <Replace className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-400" />
                  <span>
                    Accept All Theirs
                    <span className="block text-[10px] text-slate-500">
                      Replaces conflict blocks only; keeps auto-merged clean
                      content.
                    </span>
                  </span>
                </button>
                <div className="my-1 h-px bg-slate-800" />
                <p className="px-3 pt-1 pb-1 text-[10px] font-semibold tracking-wide text-slate-500 uppercase">
                  Whole file (staged & resolved)
                </p>
                <button
                  type="button"
                  disabled={batchDisabled || !canUseOurs}
                  onClick={() => {
                    setMenuOpen(false);
                    onWholeFile("ours");
                  }}
                  className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-slate-800 disabled:opacity-40"
                >
                  <FileCheck2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                  <span>
                    Use Ours — whole file
                    <span className="block text-[10px] text-slate-500">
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
                  className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-slate-800 disabled:opacity-40"
                >
                  <FileCheck2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-400" />
                  <span>
                    Use Theirs — whole file
                    <span className="block text-[10px] text-slate-500">
                      Replaces the entire file & marks resolved.
                    </span>
                  </span>
                </button>
                <div className="my-1 h-px bg-slate-800" />
                <button
                  type="button"
                  disabled={disabled || !canResetToMerge}
                  onClick={() => {
                    setMenuOpen(false);
                    onResetToMerge();
                  }}
                  className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-slate-800 disabled:opacity-40"
                >
                  <Eraser className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span>
                    Reset to Merge
                    <span className="block text-[10px] text-slate-500">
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
