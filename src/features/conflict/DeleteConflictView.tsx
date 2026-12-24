import { AlertTriangle, FileMinus, FilePlus2, FileX2, Trash2 } from "lucide-react";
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

function describeKind(kind: ConflictKind): {
  title: string;
  oursAction: string;
  theirsAction: string;
  summary: string;
} {
  switch (kind) {
    case "bothDeleted":
      return {
        title: "Both sides deleted this file",
        oursAction: "deleted by both sides",
        theirsAction: "deleted by both sides",
        summary:
          "Neither side has a file version. Confirm deletion to remove the unmerged index entry and mark this conflict resolved.",
      };
    case "addedByUs":
      return {
        title: "Added by Ours",
        oursAction: "Added by Ours",
        theirsAction: "Not present on Theirs",
        summary:
          "The file exists only on the Ours side (stage 2). Keep Ours to stage it, or delete the file to mark the conflict resolved.",
      };
    case "addedByThem":
      return {
        title: "Added by Theirs",
        oursAction: "Not present on Ours",
        theirsAction: "Added by Theirs",
        summary:
          "The file exists only on the Theirs side (stage 3). Keep Theirs to stage it, or delete the file to mark the conflict resolved.",
      };
    case "deletedByThem":
      return {
        title: "Modified by Ours, deleted by Theirs",
        oursAction: "Modified by Ours",
        theirsAction: "Deleted by Theirs",
        summary:
          "Ours has a modified version; Theirs deleted the file. Keep the existing Ours version, keep your current working tree, or delete the file.",
      };
    case "deletedByUs":
      return {
        title: "Deleted by Ours, modified by Theirs",
        oursAction: "Deleted by Ours",
        theirsAction: "Modified by Theirs",
        summary:
          "Ours deleted the file while Theirs modified it. Keep the existing Theirs version, keep your current working tree, or delete the file.",
      };
    default:
      return {
        title: "Delete / modify conflict",
        oursAction: "Present on Ours",
        theirsAction: "Present on Theirs",
        summary: "Choose which file version to keep or delete the file.",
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
            <div>size {formatBytes(stage.size)}</div>
            <div>
              mode {formatMode(stage.mode)}
              {stage.executable ? " · exec" : ""}
            </div>
            <div className="truncate" title={stage.oid ?? undefined}>
              oid {stage.oid}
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
  const info = describeKind(file.conflictKind);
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
            absentLabel={`${info.oursAction} · no stage 2 blob`}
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
            absentLabel={`${info.theirsAction} · no stage 3 blob`}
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
            title="Base · stage 1"
            description="Common ancestor"
            present={file.base.present}
            absentLabel="No base stage (added or deleted)"
            stage={file.base}
            tone="slate"
            icon={<FileMinus className="h-4 w-4 text-text-muted" />}
          />
        </div>

        <div className="rounded-md border border-border bg-surface p-3 text-caption leading-5 text-text-muted">
          <p>
            Working tree:{" "}
            <span className="font-mono text-text">
              {file.worktree.exists
                ? `${file.worktree.kind}${
                    file.worktree.size !== null
                      ? ` · ${formatBytes(file.worktree.size)}`
                      : ""
                  }`
                : "missing"}
            </span>
            {file.worktree.exists && (
              <span className="ml-2">
                · modified by an external editor? Reload and use Keep Working
                Tree when appropriate.
              </span>
            )}
          </p>
          {file.sources.note && <p className="mt-1">{file.sources.note}</p>}
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-panel px-4 py-2.5">
        <span className="text-caption text-text-faint">
          Missing versions cannot be adopted. Actions apply only to this file.
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {availability.canUseOurs && file.ours.present && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onUseSide("ours")}
              className="rounded-md border border-info-border bg-info-soft px-2.5 py-1.5 text-caption font-medium text-info-text hover:bg-hover disabled:opacity-40"
            >
              {busyAction === "ours" ? "Resolving…" : "Keep Ours"}
            </button>
          )}
          {availability.canUseTheirs && file.theirs.present && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onUseSide("theirs")}
              className="rounded-md border border-purple-border bg-purple-soft px-2.5 py-1.5 text-caption font-medium text-purple-text hover:bg-hover disabled:opacity-40"
            >
              {busyAction === "theirs" ? "Resolving…" : "Keep Theirs"}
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
                ? "Resolving…"
                : "Keep Working Tree & Mark Resolved"}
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
              Delete File & Mark Resolved
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
