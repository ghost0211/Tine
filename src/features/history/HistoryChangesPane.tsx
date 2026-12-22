import { useQuery } from "@tanstack/react-query";
import { GitMerge, RotateCcw } from "lucide-react";
import { useMemo } from "react";
import { DiffViewer } from "@/features/diff/DiffViewer";
import { ipc } from "@/lib/ipc";
import type { FileHistoryEntry, HistoricalFileDiffRequest } from "@/lib/types";
import { useHistoryStore } from "./historyStore";
import {
  describeDiffComparison,
  historicalDiffQueryKey,
  historyEntryPathLabel,
  type HistoryWorkspace,
} from "./historyModel";

const EMPTY_REQUEST: HistoricalFileDiffRequest = {
  oid: "",
  path: "",
  oldPath: null,
  parentIndex: null,
  forceLarge: false,
};

interface HistoryChangesPaneProps {
  repoId: string;
  workspace: HistoryWorkspace;
  selectedEntry: FileHistoryEntry | null;
}

export function HistoryChangesPane({
  repoId,
  workspace,
  selectedEntry,
}: HistoryChangesPaneProps) {
  const patch = (updater: Partial<HistoryWorkspace>) => {
    useHistoryStore.getState().patch(repoId, workspace.id, updater);
  };

  const override = workspace.changesOverride;
  const target = useMemo(() => {
    if (override) {
      return {
        oid: override.oid,
        path: override.path,
        oldPath: override.oldPath,
        parentIndex: override.parentIndex,
      };
    }
    if (!selectedEntry) return null;
    return {
      oid: selectedEntry.oid,
      path: selectedEntry.path,
      oldPath: selectedEntry.origPath,
      parentIndex: workspace.diffParentIndex,
    };
  }, [override, selectedEntry, workspace.diffParentIndex]);

  const forceLarge = workspace.changesForceLarge;
  const request = useMemo<HistoricalFileDiffRequest | null>(
    () =>
      target
        ? {
            oid: target.oid,
            path: target.path,
            oldPath: target.oldPath ?? null,
            parentIndex: target.parentIndex ?? null,
            forceLarge,
          }
        : null,
    [target, forceLarge],
  );

  const query = useQuery({
    queryKey: historicalDiffQueryKey(repoId, request ?? EMPTY_REQUEST),
    queryFn: ({ signal }) =>
      ipc.getHistoricalFileDiff(repoId, request!, signal),
    enabled: Boolean(request) && ipc.isDesktop(),
    staleTime: 60_000,
    gcTime: forceLarge ? 0 : 5 * 60_000,
  });

  if (!target) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-xs text-slate-500">
        Select a commit in File History to view its changes.
      </div>
    );
  }

  const data = query.data;
  const parentCount = data?.parents.length ?? 0;
  const activeParent = data?.parentIndex ?? target.parentIndex ?? 1;

  const setParent = (parent: number) => {
    if (override) {
      patch({
        changesOverride: { ...override, parentIndex: parent === 1 ? null : parent },
        changesForceLarge: false,
      });
    } else {
      patch({
        diffParentIndex: parent === 1 ? null : parent,
        changesForceLarge: false,
      });
    }
  };

  const pathLabel = selectedEntry && !override
    ? historyEntryPathLabel(selectedEntry)
    : target.path;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {override && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-sky-500/30 bg-sky-950/25 px-3 py-1 text-[11px] text-sky-200">
          <span className="min-w-0 truncate">
            Showing changes for commit {override.oid.slice(0, 7)} · {pathLabel}
          </span>
          <button
            type="button"
            onClick={() => patch({ changesOverride: null, changesForceLarge: false })}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-slate-300 hover:text-white"
          >
            <RotateCcw className="h-3 w-3" />
            Back to selected entry
          </button>
        </div>
      )}
      {data?.isMerge && parentCount > 1 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900/40 px-3 py-1 text-[11px] text-slate-400">
          <GitMerge className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          <span>Compare against</span>
          <select
            value={activeParent}
            onChange={(event) => setParent(Number(event.target.value))}
            className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-200 outline-none focus:border-emerald-500/70"
            aria-label="Comparison parent"
          >
            {data.parents.map((parent, index) => (
              <option key={parent} value={index + 1}>
                Parent {index + 1} · {parent.slice(0, 7)}
              </option>
            ))}
          </select>
          <span className="min-w-0 flex-1 truncate" title={describeDiffComparison(data)}>
            {describeDiffComparison(data)}
          </span>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        <DiffViewer
          repoId={repoId}
          target={null}
          history={{
            key: `${target.oid}:${target.path}:${target.oldPath ?? ""}:${target.parentIndex ?? 0}:${forceLarge}`,
            diff: data?.diff,
            isLoading: query.isLoading,
            error: query.error,
            forceLarge,
            onForceLarge: () => patch({ changesForceLarge: true }),
            comparisonLabel: data ? describeDiffComparison(data) : null,
          }}
          emptyMessage="No diff available for this commit."
        />
      </div>
    </div>
  );
}
