import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  FileText,
  FolderGit2,
  Loader2,
} from "lucide-react";
import { conflictLabel, statusBadgeMeta } from "@/lib/format";
import type { StatusEntry, StatusSummary } from "@/lib/types";

interface ChangesPanelProps {
  status: StatusSummary | undefined;
  isLoading: boolean;
  isBare: boolean;
}

function FileListSection({
  title,
  entries,
  mode,
  accentClass,
}: {
  title: string;
  entries: StatusEntry[];
  mode: "staged" | "unstaged" | "untracked";
  accentClass: string;
}) {
  if (entries.length === 0) return null;

  return (
    <section className="rounded-lg border border-slate-800/90 bg-[var(--tine-panel)]">
      <div className="flex items-center justify-between border-b border-slate-800/80 px-3 py-2">
        <span className={`text-xs font-semibold tracking-wide uppercase ${accentClass}`}>
          {title}
        </span>
        <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-300">
          {entries.length}
        </span>
      </div>
      <ul className="divide-y divide-slate-800/60">
        {entries.map((entry) => {
          const kind = mode === "staged" ? entry.indexStatus : entry.worktreeStatus;
          const badge = statusBadgeMeta(kind);
          return (
            <li
              key={`${mode}-${entry.path}-${entry.origPath ?? ""}`}
              className="flex items-center gap-2.5 px-3 py-1.5 text-xs hover:bg-slate-800/50"
            >
              <span
                className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border font-mono text-[10px] font-bold ${badge.className}`}
              >
                {badge.label}
              </span>
              <FileText className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              <div className="min-w-0 flex-1 truncate font-mono text-[12px] text-slate-200">
                {entry.origPath ? (
                  <span>
                    <span className="text-slate-400">{entry.origPath}</span>
                    <span className="mx-1.5 text-slate-500">→</span>
                    <span>{entry.path}</span>
                  </span>
                ) : (
                  entry.path
                )}
              </div>
              {entry.isSubmodule && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                  submodule
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function ChangesPanel({ status, isLoading, isBare }: ChangesPanelProps) {
  if (isBare) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-slate-400">
        <FolderGit2 className="h-8 w-8 text-slate-600" />
        <p>Bare repository — no working tree status available.</p>
      </div>
    );
  }

  if (isLoading && !status) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
        Reading working tree status...
      </div>
    );
  }

  const staged = status?.staged ?? [];
  const unstaged = status?.unstaged ?? [];
  const untracked = status?.untracked ?? [];
  const conflicted = status?.conflicted ?? [];
  const totalChanges = staged.length + unstaged.length + untracked.length + conflicted.length;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--tine-bg)]">
      {/* Upstream / working tree header */}
      <div className="flex items-center justify-between border-b border-slate-800 bg-[var(--tine-panel)] px-4 py-2.5 text-xs">
        <div className="flex items-center gap-3">
          <span className="font-semibold text-slate-100">Working Tree Changes</span>
          <span className="text-slate-500">
            {totalChanges === 0 ? "Clean" : `${totalChanges} file${totalChanges === 1 ? "" : "s"}`}
          </span>
        </div>
        {status?.upstream && (
          <div className="flex items-center gap-2 text-slate-400">
            <span className="font-mono text-[11px] text-sky-300">{status.upstream}</span>
            {status.aheadBehind && (
              <span className="inline-flex items-center gap-2 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px]">
                <span className="inline-flex items-center gap-0.5 text-emerald-300">
                  <ArrowUp className="h-3 w-3" />
                  {status.aheadBehind.ahead}
                </span>
                <span className="inline-flex items-center gap-0.5 text-amber-300">
                  <ArrowDown className="h-3 w-3" />
                  {status.aheadBehind.behind}
                </span>
              </span>
            )}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
        {totalChanges === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-slate-400">
            <CheckCircle2 className="h-8 w-8 text-emerald-500/70" />
            <p className="font-medium text-slate-200">Working tree clean</p>
            <p className="text-xs text-slate-500">No staged, unstaged, or untracked changes.</p>
          </div>
        ) : (
          <>
            {conflicted.length > 0 && (
              <section className="rounded-lg border border-rose-500/40 bg-rose-950/20">
                <div className="flex items-center justify-between border-b border-rose-500/30 px-3 py-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-rose-300 uppercase">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Unmerged Conflicts
                  </span>
                  <span className="rounded-full bg-rose-500/20 px-2 py-0.5 text-[11px] font-semibold text-rose-200">
                    {conflicted.length}
                  </span>
                </div>
                <ul className="divide-y divide-rose-500/20">
                  {conflicted.map((item) => (
                    <li
                      key={item.path}
                      className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                    >
                      <span className="truncate font-mono text-rose-100">{item.path}</span>
                      <span className="shrink-0 rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[11px] text-rose-200">
                        {conflictLabel(item.kind)}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <FileListSection
              title="Staged Changes"
              entries={staged}
              mode="staged"
              accentClass="text-emerald-300"
            />
            <FileListSection
              title="Unstaged Changes"
              entries={unstaged}
              mode="unstaged"
              accentClass="text-amber-300"
            />
            <FileListSection
              title="Untracked Files"
              entries={untracked}
              mode="untracked"
              accentClass="text-slate-300"
            />
          </>
        )}
      </div>
    </div>
  );
}
