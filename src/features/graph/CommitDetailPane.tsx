import { useQuery } from "@tanstack/react-query";
import {
  Copy,
  FileText,
  FolderGit2,
  GitCommitHorizontal,
  GitMerge,
  History as HistoryIcon,
  Loader2,
  RotateCcw,
  Undo2,
  User,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { DiffViewer } from "@/features/diff/DiffViewer";
import { FileContextMenu, type FileContextMenuItem } from "@/features/history/FileContextMenu";
import {
  resolveCommitBlameAccess,
  resolveCommitHistoryAccess,
} from "@/features/history/historyModel";
import { startCommitFileHistory } from "@/features/history/openHistory";
import { formatExactDate, statusBadgeMeta } from "@/lib/format";
import { getWorkspaceOrDefault } from "@/lib/workspaceModel";
import { useUiStore } from "@/stores/uiStore";
import { ipc, normalizeAppError } from "@/lib/ipc";
import type { CommitFileChange, DiffTarget } from "@/lib/types";

interface CommitDetailPaneProps {
  repoId: string;
  oid: string;
  onClose: () => void;
  onCherryPick: (oid: string) => void;
  onRevert: (oid: string) => void;
  onCreateWorktree?: (oid: string) => void;
  onUnavailable?: (message: string) => void;
}

export function CommitDetailPane({
  repoId,
  oid,
  onClose,
  onCherryPick,
  onRevert,
  onCreateWorktree,
  onUnavailable,
}: CommitDetailPaneProps) {
  const workspace = useUiStore(
    (s) => s.workspaces[repoId] ?? getWorkspaceOrDefault(s.workspaces, repoId),
  );
  const updateWorkspace = useUiStore((s) => s.updateWorkspace);
  const selectedPath = workspace.commitDetailSelectedPath;
  const setSelectedPath = (path: string | null) =>
    updateWorkspace(repoId, { commitDetailSelectedPath: path });
  const [fileMenu, setFileMenu] = useState<{
    file: CommitFileChange;
    x: number;
    y: number;
  } | null>(null);
  const unavailableNotifiedRef = useRef<string | null>(null);
  const headOid = useUiStore(
    (s) => s.openRepos.find((r) => r.repoId === repoId)?.info.headOid ?? null,
  );

  const { data: detail, isLoading, error } = useQuery({
    queryKey: ["repo", repoId, "commitDetail", oid],
    queryFn: () => ipc.getCommitDetail(repoId, oid),
    enabled: Boolean(oid) && ipc.isDesktop(),
    staleTime: 60_000,
  });

  const pendingFile = workspace.pendingCommitFile;
  useEffect(() => {
    setFileMenu(null);
    if (!detail) return;
    if (detail.files.length === 0) {
      if (selectedPath !== null) setSelectedPath(null);
      return;
    }
    const restored = pendingFile?.oid === oid ? pendingFile.path : null;
    if (pendingFile) {
      updateWorkspace(repoId, { pendingCommitFile: null });
    }
    const candidate = restored ?? selectedPath;
    const next =
      candidate && detail.files.some((file) => file.path === candidate)
        ? candidate
        : detail.files[0].path;
    if (next !== selectedPath) setSelectedPath(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, oid, pendingFile, selectedPath, repoId]);

  useEffect(() => {
    if (!error) {
      unavailableNotifiedRef.current = null;
      return;
    }
    const appError = normalizeAppError(error);
    if (
      appError.code === "invalidInput" &&
      /commit/i.test(appError.message) &&
      unavailableNotifiedRef.current !== oid
    ) {
      unavailableNotifiedRef.current = oid;
      onUnavailable?.(
        `The selected commit ${oid.slice(0, 7)} is no longer available. Selection was cleared.`,
      );
    }
  }, [error, oid, onUnavailable]);

  const selectedFile = useMemo(
    () => detail?.files.find((file) => file.path === selectedPath) ?? null,
    [detail, selectedPath],
  );
  const diffTarget: DiffTarget | null = useMemo(
    () =>
      selectedFile
        ? {
            kind: "commitFile",
            oid,
            path: selectedFile.path,
            oldPath: selectedFile.origPath,
            parentIndex: null,
          }
        : null,
    [oid, selectedFile],
  );
  const blameAccess = selectedFile ? resolveCommitBlameAccess(selectedFile) : null;
  const menuItems: FileContextMenuItem[] = useMemo(() => {
    if (!fileMenu) return [];
    const file = fileMenu.file;
    const historyAccess = resolveCommitHistoryAccess(file, oid);
    const blame = resolveCommitBlameAccess(file);
    return [
      {
        id: "history-commit",
        label: "File History at This Commit",
        description: `Start history at ${oid.slice(0, 7)} for ${file.path}`,
        icon: <HistoryIcon className="h-3.5 w-3.5" />,
        disabledReason: historyAccess.enabled ? null : historyAccess.reason,
        onSelect: () => {
          startCommitFileHistory(repoId, oid, file, "history");
        },
      },
      {
        id: "history-head",
        label: "File History from HEAD",
        description: `Trace ${file.path} starting from current HEAD`,
        icon: <HistoryIcon className="h-3.5 w-3.5" />,
        disabledReason: headOid ? null : "The repository has no commits yet.",
        onSelect: () => {
          startCommitFileHistory(repoId, oid, file, "historyHead");
        },
      },
      {
        id: "blame",
        label: "Blame This Version",
        description: `Line attribution for ${file.path} at ${oid.slice(0, 7)}`,
        icon: <User className="h-3.5 w-3.5" />,
        disabledReason: blame.reason,
        onSelect: () => {
          startCommitFileHistory(repoId, oid, file, "blame");
        },
      },
    ];
  }, [fileMenu, headOid, oid, repoId]);

  return (
    <div className="flex h-[44%] min-h-[240px] shrink-0 flex-col border-t border-slate-700/80 bg-[var(--tine-panel)]">
      {/* Commit metadata header */}
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-slate-800 px-4 py-2.5 text-xs">
        {isLoading && !detail ? (
          <div className="flex items-center gap-2 text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
            Loading commit details...
          </div>
        ) : error ? (
          <div className="text-rose-300">
            Failed to load commit details: {String((error as { message?: string }).message ?? error)}
          </div>
        ) : detail ? (
          <div className="min-w-[200px] flex-1">
            <div className="flex items-center gap-2">
              {detail.parents.length > 1 ? (
                <GitMerge className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              ) : (
                <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              )}
              <h3 className="truncate text-sm font-semibold text-slate-100">
                {detail.subject || "(no commit message)"}
              </h3>
            </div>
            {detail.body && (
              <pre className="mt-1 max-h-16 overflow-y-auto font-sans text-[11px] whitespace-pre-wrap text-slate-300">
                {detail.body}
              </pre>
            )}
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[11px] text-slate-400">
              <span>
                {detail.authorName}{" "}
                <span className="text-slate-500">&lt;{detail.authorEmail}&gt;</span>
              </span>
              <span>{formatExactDate(detail.commitTime)}</span>
              {detail.parents.length > 0 && (
                <span className="font-mono text-slate-500">
                  parents: {detail.parents.map((p) => p.slice(0, 7)).join(", ")}
                </span>
              )}
            </div>
          </div>
        ) : null}

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => onCherryPick(oid)}
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-emerald-500/50 hover:text-white"
            title="Cherry-pick this commit onto the current branch"
          >
            <Undo2 className="h-3 w-3 text-emerald-400" />
            Cherry-pick...
          </button>
          <button
            type="button"
            onClick={() => onRevert(oid)}
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-rose-500/50 hover:text-white"
            title="Create a commit that reverses this commit"
          >
            <RotateCcw className="h-3 w-3 text-rose-400" />
            Revert...
          </button>
          {onCreateWorktree && (
            <button
              type="button"
              onClick={() => onCreateWorktree(oid)}
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-sky-500/50 hover:text-white"
              title="Create a linked worktree starting at this commit"
            >
              <FolderGit2 className="h-3 w-3 text-sky-400" />
              Worktree...
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              void ipc.copyText(oid).catch((err) =>
                useUiStore
                  .getState()
                  .setRepoError(repoId, normalizeAppError(err)),
              )
            }
            className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-300 hover:border-slate-600 hover:text-white"
            title="Copy full commit SHA"
          >
            <Copy className="h-3 w-3" />
            {oid.slice(0, 7)}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            aria-label="Close commit details"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Changed files + Diff split */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex w-72 shrink-0 flex-col border-r border-slate-800 bg-[var(--tine-panel)]">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/50 px-3 py-1.5 text-[11px] font-semibold tracking-wide text-slate-400 uppercase">
            <span>Changed Files ({detail?.files.length ?? 0})</span>
            {selectedFile && (
              <span className="flex items-center gap-0.5 normal-case">
                <button
                  type="button"
                  onClick={() =>
                    startCommitFileHistory(repoId, oid, selectedFile, "history")
                  }
                  title="Open File History at this commit"
                  aria-label="Open File History at this commit"
                  className="rounded border border-slate-800 bg-slate-900 p-1 text-slate-400 hover:border-slate-600 hover:text-white"
                >
                  <HistoryIcon className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  disabled={!blameAccess?.enabled}
                  onClick={() =>
                    startCommitFileHistory(repoId, oid, selectedFile, "blame")
                  }
                  title={blameAccess?.reason ?? "Blame this file version"}
                  aria-label="Blame this file version"
                  className="rounded border border-slate-800 bg-slate-900 p-1 text-slate-400 hover:border-slate-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <User className="h-3 w-3" />
                </button>
              </span>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {detail && detail.files.length === 0 ? (
              <div className="p-3 text-xs text-slate-500 italic">No changed files</div>
            ) : (
              <ul className="divide-y divide-slate-800/40">
                {(detail?.files ?? []).map((file) => {
                  const badge = statusBadgeMeta(file.status);
                  const active = file.path === selectedPath;
                  return (
                    <li
                      key={`${file.path}-${file.origPath ?? ""}`}
                      onClick={() => setSelectedPath(file.path)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setSelectedPath(file.path);
                        setFileMenu({
                          file,
                          x: event.clientX,
                          y: event.clientY,
                        });
                      }}
                      className={`flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-xs transition ${
                        active
                          ? "bg-emerald-500/15 text-white"
                          : "text-slate-300 hover:bg-slate-800/60"
                      }`}
                    >
                      <span
                        className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[10px] font-bold ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      <FileText className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                      <span
                        className="min-w-0 flex-1 truncate font-mono text-[11px]"
                        title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                      >
                        {file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                      </span>
                      {file.isBinary ? (
                        <span className="shrink-0 font-mono text-[10px] text-slate-500">bin</span>
                      ) : (
                        <span className="flex shrink-0 items-center gap-1 font-mono text-[10px]">
                          {file.additions ? (
                            <span className="text-emerald-400">+{file.additions}</span>
                          ) : null}
                          {file.deletions ? (
                            <span className="text-rose-400">-{file.deletions}</span>
                          ) : null}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        <div className="min-w-0 flex-1 overflow-hidden">
          <DiffViewer
            repoId={repoId}
            target={diffTarget}
            emptyMessage="Select a changed file to inspect its commit diff."
            onOpenFileHistory={
              selectedFile
                ? () =>
                    startCommitFileHistory(repoId, oid, selectedFile, "history")
                : undefined
            }
            onOpenBlame={
              selectedFile
                ? () =>
                    startCommitFileHistory(repoId, oid, selectedFile, "blame")
                : undefined
            }
            historyDisabledReason={null}
            blameDisabledReason={blameAccess?.reason ?? null}
          />
        </div>
      </div>
      {fileMenu && (
        <FileContextMenu
          title={fileMenu.file.path}
          subtitle={
            fileMenu.file.origPath
              ? `${fileMenu.file.origPath} → ${fileMenu.file.path}`
              : `${oid.slice(0, 7)} · ${fileMenu.file.status}`
          }
          items={menuItems}
          x={fileMenu.x}
          y={fileMenu.y}
          onClose={() => setFileMenu(null)}
        />
      )}
    </div>
  );
}
