import { useEffect, useRef } from "react";
import type { ConflictFile } from "@/lib/types";
import type { BlockStatus, ConflictModel } from "./conflictModel";

interface ConflictNavigatorProps {
  file: ConflictFile;
  model: ConflictModel;
  statuses: Readonly<Record<string, BlockStatus>>;
  activeBlockId: string | null;
  onSelect: (id: string) => void;
}

export function ConflictNavigator({
  file,
  model,
  statuses,
  activeBlockId,
  onSelect,
}: ConflictNavigatorProps) {
  const activeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    activeButton.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeBlockId]);
  if (model.blocks.length === 0) return null;
  return (
    <div className="flex shrink-0 overflow-x-auto whitespace-nowrap items-center gap-1.5 border-b border-slate-800 bg-slate-950/60 px-3 py-1.5">
      <span className="mr-1 text-[10px] font-semibold tracking-wide text-slate-500 uppercase">
        Conflict blocks
      </span>
      {model.blocks.map((block) => {
        const mapped = block.initialFrom !== null && block.initialTo !== null;
        const status = statuses[block.id];
        const resolved = mapped
          ? status === "resolved"
          : block.assumedResolved;
        const active = block.id === activeBlockId;
        const unmapped = !mapped && !block.assumedResolved;
        const label = unmapped
          ? `Block ${block.index + 1}: unmapped (edit directly or Reset to Merge)`
          : `Block ${block.index + 1}: ${resolved ? "resolved" : "unresolved"}`;
        return (
          <button
            key={block.id}
            ref={active ? activeButton : undefined}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={active}
            onClick={() => onSelect(block.id)}
            className={`inline-flex shrink-0 h-6 min-w-6 items-center justify-center rounded-md border px-1.5 font-mono text-[10px] font-semibold transition ${
              active ? "ring-2 ring-amber-300 ring-offset-1 ring-offset-slate-950" : ""
            } ${
              unmapped
                ? "border-slate-600 bg-slate-900 text-slate-400"
                : resolved
                  ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                  : "border-rose-500/50 bg-rose-500/15 text-rose-200"
            }`}
          >
            {block.index + 1}
          </button>
        );
      })}
      <span className="ml-auto hidden text-[10px] text-slate-500 sm:inline">
        {model.manualMapping
          ? "Mapping unavailable — raw result editing"
          : `${file.sources.operationLabel} · F7 / Shift+F7 navigates unresolved blocks`}
      </span>
    </div>
  );
}
