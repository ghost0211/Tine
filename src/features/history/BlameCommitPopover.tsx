import {
  Copy,
  ExternalLink,
  FileDiff,
  History as HistoryIcon,
  RotateCcw,
  User,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@/i18n";
import {
  formatBlameDateTime,
  previousBlameAvailability,
  type BlameRow,
} from "./historyModel";

interface BlameCommitPopoverProps {
  row: BlameRow;
  x: number;
  y: number;
  onClose: () => void;
  onCopySha: (oid: string) => void;
  onCopyLine: (content: string) => void;
  onShowCommit: (oid: string) => void;
  onShowFileHistory: (row: BlameRow) => void;
  onShowChanges: (row: BlameRow) => void;
  onPreviousRevision: (row: BlameRow) => void;
  previousBusy: boolean;
  onBlameHeadVersion?: () => void;
  blameHeadLabel?: string | null;
}

const MARGIN = 8;

function ActionButton({
  icon,
  label,
  description,
  disabledReason,
  busy,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  description?: string;
  disabledReason?: string | null;
  busy?: boolean;
  onClick: () => void;
}) {
  const { t } = useI18n();
  const disabled = Boolean(disabledReason) || Boolean(busy);
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      title={disabledReason ?? description}
      onClick={() => {
        if (disabled) return;
        onClick();
      }}
      className={`flex w-full items-start gap-2 px-3 py-1.5 text-left outline-none focus:bg-hover focus:ring-1 focus:ring-focus-ring focus:ring-inset ${
        disabled
          ? "cursor-not-allowed text-text-disabled"
          : "hover:bg-hover"
      }`}
    >
      <span className={`mt-0.5 shrink-0 ${disabled ? "text-text-disabled" : "text-accent-icon"}`}>
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block text-caption font-medium ${disabled ? "text-text-disabled" : "text-text-strong"}`}>
          {busy ? t("blame.resolvingPrevious") : label}
        </span>
        {(disabled ? disabledReason : description) && (
          <span
            className={`mt-0.5 block text-micro leading-4 ${
              disabled ? "text-text-disabled" : "text-text-faint"
            }`}
          >
            {disabled ? disabledReason : description}
          </span>
        )}
      </span>
    </button>
  );
}

export function BlameCommitPopover({
  row,
  x,
  y,
  onClose,
  onCopySha,
  onCopyLine,
  onShowCommit,
  onShowFileHistory,
  onShowChanges,
  onPreviousRevision,
  previousBusy,
  onBlameHeadVersion,
  blameHeadLabel,
}: BlameCommitPopoverProps) {
  const { t } = useI18n();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [position, setPosition] = useState({ left: x, top: y });
  const previous = previousBlameAvailability(row, t);
  const commit = row.commit;
  const uncommitted = row.uncommitted || !commit;
  const uncommittedReason = t("blame.uncommittedReason");

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    const maxLeft = Math.max(MARGIN, window.innerWidth - rect.width - MARGIN);
    const maxTop = Math.max(MARGIN, window.innerHeight - rect.height - MARGIN);
    setPosition({
      left: Math.min(Math.max(MARGIN, x), maxLeft),
      top: Math.min(Math.max(MARGIN, y), maxTop),
    });
  }, [x, y, row.index]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    panel.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!panel.contains(event.target as Node)) onCloseRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      const items = Array.from(
        panel.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])'),
      );
      if (items.length === 0) return;
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        items[(current + 1 + items.length) % items.length]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        items[(current - 1 + items.length) % items.length]?.focus();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return (
    <div
      ref={panelRef}
      role="menu"
      aria-label={t("blame.popoverAria")}
      style={{ left: position.left, top: position.top }}
      className="fixed z-[80] w-80 max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] overflow-y-auto rounded-lg border border-border-strong bg-popover py-1 text-xs text-text shadow-2xl"
      onContextMenu={(event) => event.preventDefault()}
    >
      {uncommitted ? (
        <div className="border-b border-border px-3 py-2">
          <div className="flex items-center gap-1.5 text-caption font-semibold text-warning-text">
            <User className="h-3.5 w-3.5" />
            {t("blame.uncommittedChanges")}
          </div>
          <p className="mt-1 text-caption text-text-muted">
            {t("blame.uncommittedExplain")}
          </p>
          <div className="mt-1.5 space-y-0.5 font-mono text-micro text-text-muted">
            <div className="break-all">
              {t("blame.pathLabel", { path: row.origin?.path ?? "" })}
            </div>
            <div>{t("blame.originalLine", { line: row.line.originalLineNo })}</div>
            <div>{t("blame.currentLine", { line: row.line.finalLineNo })}</div>
          </div>
        </div>
      ) : (
        <div className="border-b border-border px-3 py-2">
          <div className="break-all font-mono text-micro text-accent-text">
            {commit!.oid}
          </div>
          <div className="mt-0.5 text-xs font-medium text-text-strong">
            {commit!.summary || t("common.noCommitMessage")}
          </div>
          <div className="mt-1 space-y-0.5 text-caption text-text-muted">
            <div className="break-all">
              {commit!.authorName}{" "}
              <span className="text-text-faint">&lt;{commit!.authorEmail}&gt;</span>
            </div>
            <div title={formatBlameDateTime(commit!.authorTime)}>
              {formatBlameDateTime(commit!.authorTime)}
            </div>
            <div className="break-all font-mono text-micro text-text-faint">
              {t("blame.pathAtCommit", { path: row.origin?.path ?? "" })}
            </div>
            <div className="font-mono text-micro text-text-faint">
              {t("blame.originalLine", { line: row.line.originalLineNo })} ·{" "}
              {t("blame.currentLine", { line: row.line.finalLineNo })}
            </div>
          </div>
        </div>
      )}

      <div className="border-b border-border">
        <ActionButton
          icon={<Copy className="h-3.5 w-3.5" />}
          label={t("blame.copyLine")}
          description={row.line.content || t("common.emptyLine")}
          onClick={() => onCopyLine(row.line.content)}
        />
        <ActionButton
          icon={<Copy className="h-3.5 w-3.5" />}
          label={t("blame.copyCommitSha")}
          description={uncommitted ? undefined : commit!.oid}
          disabledReason={uncommitted ? uncommittedReason : null}
          onClick={() => onCopySha(commit!.oid)}
        />
      </div>
      <div className="border-b border-border">
        <ActionButton
          icon={<ExternalLink className="h-3.5 w-3.5" />}
          label={t("blame.showCommit")}
          description={t("blame.showCommitDesc")}
          disabledReason={uncommitted ? uncommittedReason : null}
          onClick={() => onShowCommit(commit!.oid)}
        />
        <ActionButton
          icon={<HistoryIcon className="h-3.5 w-3.5" />}
          label={t("blame.showFileHistory")}
          description={t("blame.showFileHistoryDesc")}
          disabledReason={uncommitted ? uncommittedReason : null}
          onClick={() => onShowFileHistory(row)}
        />
        <ActionButton
          icon={<FileDiff className="h-3.5 w-3.5" />}
          label={t("blame.showChanges")}
          description={t("blame.showChangesDesc")}
          disabledReason={uncommitted ? uncommittedReason : null}
          onClick={() => onShowChanges(row)}
        />
        <ActionButton
          icon={<RotateCcw className="h-3.5 w-3.5" />}
          label={t("blame.previousRevision")}
          description={
            row.origin?.previous
              ? t("blame.previousRevisionDesc", {
                  sha: row.origin.previous.oid.slice(0, 7),
                  path: row.origin.previous.path,
                })
              : undefined
          }
          disabledReason={previous.reason}
          busy={previousBusy}
          onClick={() => onPreviousRevision(row)}
        />
        {uncommitted && onBlameHeadVersion && (
          <ActionButton
            icon={<HistoryIcon className="h-3.5 w-3.5" />}
            label={t("blame.viewVersion", { ref: blameHeadLabel ?? "HEAD" })}
            description={t("blame.viewVersionDesc")}
            onClick={onBlameHeadVersion}
          />
        )}
      </div>
      <div className="px-3 py-1.5 font-mono text-micro text-text-faint">
        {t("blame.lineStatus", { line: row.line.finalLineNo })}
        {row.line.eol === "\r\n"
          ? " · CRLF"
          : row.line.eol === ""
            ? ` · ${t("blame.noTrailingNewline")}`
            : ""}
      </div>
    </div>
  );
}
