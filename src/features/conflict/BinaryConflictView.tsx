import { Binary, FileWarning, HardDrive, Trash2 } from "lucide-react";
import { useI18n, type TranslateFn } from "@/i18n";
import type { ConflictFile, ConflictSide } from "@/lib/types";
import {
  conflictSideLabel,
  formatBytes,
  formatMode,
  resolutionAvailability,
} from "./conflictModel";

interface BinaryConflictViewProps {
  file: ConflictFile;
  busyAction: string | null;
  onUseSide: (side: ConflictSide) => void;
  onKeepWorktree: () => void;
  onDelete: () => void;
}

function kindTitle(file: ConflictFile, translate: TranslateFn): string {
  if (file.isLarge) return translate("conflict.kind.large");
  switch (file.contentKind) {
    case "binary":
      return translate("conflict.kind.binary");
    case "nonUtf8":
      return translate("conflict.kind.nonUtf8");
    case "special":
      return translate("conflict.kind.special");
    case "unsupported":
      return translate("conflict.kind.unsupported");
    default:
      return translate("conflict.kind.file");
  }
}

function StageRow({
  name,
  stage,
  label,
}: {
  name: string;
  stage: ConflictFile["base"];
  label: string;
}) {
  const { t } = useI18n();
  return (
    <div className="rounded-md border border-border bg-surface p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-text">{name}</span>
        <span
          className={`rounded border px-1.5 py-0.5 text-micro font-semibold ${
            stage.present
              ? "border-info-border bg-info-soft text-info-text"
              : "border-border bg-surface-subtle text-text-faint"
          }`}
        >
          {stage.present ? label : t("conflict.notPresent")}
        </span>
      </div>
      {stage.present && (
        <dl className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-micro text-text-muted">
          <div className="col-span-2 truncate" title={stage.oid ?? undefined}>
            {t("conflict.meta.oid", { oid: stage.oid ?? "—" })}
          </div>
          <div>{t("conflict.meta.size", { size: formatBytes(stage.size) })}</div>
          <div>
            {t("conflict.meta.mode", { mode: formatMode(stage.mode) })}
            {stage.executable ? t("conflict.meta.exec") : ""}
          </div>
        </dl>
      )}
    </div>
  );
}

export function BinaryConflictView({
  file,
  busyAction,
  onUseSide,
  onKeepWorktree,
  onDelete,
}: BinaryConflictViewProps) {
  const { t } = useI18n();
  const availability = resolutionAvailability(file);
  const ours = conflictSideLabel(file, "ours");
  const theirs = conflictSideLabel(file, "theirs");
  const title = kindTitle(file, t);
  const Icon = file.isBinary ? Binary : FileWarning;
  const disabled = busyAction !== null;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-bg">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
        <div className="flex items-start gap-3">
          <div className="rounded-lg border border-warning-border bg-warning-soft p-2.5">
            <Icon className="h-6 w-6 text-warning-icon" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-text-strong">{title}</h2>
            <p className="mt-1 break-all font-mono text-xs text-text-secondary">
              {file.path}
            </p>
            <p className="mt-1 text-caption leading-5 text-text-muted">
              {file.unsupportedReason ?? t("conflict.binaryFallbackDescription")}
            </p>
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          <StageRow
            name={t("conflict.oursStage")}
            stage={file.ours}
            label={ours.title}
          />
          <StageRow
            name={t("conflict.theirsStage")}
            stage={file.theirs}
            label={theirs.title}
          />
          <StageRow
            name={t("conflict.baseStage")}
            stage={file.base}
            label={t("conflict.commonAncestor")}
          />
        </div>

        <div className="rounded-md border border-border bg-surface p-3">
          <div className="mb-2 flex items-center gap-1.5 text-caption font-semibold tracking-wide text-text-secondary uppercase">
            <HardDrive className="h-3.5 w-3.5" />
            {t("conflict.workingTree")}
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-caption text-text-muted md:grid-cols-4">
            <div>
              {t("conflict.meta.state")}{" "}
              <span className="text-text">
                {file.worktree.exists
                  ? file.worktree.kind
                  : t("conflict.meta.missing")}
              </span>
            </div>
            <div>
              {t("conflict.meta.sizeLabel")}{" "}
              <span className="text-text">
                {formatBytes(file.worktree.size)}
              </span>
            </div>
            <div>
              {t("conflict.meta.modeLabel")}{" "}
              <span className="text-text">
                {formatMode(file.worktree.mode)}
              </span>
            </div>
            <div>
              {t("conflict.meta.execLabel")}{" "}
              <span className="text-text">
                {file.worktree.executable ? t("common.yes") : t("common.no")}
              </span>
            </div>
          </dl>
        </div>

        {file.sources.note && (
          <p className="rounded-md border border-border bg-surface-subtle p-3 text-caption leading-5 text-text-muted">
            {file.sources.note}
          </p>
        )}
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-panel px-4 py-2.5 text-xs">
        <span className="text-caption text-text-faint">
          {t("conflict.wholeFileFooterNote")}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {availability.canUseOurs && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onUseSide("ours")}
              className="rounded-md border border-info-border bg-info-soft px-2.5 py-1.5 text-caption font-medium text-info-text hover:bg-hover disabled:opacity-40"
            >
              {busyAction === "ours"
                ? t("conflict.resolving")
                : t("conflict.useOursWholeFileButton")}
            </button>
          )}
          {availability.canUseTheirs && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onUseSide("theirs")}
              className="rounded-md border border-purple-border bg-purple-soft px-2.5 py-1.5 text-caption font-medium text-purple-text hover:bg-hover disabled:opacity-40"
            >
              {busyAction === "theirs"
                ? t("conflict.resolving")
                : t("conflict.useTheirsWholeFileButton")}
            </button>
          )}
          {availability.canKeepWorktree && (
            <button
              type="button"
              disabled={disabled}
              onClick={onKeepWorktree}
              className="rounded-md border border-border-strong bg-control-bg px-2.5 py-1.5 text-caption font-medium text-text hover:bg-control-hover disabled:opacity-40"
            >
              {busyAction === "keep"
                ? t("conflict.resolving")
                : t("conflict.keepWorktreeResolve")}
            </button>
          )}
          {availability.canDelete && (
            <button
              type="button"
              disabled={disabled}
              onClick={onDelete}
              className="inline-flex items-center gap-1 rounded-md border border-danger-border bg-danger-soft px-2.5 py-1.5 text-caption font-medium text-danger-text hover:bg-hover disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t("conflict.deleteAndResolve")}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
