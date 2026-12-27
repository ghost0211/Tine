import { AlertTriangle, FileMinus, FilePlus2, FileX2, Trash2 } from "lucide-react";
import { useI18n, type TranslateFn } from "@/i18n";
import type { ConflictFile, ConflictKind, ConflictSide } from "@/lib/types";
import {
  conflictSideLabel,
  formatBytes,
  formatMode,
  resolutionAvailability,
} from "./conflictModel";

interface DeleteConflictViewProps {
  file: ConflictFile;
  busyAction: string | null;
  onUseSide: (side: ConflictSide) => void;
  onKeepWorktree: () => void;
  onDelete: () => void;
}

function describeKind(
  kind: ConflictKind,
  translate: TranslateFn,
): {
  title: string;
  oursAction: string;
  theirsAction: string;
  summary: string;
} {
  switch (kind) {
    case "bothDeleted":
      return {
        title: translate("conflict.deleteKind.bothDeletedTitle"),
        oursAction: translate("conflict.deleteKind.bothDeletedAction"),
        theirsAction: translate("conflict.deleteKind.bothDeletedAction"),
        summary: translate("conflict.deleteKind.bothDeletedSummary"),
      };
    case "addedByUs":
      return {
        title: translate("conflict.deleteKind.addedByUsTitle"),
        oursAction: translate("conflict.deleteKind.addedByUsAction"),
        theirsAction: translate("conflict.deleteKind.notPresentTheirs"),
        summary: translate("conflict.deleteKind.addedByUsSummary"),
      };
    case "addedByThem":
      return {
        title: translate("conflict.deleteKind.addedByThemTitle"),
        oursAction: translate("conflict.deleteKind.notPresentOurs"),
        theirsAction: translate("conflict.deleteKind.addedByThemAction"),
        summary: translate("conflict.deleteKind.addedByThemSummary"),
      };
    case "deletedByThem":
      return {
        title: translate("conflict.deleteKind.deletedByThemTitle"),
        oursAction: translate("conflict.deleteKind.modifiedByOurs"),
        theirsAction: translate("conflict.deleteKind.deletedByTheirs"),
        summary: translate("conflict.deleteKind.deletedByThemSummary"),
      };
    case "deletedByUs":
      return {
        title: translate("conflict.deleteKind.deletedByUsTitle"),
        oursAction: translate("conflict.deleteKind.deletedByOurs"),
        theirsAction: translate("conflict.deleteKind.modifiedByTheirs"),
        summary: translate("conflict.deleteKind.deletedByUsSummary"),
      };
    default:
      return {
        title: translate("conflict.deleteKind.defaultTitle"),
        oursAction: translate("conflict.deleteKind.presentOurs"),
        theirsAction: translate("conflict.deleteKind.presentTheirs"),
        summary: translate("conflict.deleteKind.defaultSummary"),
      };
  }
}

function SideCard({
  title,
  description,
  present,
  absentLabel,
  stage,
  icon,
  tone,
}: {
  title: string;
  description: string;
  present: boolean;
  absentLabel: string;
  stage: ConflictFile["base"];
  icon: React.ReactNode;
  tone: "sky" | "violet" | "slate";
}) {
  const { t } = useI18n();
  const color =
    tone === "sky"
      ? "border-info-border bg-info-soft"
      : tone === "violet"
        ? "border-purple-border bg-purple-soft"
        : "border-border bg-surface";
  return (
    <div className={`rounded-lg border p-3 ${color}`}>
      <div className="flex items-start gap-2">
        <span className="mt-0.5 shrink-0">{icon}</span>
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-text-strong" title={title}>
            {title}
          </p>
          <p className="mt-0.5 text-caption text-text-muted">{description}</p>
        </div>
      </div>
      <div className="mt-2 rounded border border-border-subtle bg-surface/80 p-2 font-mono text-micro text-text-muted">
        {present ? (
          <>
            <div>{t("conflict.meta.size", { size: formatBytes(stage.size) })}</div>
            <div>
              {t("conflict.meta.mode", { mode: formatMode(stage.mode) })}
              {stage.executable ? t("conflict.meta.exec") : ""}
            </div>
            <div className="truncate" title={stage.oid ?? undefined}>
              {t("conflict.meta.oid", { oid: stage.oid ?? "—" })}
            </div>
          </>
        ) : (
          <span className="text-danger-text">{absentLabel}</span>
        )}
      </div>
    </div>
  );
}

export function DeleteConflictView({
  file,
  busyAction,
  onUseSide,
  onKeepWorktree,
  onDelete,
}: DeleteConflictViewProps) {
  const { t } = useI18n();
  const info = describeKind(file.conflictKind, t);
  const availability = resolutionAvailability(file);
  const ours = conflictSideLabel(file, "ours");
  const theirs = conflictSideLabel(file, "theirs");
  const disabled = busyAction !== null;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-bg">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
        <div className="flex items-start gap-3">
          <div className="rounded-lg border border-danger-border bg-danger-soft p-2.5">
            <AlertTriangle className="h-6 w-6 text-danger-icon" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-text-strong">{info.title}</h2>
            <p className="mt-1 break-all font-mono text-xs text-text-secondary">
              {file.path}
            </p>
            <p className="mt-1 text-caption leading-5 text-text-muted">
              {info.summary}
            </p>
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          <SideCard
            title={ours.title}
            description={ours.description}
            present={file.ours.present}
            absentLabel={t("conflict.deleteKind.noStage2", {
              action: info.oursAction,
            })}
            stage={file.ours}
            tone="sky"
            icon={
              file.ours.present ? (
                <FilePlus2 className="h-4 w-4 text-info-icon" />
              ) : (
                <FileX2 className="h-4 w-4 text-danger-icon" />
              )
            }
          />
          <SideCard
            title={theirs.title}
            description={theirs.description}
            present={file.theirs.present}
            absentLabel={t("conflict.deleteKind.noStage3", {
              action: info.theirsAction,
            })}
            stage={file.theirs}
            tone="violet"
            icon={
              file.theirs.present ? (
                <FilePlus2 className="h-4 w-4 text-purple-icon" />
              ) : (
                <FileX2 className="h-4 w-4 text-danger-icon" />
              )
            }
          />
          <SideCard
            title={t("conflict.baseStage")}
            description={t("conflict.commonAncestor")}
            present={file.base.present}
            absentLabel={t("conflict.deleteKind.noBaseStage")}
            stage={file.base}
            tone="slate"
            icon={<FileMinus className="h-4 w-4 text-text-muted" />}
          />
        </div>

        <div className="rounded-md border border-border bg-surface p-3 text-caption leading-5 text-text-muted">
          <p>
            {t("conflict.deleteKind.worktreeLabel")}{" "}
            <span className="font-mono text-text">
              {file.worktree.exists
                ? `${file.worktree.kind}${
                    file.worktree.size !== null
                      ? ` · ${formatBytes(file.worktree.size)}`
                      : ""
                  }`
                : t("conflict.meta.missing")}
            </span>
            {file.worktree.exists && (
              <span className="ml-2">
                {t("conflict.deleteKind.externalEditHint")}
              </span>
            )}
          </p>
          {file.sources.note && <p className="mt-1">{file.sources.note}</p>}
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-panel px-4 py-2.5">
        <span className="text-caption text-text-faint">
          {t("conflict.deleteConflictFooterNote")}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {availability.canUseOurs && file.ours.present && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onUseSide("ours")}
              className="rounded-md border border-info-border bg-info-soft px-2.5 py-1.5 text-caption font-medium text-info-text hover:bg-hover disabled:opacity-40"
            >
              {busyAction === "ours" ? t("conflict.resolving") : t("conflict.keepOurs")}
            </button>
          )}
          {availability.canUseTheirs && file.theirs.present && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onUseSide("theirs")}
              className="rounded-md border border-purple-border bg-purple-soft px-2.5 py-1.5 text-caption font-medium text-purple-text hover:bg-hover disabled:opacity-40"
            >
              {busyAction === "theirs" ? t("conflict.resolving") : t("conflict.keepTheirs")}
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
