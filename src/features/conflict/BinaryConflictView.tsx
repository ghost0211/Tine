import { Binary, FileWarning, HardDrive, Trash2 } from "lucide-react";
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

function kindTitle(file: ConflictFile): string {
  if (file.isLarge) return "Large file";
  switch (file.contentKind) {
    case "binary":
      return "Binary file";
    case "nonUtf8":
      return "Non-UTF-8 text file";
    case "special":
      return "Special file";
    case "unsupported":
      return "Unsupported file attributes";
    default:
      return "File conflict";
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
          {stage.present ? label : "Not present / deleted"}
        </span>
      </div>
      {stage.present && (
        <dl className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-micro text-text-muted">
          <div className="col-span-2 truncate" title={stage.oid ?? undefined}>
            oid {stage.oid}
          </div>
          <div>size {formatBytes(stage.size)}</div>
          <div>
            mode {formatMode(stage.mode)}
            {stage.executable ? " · exec" : ""}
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
  const availability = resolutionAvailability(file);
  const ours = conflictSideLabel(file, "ours");
  const theirs = conflictSideLabel(file, "theirs");
  const title = kindTitle(file);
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
              {file.unsupportedReason ??
                "This file cannot be edited as UTF-8 text in the built-in merge editor. Choose a whole-file version or resolve it in an external tool and mark it resolved."}
            </p>
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          <StageRow
            name={`Ours · stage 2`}
            stage={file.ours}
            label={ours.title}
          />
          <StageRow
            name={`Theirs · stage 3`}
            stage={file.theirs}
            label={theirs.title}
          />
          <StageRow name="Base · stage 1" stage={file.base} label="Common ancestor" />
        </div>

        <div className="rounded-md border border-border bg-surface p-3">
          <div className="mb-2 flex items-center gap-1.5 text-caption font-semibold tracking-wide text-text-secondary uppercase">
            <HardDrive className="h-3.5 w-3.5" />
            Working tree
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-caption text-text-muted md:grid-cols-4">
            <div>
              state:{" "}
              <span className="text-text">
                {file.worktree.exists
                  ? file.worktree.kind
                  : "missing"}
              </span>
            </div>
            <div>
              size:{" "}
              <span className="text-text">
                {formatBytes(file.worktree.size)}
              </span>
            </div>
            <div>
              mode:{" "}
              <span className="text-text">
                {formatMode(file.worktree.mode)}
              </span>
            </div>
            <div>
              exec:{" "}
              <span className="text-text">
                {file.worktree.executable ? "yes" : "no"}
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
          Whole-file actions update the working tree and index together.
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {availability.canUseOurs && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onUseSide("ours")}
              className="rounded-md border border-info-border bg-info-soft px-2.5 py-1.5 text-caption font-medium text-info-text hover:bg-hover disabled:opacity-40"
            >
              {busyAction === "ours" ? "Resolving…" : "Use Ours (whole file)"}
            </button>
          )}
          {availability.canUseTheirs && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onUseSide("theirs")}
              className="rounded-md border border-purple-border bg-purple-soft px-2.5 py-1.5 text-caption font-medium text-purple-text hover:bg-hover disabled:opacity-40"
            >
              {busyAction === "theirs" ? "Resolving…" : "Use Theirs (whole file)"}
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
