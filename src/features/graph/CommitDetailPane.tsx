import { useQuery, useQueryClient } from "@tanstack/react-query";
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
import { useCommandHandlers } from "@/commands/commandRegistry";
import { DiffViewer } from "@/features/diff/DiffViewer";
import { FileContextMenu, type FileContextMenuItem } from "@/features/history/FileContextMenu";
import {
  historyEntryStatusLabel,
  resolveCommitBlameAccess,
  resolveCommitHistoryAccess,
} from "@/features/history/historyModel";
import { startCommitFileHistory } from "@/features/history/openHistory";
import { t as translateGlobal, useI18n } from "@/i18n";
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
  const { t } = useI18n();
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

  const queryClient = useQueryClient();
  const [queryOid, setQueryOid] = useState(oid);
  useEffect(() => {
    // Serve cached commit details immediately; briefly debounce rapid keyboard arrow traversal
    // so holding or tapping ArrowDown does not flood Git with throwaway detail queries.
    if (queryClient.getQueryData(["repo", repoId, "commitDetail", oid])) {
      setQueryOid(oid);
      return;
    }
    const timer = window.setTimeout(() => setQueryOid(oid), 90);
    return () => window.clearTimeout(timer);
  }, [oid, queryClient, repoId]);

  const { data: detail, isLoading, error } = useQuery({
    queryKey: ["repo", repoId, "commitDetail", queryOid],
    queryFn: () => ipc.getCommitDetail(repoId, queryOid),
    enabled: Boolean(queryOid) && ipc.isDesktop(),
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
        translateGlobal("graph.detail.commitUnavailable", { sha: oid.slice(0, 7) }),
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
  const historyAccess = selectedFile
    ? resolveCommitHistoryAccess(selectedFile, oid)
    : null;
  const blameAccess = selectedFile ? resolveCommitBlameAccess(selectedFile) : null;

  useCommandHandlers(repoId, {
    "history.openFileHistory": {
      getAvailability: () => {
        if (!selectedFile) {
          return { enabled: false, reason: translateGlobal("graph.detail.selectChangedFileFirst") };
        }
        if (!historyAccess?.enabled) {
          return {
            enabled: false,
            reason: historyAccess?.reason ?? translateGlobal("changes.disabled.historyUnavailable"),
          };
        }
        return { enabled: true, reason: null };
      },
      execute: () => {
        if (!selectedFile || !historyAccess?.enabled) return;
        startCommitFileHistory(repoId, oid, selectedFile, "history");
      },
    },
    "history.openBlame": {
      getAvailability: () => {
        if (!selectedFile) {
          return { enabled: false, reason: translateGlobal("graph.detail.selectChangedFileFirst") };
        }
        if (!blameAccess?.enabled) {
          return {
            enabled: false,
            reason: blameAccess?.reason ?? translateGlobal("changes.disabled.blameUnavailable"),
          };
        }
        return { enabled: true, reason: null };
      },
      execute: () => {
        if (!selectedFile || !blameAccess?.enabled) return;
        startCommitFileHistory(repoId, oid, selectedFile, "blame");
      },
    },
  });
  const menuItems: FileContextMenuItem[] = useMemo(() => {
    if (!fileMenu) return [];
    const file = fileMenu.file;
    const historyAccess = resolveCommitHistoryAccess(file, oid);
    const blame = resolveCommitBlameAccess(file);
    return [
      {
        id: "history-commit",
        label: t("graph.menu.fileHistoryAtCommit"),
        description: t("graph.menu.fileHistoryAtCommitDesc", {
          sha: oid.slice(0, 7),
          path: file.path,
        }),
        icon: <HistoryIcon className="h-3.5 w-3.5" />,
        disabledReason: historyAccess.enabled ? null : historyAccess.reason,
        onSelect: () => {
          startCommitFileHistory(repoId, oid, file, "history");
        },
      },
      {
        id: "history-head",
        label: t("graph.menu.fileHistoryFromHead"),
        description: t("graph.menu.fileHistoryFromHeadDesc", { path: file.path }),
        icon: <HistoryIcon className="h-3.5 w-3.5" />,
        disabledReason: headOid ? null : t("graph.menu.noCommitsYet"),
        onSelect: () => {
          startCommitFileHistory(repoId, oid, file, "historyHead");
        },
      },
      {
        id: "blame",
        label: t("graph.menu.blameThisVersion"),
        description: t("graph.menu.blameThisVersionDesc", {
          path: file.path,
          sha: oid.slice(0, 7),
        }),
        icon: <User className="h-3.5 w-3.5" />,
        disabledReason: blame.reason,
        onSelect: () => {
          startCommitFileHistory(repoId, oid, file, "blame");
        },
      },
    ];
  }, [fileMenu, headOid, oid, repoId, t]);

  return (
    <div
      tabIndex={-1}
      data-tine-commit-detail="true"
      className="flex h-[44%] min-h-[240px] shrink-0 flex-col border-t border-border-strong bg-panel outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus-ring"
    >
      {/* Commit metadata header */}
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-border px-4 py-2.5 text-xs">
        {isLoading && !detail ? (
          <div className="flex items-center gap-2 text-text-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-icon" />
            {t("graph.detail.loading")}
          </div>
        ) : error ? (
          <div className="text-danger-text">
            {t("graph.detail.loadFailed", {
              message: String((error as { message?: string }).message ?? error),
            })}
          </div>
        ) : detail ? (
          <div className="min-w-[200px] flex-1">
            <div className="flex items-center gap-2">
              {detail.parents.length > 1 ? (
                <GitMerge className="h-3.5 w-3.5 shrink-0 text-info-icon" />
              ) : (
                <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-accent-icon" />
              )}
              <h3 className="truncate text-sm font-semibold text-text-strong">
                {detail.subject || t("common.noCommitMessage")}
              </h3>
            </div>
            {detail.body && (
              <pre className="mt-1 max-h-16 overflow-y-auto font-sans text-caption whitespace-pre-wrap text-text-secondary">
                {detail.body}
              </pre>
            )}
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-caption text-text-muted">
              <span>
                {detail.authorName}{" "}
                <span className="text-text-faint">&lt;{detail.authorEmail}&gt;</span>
              </span>
              <span>{formatExactDate(detail.commitTime)}</span>
              {detail.parents.length > 0 && (
                <span className="font-mono text-text-faint">
                  {t("graph.detail.parents", {
                    parents: detail.parents.map((p) => p.slice(0, 7)).join(", "),
                  })}
                </span>
              )}
            </div>
          </div>
        ) : null}

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => onCherryPick(oid)}
            className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2 py-1 text-caption font-medium text-text hover:border-accent-border hover:bg-control-hover hover:text-text-strong"
            title={t("graph.detail.cherryPickTooltip")}
          >
            <Undo2 className="h-3 w-3 text-accent-icon" />
            {t("graph.detail.cherryPick")}
          </button>
          <button
            type="button"
            onClick={() => onRevert(oid)}
            className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2 py-1 text-caption font-medium text-text hover:border-danger-border hover:bg-control-hover hover:text-text-strong"
            title={t("graph.detail.revertTooltip")}
          >
            <RotateCcw className="h-3 w-3 text-danger-icon" />
            {t("graph.detail.revert")}
          </button>
          {onCreateWorktree && (
            <button
              type="button"
              onClick={() => onCreateWorktree(oid)}
              className="inline-flex items-center gap-1 rounded border border-border-strong bg-control-bg px-2 py-1 text-caption font-medium text-text hover:border-info-border hover:bg-control-hover hover:text-text-strong"
              title={t("graph.detail.worktreeTooltip")}
            >
              <FolderGit2 className="h-3 w-3 text-info-icon" />
              {t("graph.detail.worktree")}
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
            className="inline-flex items-center gap-1.5 rounded border border-border-strong bg-control-bg px-2 py-1 font-mono text-caption text-text-secondary hover:bg-control-hover hover:text-text-strong"
            title={t("graph.detail.copyShaTooltip")}
          >
            <Copy className="h-3 w-3" />
            {oid.slice(0, 7)}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-text-muted hover:bg-hover hover:text-text-strong"
            aria-label={t("graph.detail.closeAria")}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Changed files + Diff split */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex w-72 shrink-0 flex-col border-r border-border bg-panel">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-subtle px-3 py-1.5 text-caption font-semibold tracking-wide text-text-muted uppercase">
            <span>{t("graph.detail.changedFilesCount", { count: detail?.files.length ?? 0 })}</span>
            {selectedFile && (
              <span className="flex items-center gap-0.5 normal-case">
                <button
                  type="button"
                  onClick={() =>
                    startCommitFileHistory(repoId, oid, selectedFile, "history")
                  }
                  title={t("graph.detail.openHistoryTooltip")}
                  aria-label={t("graph.detail.openHistoryTooltip")}
                  className="rounded border border-border bg-control-bg p-1 text-text-muted hover:border-border-strong hover:text-text-strong"
                >
                  <HistoryIcon className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  disabled={!blameAccess?.enabled}
                  onClick={() =>
                    startCommitFileHistory(repoId, oid, selectedFile, "blame")
                  }
                  title={blameAccess?.reason ?? t("graph.detail.blameVersionTooltip")}
                  aria-label={t("graph.detail.blameVersionTooltip")}
                  className="rounded border border-border bg-control-bg p-1 text-text-muted hover:border-border-strong hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <User className="h-3 w-3" />
                </button>
              </span>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {detail && detail.files.length === 0 ? (
              <div className="p-3 text-xs text-text-faint italic">{t("graph.detail.noChangedFiles")}</div>
            ) : (
              <ul className="divide-y divide-border-subtle">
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
                          ? "bg-selected text-text-strong"
                          : "text-text-secondary hover:bg-hover"
                      }`}
                    >
                      <span
                        className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-micro font-bold ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      <FileText className="h-3.5 w-3.5 shrink-0 text-text-faint" />
                      <span
                        className="min-w-0 flex-1 truncate font-mono text-caption"
                        title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                      >
                        {file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                      </span>
                      {file.isBinary ? (
                        <span className="shrink-0 font-mono text-micro text-text-faint">
                          {t("common.binaryShort")}
                        </span>
                      ) : (
                        <span className="flex shrink-0 items-center gap-1 font-mono text-micro">
                          {file.additions ? (
                            <span className="text-diff-add-sign">+{file.additions}</span>
                          ) : null}
                          {file.deletions ? (
                            <span className="text-diff-del-sign">-{file.deletions}</span>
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
            emptyMessage={t("graph.detail.emptyDiff")}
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
              : `${oid.slice(0, 7)} · ${historyEntryStatusLabel(fileMenu.file.status)}`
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
