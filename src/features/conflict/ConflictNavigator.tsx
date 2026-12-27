import { useEffect, useRef } from "react";
import { useI18n } from "@/i18n";
import type { ConflictFile } from "@/lib/types";
import { useCommandShortcutLabel } from "@/stores/settingsStore";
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
  const { t } = useI18n();
  const activeButton = useRef<HTMLButtonElement>(null);
  const nextShortcut = useCommandShortcutLabel("conflict.next");
  const prevShortcut = useCommandShortcutLabel("conflict.previous");
  useEffect(() => {
    activeButton.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeBlockId]);
  if (model.blocks.length === 0) return null;
  const navHint = [nextShortcut, prevShortcut].filter(Boolean).join(" / ");
  return (
    <div className="flex shrink-0 overflow-x-auto whitespace-nowrap items-center gap-1.5 border-b border-border bg-chrome px-3 py-1.5">
      <span className="mr-1 text-micro font-semibold tracking-wide text-text-faint uppercase">
        {t("conflict.blocksLabel")}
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
          ? t("conflict.blockUnmappedLabel", { index: block.index + 1 })
          : t("conflict.blockStatusLabel", {
              index: block.index + 1,
              status: resolved ? t("conflict.resolved") : t("conflict.unresolved"),
            });
        return (
          <button
            key={block.id}
            ref={active ? activeButton : undefined}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={active}
            onClick={() => onSelect(block.id)}
            className={`inline-flex shrink-0 h-6 min-w-6 items-center justify-center rounded-md border px-1.5 font-mono text-micro font-semibold transition ${
              active ? "ring-2 ring-warning-solid ring-offset-1 ring-offset-chrome" : ""
            } ${
              unmapped
                ? "border-border-strong bg-surface text-text-muted"
                : resolved
                  ? "border-success-border bg-success-soft text-success-text"
                  : "border-danger-border bg-danger-soft text-danger-text"
            }`}
          >
            {block.index + 1}
          </button>
        );
      })}
      <span className="ml-auto hidden text-micro text-text-faint sm:inline">
        {model.manualMapping
          ? t("conflict.mappingUnavailable")
          : navHint
            ? t("conflict.navHint", {
                operation: file.sources.operationLabel,
                shortcuts: navHint,
              })
            : file.sources.operationLabel}
      </span>
    </div>
  );
}
