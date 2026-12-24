import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  FolderGit2,
  GitCommitHorizontal,
  HardDrive,
  History as HistoryIcon,
  Loader2,
  Minus,
  Plus,
  RotateCcw,
  User,
} from "lucide-react";
import {
  lazy,
  Suspense,
  type KeyboardEvent,
  type Ref,
  useImperativeHandle,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useCommandHandlers } from "@/commands/commandRegistry";
import { DiffViewer } from "@/features/diff/DiffViewer";
import { SubmoduleChangeView } from "./SubmoduleChangeView";
import { FileContextMenu, type FileContextMenuItem } from "@/features/history/FileContextMenu";
import {
  resolveChangesBlameAccess,
  resolveChangesHistoryAccess,
} from "@/features/history/historyModel";
import { startChangesFileHistory } from "@/features/history/openHistory";
import { conflictLabel, statusBadgeMeta } from "@/lib/format";
import { ipc, normalizeAppError } from "@/lib/ipc";
import { formatLfsBytes, lfsStatusMeta } from "@/lib/lfsModel";
import { refreshRelatedWorktrees } from "@/lib/repoRefresh";
import { isImeEvent } from "@/lib/shortcutParser";
import type { DiffTarget, StatusEntry, StatusSummary } from "@/lib/types";
import {
  afterCommit,
  getWorkspaceOrDefault,
  reconcileAmendState,
  reconcileChangesSelection,
  type ChangesSelection,
} from "@/lib/workspaceModel";
import {
  formatWithShortcut,
  useCommandShortcutLabel,
} from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";

const ConflictEditor = lazy(() =>
  import("@/features/conflict/ConflictEditor").then((module) => ({
    default: module.ConflictEditor,
  })),
);

const LfsManagerDialog = lazy(() =>
  import("@/features/lfs/LfsManagerDialog").then((module) => ({
    default: module.LfsManagerDialog,
  })),
);

const TrackPatternDialog = lazy(() =>
  import("@/features/lfs/LfsDialogs").then((module) => ({
    default: module.TrackPatternDialog,
  })),
);

interface ChangesPanelProps {
  ref: Ref<ChangesPanelHandle>;
  repoId: string;
  status: StatusSummary | undefined;
  isLoading: boolean;
  isBare: boolean;
  onOpenRepoPath?: (path: string) => void;
}

type SelectedChange =
  | { section: "staged"; entry: StatusEntry }
  | { section: "unstaged"; entry: StatusEntry }
  | { section: "untracked"; entry: StatusEntry };

function selectionKey(sel: SelectedChange | null): string | null {
  if (!sel) return null;
  return `${sel.section}:${sel.entry.path}:${sel.entry.origPath ?? ""}`;
}

export interface ChangesPanelHandle {
  closeConflict: () => void;
}

export function ChangesPanel({
  ref,
  repoId,
  status,
  isLoading,
  isBare,
  onOpenRepoPath,
}: ChangesPanelProps) {
  const queryClient = useQueryClient();
  const workspace = useUiStore(
    (s) => s.workspaces[repoId] ?? getWorkspaceOrDefault(s.workspaces, repoId),
  );
  const updateWorkspace = useUiStore((s) => s.updateWorkspace);
  const reportError = useCallback(
    (err: unknown) => {
      useUiStore
        .getState()
        .setRepoError(repoId, normalizeAppError(err));
    },
    [repoId],
  );

  const [fileMenu, setFileMenu] = useState<{
    item: SelectedChange;
    x: number;
    y: number;
  } | null>(null);
  const headOid = useUiStore(
    (s) => s.openRepos.find((r) => r.repoId === repoId)?.info.headOid ?? null,
  );
  const [openConflictPath, setOpenConflictPath] = useState<string | null>(null);
  const [lfsDetailPath, setLfsDetailPath] = useState<string | null>(null);
  const [lfsTrackPath, setLfsTrackPath] = useState<string | null>(null);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const [amendNotice, setAmendNotice] = useState<string | null>(null);
  useImperativeHandle(ref, () => ({
    closeConflict() {
      setOpenConflictPath(null);
      setConflictNotice(null);
    },
  }), []);

  const changesListRef = useRef<HTMLDivElement | null>(null);
  const commitTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const diffContainerRef = useRef<HTMLDivElement | null>(null);
  const restoredScrollRef = useRef(false);
  const scrollFrameRef = useRef<number | null>(null);
  const latestChangesScrollRef = useRef(0);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmDiscardKey, setConfirmDiscardKey] = useState<string | null>(null);
  const commitShortcut = useCommandShortcutLabel("changes.commit");
  const stageShortcut = useCommandShortcutLabel("changes.stageSelected");
  const unstageShortcut = useCommandShortcutLabel("changes.unstageSelected");

  const committing = workspace.committing;
  const [commitNotice, setCommitNotice] = useState<string | null>(null);

  const staged = useMemo(() => status?.staged ?? [], [status?.staged]);
  const unstaged = useMemo(() => status?.unstaged ?? [], [status?.unstaged]);
  const untracked = useMemo(() => status?.untracked ?? [], [status?.untracked]);
  const conflicted = useMemo(() => status?.conflicted ?? [], [status?.conflicted]);

  const unstagedCombined: SelectedChange[] = useMemo(
    () => [
      ...unstaged.map((entry): SelectedChange => ({ section: "unstaged", entry })),
      ...untracked.map((entry): SelectedChange => ({ section: "untracked", entry })),
    ],
    [unstaged, untracked],
  );
  const allItems: SelectedChange[] = useMemo(
    () => [
      ...staged.map((entry): SelectedChange => ({ section: "staged", entry })),
      ...unstagedCombined,
    ],
    [staged, unstagedCombined],
  );
  const selected: SelectedChange | null = useMemo(() => {
    const selection = workspace.changesSelection;
    if (!selection) return null;
    return (
      allItems.find(
        (item) =>
          item.section === selection.section &&
          item.entry.path === selection.path,
      ) ??
      allItems.find((item) => item.entry.path === selection.path) ??
      null
    );
  }, [allItems, workspace.changesSelection]);

  const selectItem = useCallback(
    (item: SelectedChange | null) => {
      const next: ChangesSelection | null = item
        ? {
            section: item.section,
            path: item.entry.path,
            origPath: item.entry.origPath ?? null,
          }
        : null;
      updateWorkspace(repoId, { changesSelection: next });
    },
    [repoId, updateWorkspace],
  );

  // Reconcile the saved selection whenever Local Changes refreshes. Never
  // reconcile against an undefined status while the repo is still opening.
  useEffect(() => {
    if (!status) return;
    const items = allItems.map((item) => ({
      section: item.section,
      path: item.entry.path,
      origPath: item.entry.origPath ?? null,
    }));
    const result = reconcileChangesSelection(
      getWorkspaceOrDefault(useUiStore.getState().workspaces, repoId)
        .changesSelection,
      items,
    );
    const previous = workspace.changesSelection;
    if (
      (previous?.section ?? null) !== (result.selection?.section ?? null) ||
      (previous?.path ?? null) !== (result.selection?.path ?? null) ||
      (previous?.origPath ?? null) !== (result.selection?.origPath ?? null)
    ) {
      updateWorkspace(repoId, { changesSelection: result.selection });
    }
    if (result.missingSavedPath && allItems.length > 0) {
      setSelectionNotice(
        `${result.missingSavedPath} is no longer in Local Changes. Selected the nearest available file instead.`,
      );
    }
  }, [
    allItems,
    repoId,
    status,
    updateWorkspace,
    workspace.changesSelection,
  ]);

  const pendingChangesPath = workspace.pendingChangesPath;
  useEffect(() => {
    if (!pendingChangesPath || !status) return;
    const found = allItems.find(
      (item) => item.entry.path === pendingChangesPath,
    );
    if (found) {
      selectItem(found);
      window.requestAnimationFrame(() => {
        const node = Array.from(
          changesListRef.current?.querySelectorAll<HTMLElement>(
            "[data-file-path]",
          ) ?? [],
        ).find((element) => element.dataset.filePath === pendingChangesPath);
        node?.scrollIntoView({ block: "nearest" });
      });
    } else if (pendingChangesPath) {
      setSelectionNotice(
        `${pendingChangesPath} is no longer in Local Changes. It could not be selected.`,
      );
    }
    updateWorkspace(repoId, { pendingChangesPath: null });
  }, [pendingChangesPath, status, allItems, repoId, selectItem, updateWorkspace]);

  // Restore the file list scroll once the current status has rendered.
  useEffect(() => {
    if (restoredScrollRef.current || !status || isLoading) return;
    restoredScrollRef.current = true;
    const top = workspace.changesScrollTop;
    if (top > 0 && changesListRef.current) {
      window.requestAnimationFrame(() => {
        if (changesListRef.current) changesListRef.current.scrollTop = top;
      });
    }
  }, [status, isLoading, workspace.changesScrollTop]);

  useEffect(() => {
    return () => {
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current);
      }
    };
  }, []);

  // A checkout changes the commit that Amend and any pending discard would affect.
  useEffect(() => {
    setConfirmDiscardKey(null);
  }, [status?.branchHead, status?.branchOid]);

  const amendState = reconcileAmendState(
    workspace,
    status?.branchOid ?? null,
    status?.branchHead ?? null,
    Boolean(status),
  );
  const amend = amendState.amend;
  const commitMessage = workspace.commitMessage;
  useEffect(() => {
    if (!status || !workspace.amend) return;
    const result = reconcileAmendState(
      workspace,
      status.branchOid ?? null,
      status.branchHead ?? null,
      true,
    );
    if (!result.amend) {
      updateWorkspace(repoId, {
        amend: false,
        amendHeadOid: null,
        amendBranch: null,
      });
      setAmendNotice(result.notice);
    }
  }, [repoId, status, updateWorkspace, workspace]);

  const invalidateAfterMutation = useCallback(
    async (refreshGraph: boolean) => {
      if (refreshGraph) {
        await Promise.all([
          refreshRelatedWorktrees(queryClient, repoId, true),
          queryClient.invalidateQueries({ queryKey: ["commandLog"] }),
        ]);
        return;
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["repo", repoId, "status"] }),
        queryClient.invalidateQueries({ queryKey: ["repo", repoId, "diff"] }),
        queryClient.invalidateQueries({ queryKey: ["repo", repoId, "submodules"] }),
        queryClient.invalidateQueries({ queryKey: ["repo", repoId, "submoduleDetail"] }),
        queryClient.invalidateQueries({ queryKey: ["repo", repoId, "worktrees"] }),
        queryClient.invalidateQueries({ queryKey: ["commandLog"] }),
      ]);
    },
    [queryClient, repoId],
  );

  const runAction = useCallback(
    async (key: string, fn: () => Promise<void>, refreshGraph = false) => {
      setBusyKey(key);
      useUiStore.getState().setRepoError(repoId, null);
      setConfirmDiscardKey(null);
      try {
        await fn();
        await invalidateAfterMutation(refreshGraph);
      } catch (err) {
        reportError(err);
      } finally {
        setBusyKey(null);
      }
    },
    [invalidateAfterMutation, repoId, reportError],
  );

  const handleStageEntry = (entry: StatusEntry, expectedPatchId?: string | null) => {
    const paths = entry.origPath ? [entry.origPath, entry.path] : [entry.path];
    void runAction(`stage:${entry.path}`, () => ipc.stageFiles(repoId, paths, expectedPatchId, selected?.section === "untracked"));
  };

  const handleUnstageEntry = (entry: StatusEntry, expectedPatchId?: string | null) => {
    const paths = entry.origPath ? [entry.origPath, entry.path] : [entry.path];
    void runAction(`unstage:${entry.path}`, () => ipc.unstageFiles(repoId, paths, expectedPatchId));
  };

  const handleDiscardItem = (item: SelectedChange) => {
    if (item.entry.isSubmodule) {
      reportError(
        new Error(
          "Submodule entries cannot be discarded like regular files. Use the Submodules sidebar section instead.",
        ),
      );
      return;
    }
    const key = selectionKey(item);
    if (confirmDiscardKey !== key) {
      setConfirmDiscardKey(key);
      return;
    }
    const tracked = item.section === "unstaged" ? [item.entry.path] : [];
    const untrackedPaths = item.section === "untracked" ? [item.entry.path] : [];
    void runAction(`discard:${item.entry.path}`, () =>
      ipc.discardFiles(repoId, tracked, untrackedPaths),
    );
  };

  const handleToggleAmend = async (checked: boolean) => {
    if (!checked) {
      updateWorkspace(repoId, {
        amend: false,
        amendHeadOid: null,
        amendBranch: null,
      });
      setAmendNotice(null);
      return;
    }
    const currentOid = status?.branchOid ?? headOid;
    const currentBranch = status?.branchHead ?? null;
    updateWorkspace(repoId, {
      amend: true,
      amendHeadOid: currentOid,
      amendBranch: currentBranch,
    });
    setAmendNotice(null);
    if (!commitMessage.trim()) {
      try {
        const lastMsg = await ipc.getLastCommitMessage(repoId);
        const current = useUiStore.getState().workspaces[repoId];
        if (lastMsg && current?.amend && current.amendHeadOid === currentOid &&
            current.amendBranch === currentBranch && !current.commitMessage.trim()) {
          updateWorkspace(repoId, { commitMessage: lastMsg });
        }
      } catch (err) {
        reportError(err);
      }
    }
  };

  const canCommit =
    Boolean(status) && !committing && busyKey === null &&
    commitMessage.trim().length > 0 &&
    (staged.length > 0 || amend) &&
    conflicted.length === 0;

  const handleCommit = useCallback(async () => {
    if (!canCommit) return;
    updateWorkspace(repoId, { committing: true });
    useUiStore.getState().setRepoError(repoId, null);
    setCommitNotice(null);
    const messageAtSubmit = commitMessage;
    const amendAtSubmit = amend;
    try {
      const res = await ipc.createCommit(
        repoId, messageAtSubmit, amendAtSubmit, workspace.amendHeadOid, workspace.amendBranch,
      );
      updateWorkspace(repoId, (current) => afterCommit(current, messageAtSubmit));
      setCommitNotice(
        res.oid
          ? `${amendAtSubmit ? "Amended" : "Committed"} ${res.oid.slice(0, 7)}`
          : res.summary,
      );
      await invalidateAfterMutation(true);
    } catch (err) {
      reportError(err);
    } finally {
      updateWorkspace(repoId, { committing: false });
    }
  }, [
    amend,
    canCommit,
    workspace.amendHeadOid,
    workspace.amendBranch,
    commitMessage,
    invalidateAfterMutation,
    repoId,
    reportError,
    updateWorkspace,
  ]);

  const handleChangesListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeEvent(event)) return;
    const target = event.target as HTMLElement | null;
    if (target && target.closest("button, input, textarea, select")) return;
    if (allItems.length === 0) return;

    const currentIndex = selected
      ? allItems.findIndex((item) => selectionKey(item) === selectionKey(selected))
      : -1;

    let nextIndex = -1;
    if (event.key === "ArrowDown") {
      nextIndex = currentIndex < 0 ? 0 : Math.min(allItems.length - 1, currentIndex + 1);
    } else if (event.key === "ArrowUp") {
      nextIndex = currentIndex < 0 ? allItems.length - 1 : Math.max(0, currentIndex - 1);
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = allItems.length - 1;
    } else if (event.key === "Enter") {
      event.preventDefault();
      const diffScroll = diffContainerRef.current?.querySelector<HTMLElement>(
        '[data-tine-context="diff-viewer"]',
      );
      diffScroll?.focus();
      return;
    }
    if (nextIndex < 0) return;

    event.preventDefault();
    const nextItem = allItems[nextIndex];
    if (!nextItem) return;
    selectItem(nextItem);
    const nextKey = selectionKey(nextItem);
    window.requestAnimationFrame(() => {
      const node = Array.from(
        changesListRef.current?.querySelectorAll<HTMLElement>(
          "[data-tine-changes-item]",
        ) ?? [],
      ).find((el) => el.dataset.tineChangesItem === nextKey);
      node?.scrollIntoView({ block: "nearest" });
    });
  };

  const handleOpenFileMenu = (
    item: SelectedChange,
    event: React.MouseEvent,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setFileMenu({ item, x: event.clientX, y: event.clientY });
  };

  const fileMenuItems: FileContextMenuItem[] = useMemo(() => {
    if (!fileMenu) return [];
    const { item } = fileMenu;
    if (item.entry.isSubmodule) {
      return [
        {
          id: "open-submodule",
          label: "Open Submodule in New Tab",
          description: item.entry.path,
          icon: <FolderGit2 className="h-3.5 w-3.5" />,
          disabledReason: onOpenRepoPath ? null : "Unavailable",
          onSelect: () => {
            void ipc
              .verifySubmoduleOpenPath(repoId, item.entry.path)
              .then((verified) => onOpenRepoPath?.(verified))
              .catch(reportError);
          },
        },
        {
          id: "stage-submodule",
          label:
            item.section === "staged"
              ? "Unstage Gitlink Pointer"
              : "Stage Gitlink Pointer",
          description: "Updates only the recorded commit pointer in the parent repository",
          icon:
            item.section === "staged" ? (
              <Minus className="h-3.5 w-3.5" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            ),
          disabledReason: null,
          onSelect: () => {
            if (item.section === "staged") handleUnstageEntry(item.entry);
            else handleStageEntry(item.entry);
          },
        },
        {
          id: "blame-disabled",
          label: "Blame",
          description: item.entry.path,
          icon: <User className="h-3.5 w-3.5" />,
          disabledReason: "Blame is not supported for submodule gitlink entries.",
          onSelect: () => {},
        },
      ];
    }
    const historyAccess = resolveChangesHistoryAccess(
      item.entry,
      item.section,
      headOid !== null,
    );
    const blameAccess = resolveChangesBlameAccess(
      item.entry,
      item.section,
      headOid !== null,
    );
    return [
      {
        id: "history",
        label: "File History",
        description: `${item.section === "staged" ? "Staged" : item.section === "untracked" ? "Untracked" : "Unstaged"} · ${item.entry.origPath ? `${item.entry.origPath} → ${item.entry.path}` : item.entry.path}`,
        icon: <HistoryIcon className="h-3.5 w-3.5" />,
        disabledReason: historyAccess.enabled ? null : historyAccess.reason,
        onSelect: () => {
          startChangesFileHistory(repoId, item.entry, item.section, "history");
        },
      },
      {
        id: "blame",
        label: "Blame",
        description: `Blame the working tree file ${item.entry.path}`,
        icon: <User className="h-3.5 w-3.5" />,
        disabledReason: blameAccess.enabled ? null : blameAccess.reason,
        onSelect: () => {
          startChangesFileHistory(repoId, item.entry, item.section, "blame");
        },
      },
      ...(item.entry.isLfs
        ? [
            {
              id: "lfs-details",
              label: "View LFS Details…",
              description: "Inspect pointer, cache, endpoint, and checkout actions",
              icon: <HardDrive className="h-3.5 w-3.5" />,
              disabledReason: null,
              onSelect: () => setLfsDetailPath(item.entry.path),
            },
          ]
        : [
            {
              id: "lfs-track",
              label: "Track with Git LFS…",
              description: `Add literal rule for ${item.entry.path}`,
              icon: <HardDrive className="h-3.5 w-3.5" />,
              disabledReason: null,
              onSelect: () => setLfsTrackPath(item.entry.path),
            },
          ]),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileMenu, headOid, onOpenRepoPath, repoId, reportError]);

  const selectedHistoryAccess = selected
    ? resolveChangesHistoryAccess(selected.entry, selected.section, headOid !== null)
    : null;
  const selectedBlameAccess = selected
    ? resolveChangesBlameAccess(selected.entry, selected.section, headOid !== null)
    : null;

  const commitDisabledReason = (() => {
    if (isBare) return "Bare repositories have no working tree to commit.";
    if (!status) return "Repository status is still loading.";
    if (committing) return "A commit is already in progress.";
    if (conflicted.length > 0) return "Resolve all merge conflicts before committing.";
    if (staged.length === 0 && !amend) return "Stage at least one file (or enable Amend) first.";
    if (!commitMessage.trim()) return "Enter a commit message first.";
    return null;
  })();

  useCommandHandlers(
    repoId,
    {
      "changes.focusCommitMessage": {
        getAvailability: () =>
          isBare
            ? { enabled: false, reason: "Bare repositories have no commit box." }
            : { enabled: true, reason: null },
        execute: () => {
          commitTextareaRef.current?.focus();
        },
      },
      "changes.stageSelected": {
        getAvailability: () => {
          if (isBare) return { enabled: false, reason: "Bare repository." };
          if (busyKey !== null || committing) {
            return { enabled: false, reason: "Another file operation is in progress." };
          }
          if (!selected) {
            return { enabled: false, reason: "Select an unstaged or untracked file first." };
          }
          if (selected.section === "staged") {
            return { enabled: false, reason: "Selected file is already in Staged." };
          }
          return { enabled: true, reason: null };
        },
        validateSnapshot: (snapshot) => {
          if (!selected || !snapshot.changesSelection) {
            return "The selected file changed before staging could run.";
          }
          if (
            snapshot.changesSelection.path !== selected.entry.path ||
            snapshot.changesSelection.origPath !== (selected.entry.origPath ?? null) ||
            snapshot.changesSelection.section !== selected.section
          ) {
            return "The file selection changed before staging could run.";
          }
          return null;
        },
        execute: (snapshot) => {
          if (!selected || selected.section === "staged" || busyKey !== null) return;
          handleStageEntry(selected.entry, snapshot?.diffPatchId);
        },
      },
      "changes.unstageSelected": {
        getAvailability: () => {
          if (isBare) return { enabled: false, reason: "Bare repository." };
          if (busyKey !== null || committing) {
            return { enabled: false, reason: "Another file operation is in progress." };
          }
          if (!selected) {
            return { enabled: false, reason: "Select a staged file first." };
          }
          if (selected.section !== "staged") {
            return { enabled: false, reason: "Selected file is not in Staged." };
          }
          return { enabled: true, reason: null };
        },
        validateSnapshot: (snapshot) => {
          if (!selected || !snapshot.changesSelection) {
            return "The selected file changed before unstaging could run.";
          }
          if (
            snapshot.changesSelection.path !== selected.entry.path ||
            snapshot.changesSelection.origPath !== (selected.entry.origPath ?? null) ||
            snapshot.changesSelection.section !== selected.section
          ) {
            return "The file selection changed before unstaging could run.";
          }
          return null;
        },
        execute: (snapshot) => {
          if (!selected || selected.section !== "staged" || busyKey !== null) return;
          handleUnstageEntry(selected.entry, snapshot?.diffPatchId);
        },
      },
      "changes.stageAll": {
        getAvailability: () => {
          if (isBare) return { enabled: false, reason: "Bare repository." };
          if (busyKey !== null || committing) {
            return { enabled: false, reason: "Another file operation is in progress." };
          }
          if (unstagedCombined.length === 0) {
            return { enabled: false, reason: "No unstaged or untracked files to stage." };
          }
          return { enabled: true, reason: null };
        },
        execute: () => {
          if (busyKey !== null || unstagedCombined.length === 0) return;
          void runAction("stage-all", () => ipc.stageAll(repoId));
        },
      },
      "changes.unstageAll": {
        getAvailability: () => {
          if (isBare) return { enabled: false, reason: "Bare repository." };
          if (busyKey !== null || committing) {
            return { enabled: false, reason: "Another file operation is in progress." };
          }
          if (staged.length === 0) {
            return { enabled: false, reason: "No staged files to unstage." };
          }
          return { enabled: true, reason: null };
        },
        execute: () => {
          if (busyKey !== null || staged.length === 0) return;
          void runAction("unstage-all", () => ipc.unstageAll(repoId));
        },
      },
      "changes.commit": {
        getAvailability: () =>
          canCommit
            ? { enabled: true, reason: null }
            : {
                enabled: false,
                reason: commitDisabledReason ?? "Cannot commit right now.",
              },
        execute: () => {
          void handleCommit();
        },
      },
      "history.openFileHistory": {
        getAvailability: () => {
          if (!selected) {
            return { enabled: false, reason: "Select a file in Local Changes first." };
          }
          if (!selectedHistoryAccess?.enabled) {
            return {
              enabled: false,
              reason:
                selectedHistoryAccess?.reason ??
                "File history is unavailable for this file.",
            };
          }
          return { enabled: true, reason: null };
        },
        validateSnapshot: (snapshot) => {
          if (
            snapshot.changesSelection &&
            selected &&
            snapshot.changesSelection.path !== selected.entry.path
          ) {
            return "The selected file changed before opening File History.";
          }
          return null;
        },
        execute: () => {
          if (!selected || !selectedHistoryAccess?.enabled) return;
          startChangesFileHistory(repoId, selected.entry, selected.section, "history");
        },
      },
      "history.openBlame": {
        getAvailability: () => {
          if (!selected) {
            return { enabled: false, reason: "Select a file in Local Changes first." };
          }
          if (!selectedBlameAccess?.enabled) {
            return {
              enabled: false,
              reason:
                selectedBlameAccess?.reason ??
                "Blame is unavailable for this file.",
            };
          }
          return { enabled: true, reason: null };
        },
        validateSnapshot: (snapshot) => {
          if (
            snapshot.changesSelection &&
            selected &&
            snapshot.changesSelection.path !== selected.entry.path
          ) {
            return "The selected file changed before opening Blame.";
          }
          return null;
        },
        execute: () => {
          if (!selected || !selectedBlameAccess?.enabled) return;
          startChangesFileHistory(repoId, selected.entry, selected.section, "blame");
        },
      },
    },
    !openConflictPath,
  );

  const diffTarget: DiffTarget | null = useMemo(() => {
    if (!selected) return null;
    if (selected.section === "staged") {
      return { kind: "worktreeStaged", path: selected.entry.path };
    }
    if (selected.section === "untracked") {
      return { kind: "untracked", path: selected.entry.path };
    }
    return { kind: "worktreeUnstaged", path: selected.entry.path };
  }, [selected]);

  if (openConflictPath) {
    return (
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center gap-2 bg-bg text-xs text-text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent-icon" />
            Loading conflict merge editor…
          </div>
        }
      >
        <ConflictEditor
          key={`${repoId}:${openConflictPath}`}
          repoId={repoId}
          path={openConflictPath}
          onClose={() => setOpenConflictPath(null)}
          onResolved={({ path }) => {
            setOpenConflictPath(null);
            setConflictNotice(`Resolved ${path}.`);
          }}
        />
      </Suspense>
    );
  }

  const firstLineLen = commitMessage.split("\n")[0]?.length ?? 0;

  if (isBare) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-text-muted">
        <FolderGit2 className="h-8 w-8 text-text-disabled" />
        <p>Bare repository — no working tree status available.</p>
      </div>
    );
  }

  if (isLoading && !status) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-text-muted">
        <Loader2 className="h-4 w-4 animate-spin text-accent-icon" />
        Reading working tree status...
      </div>
    );
  }

  const totalChanges = staged.length + unstagedCombined.length + conflicted.length;

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      {/* Top status bar */}
      <div className="flex shrink-0 items-center justify-between border-b border-border bg-panel px-4 py-2 text-xs">
        <div className="flex items-center gap-3">
          <span className="font-semibold text-text-strong">Local Changes</span>
          <span className="text-text-faint">
            {totalChanges === 0
              ? "Working tree clean"
              : `${staged.length} staged · ${unstagedCombined.length} unstaged`}
          </span>
        </div>

        {status?.upstream && (
          <div className="flex items-center gap-2 text-text-muted">
            <span className="font-mono text-caption text-info-text">{status.upstream}</span>
            {status.aheadBehind && (
              <span className="inline-flex items-center gap-2 rounded border border-border bg-surface px-2 py-0.5 font-mono text-caption">
                <span className="inline-flex items-center gap-0.5 text-success-text">
                  <ArrowUp className="h-3 w-3" />
                  {status.aheadBehind.ahead}
                </span>
                <span className="inline-flex items-center gap-0.5 text-warning-text">
                  <ArrowDown className="h-3 w-3" />
                  {status.aheadBehind.behind}
                </span>
              </span>
            )}
          </div>
        )}
      </div>

      {conflictNotice && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-success-border bg-success-soft px-4 py-1.5 text-caption text-success-text">
          <span className="min-w-0 flex-1">{conflictNotice}</span>
          <button
            type="button"
            onClick={() => setConflictNotice(null)}
            className="shrink-0 rounded px-1.5 py-0.5 text-success-text hover:bg-hover"
          >
            Dismiss
          </button>
        </div>
      )}
      {(selectionNotice || amendNotice) && (
        <div className="flex shrink-0 flex-col gap-1 border-b border-warning-border bg-warning-soft px-4 py-1.5 text-caption text-warning-text">
          {selectionNotice && (
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1">{selectionNotice}</span>
              <button
                type="button"
                onClick={() => setSelectionNotice(null)}
                className="shrink-0 rounded px-1.5 py-0.5 text-warning-text hover:bg-hover"
              >
                Dismiss
              </button>
            </div>
          )}
          {amendNotice && (
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1">{amendNotice}</span>
              <button
                type="button"
                onClick={() => setAmendNotice(null)}
                className="shrink-0 rounded px-1.5 py-0.5 text-warning-text hover:bg-hover"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main split: file lists + commit box on left, DiffViewer on right */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left column */}
        <div className="flex w-84 shrink-0 flex-col border-r border-border bg-panel">
          <div
            ref={changesListRef}
            tabIndex={0}
            role="listbox"
            aria-label="Local changes files"
            data-tine-context="changes-file-list"
            onKeyDown={handleChangesListKeyDown}
            onScroll={(event) => {
              latestChangesScrollRef.current = event.currentTarget.scrollTop;
              if (scrollFrameRef.current !== null) return;
              scrollFrameRef.current = window.requestAnimationFrame(() => {
                scrollFrameRef.current = null;
                updateWorkspace(repoId, {
                  changesScrollTop: latestChangesScrollRef.current,
                });
              });
            }}
            className="min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus-ring"
          >
            {/* Conflicted files */}
            {conflicted.length > 0 && (
              <section className="border-b border-danger-border bg-danger-soft">
                <div className="flex items-center justify-between px-3 py-1.5">
                  <span className="inline-flex items-center gap-1.5 text-caption font-semibold tracking-wide text-danger-text uppercase">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Conflicts ({conflicted.length})
                  </span>
                </div>
                <ul className="divide-y divide-danger-border/40">
                  {conflicted.map((item) => (
                    <li
                      key={item.path}
                      onContextMenu={(event) =>
                        handleOpenFileMenu(
                          {
                            section: "staged",
                            entry: {
                              path: item.path,
                              origPath: null,
                              indexStatus: "modified",
                              worktreeStatus: "modified",
                              isSubmodule: false,
                            },
                          },
                          event,
                        )
                      }
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setFileMenu(null);
                          setConflictNotice(null);
                          setOpenConflictPath(item.path);
                        }}
                        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition hover:bg-hover focus-visible:outline-danger-icon"
                        title="Open the three-way conflict merge editor"
                      >
                        <span className="min-w-0 flex-1 truncate font-mono text-danger-text" title={item.path}>
                          {item.path}
                        </span>
                        <span className="shrink-0 rounded border border-git-conflicted-border bg-git-conflicted-bg px-1.5 py-0.5 text-micro text-git-conflicted-text">
                          {conflictLabel(item.kind)}
                        </span>
                        <span className="shrink-0 rounded border border-border-strong bg-control-bg px-1.5 py-0.5 text-micro font-medium text-text-strong">
                          Resolve
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* Staged files */}
            <section className="border-b border-border">
              <div className="flex items-center justify-between bg-surface-subtle px-3 py-1.5">
                <span className="text-caption font-semibold tracking-wide text-success-text uppercase">
                  Staged ({staged.length})
                </span>
                {staged.length > 0 && (
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void runAction("unstage-all", () => ipc.unstageAll(repoId))}
                    className="rounded px-1.5 py-0.5 text-caption text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-50"
                  >
                    Unstage All
                  </button>
                )}
              </div>
              {staged.length === 0 ? (
                <div className="px-3 py-3 text-caption text-text-faint italic">
                  No staged changes
                </div>
              ) : (
                <ul className="divide-y divide-border-subtle">
                  {staged.map((entry) => {
                    const item: SelectedChange = { section: "staged", entry };
                    const isSel = selectionKey(selected) === selectionKey(item);
                    const badge = statusBadgeMeta(entry.indexStatus);
                    const itemKey = selectionKey(item)!;
                    return (
                      <li
                        key={`staged-${entry.path}-${entry.origPath ?? ""}`}
                        role="option"
                        aria-selected={isSel}
                        data-file-path={entry.path}
                        data-tine-changes-item={itemKey}
                        onClick={() => {
                          selectItem(item);
                          changesListRef.current?.focus();
                        }}
                        onContextMenu={(event) =>
                          handleOpenFileMenu(item, event)
                        }
                        className={`group flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-xs transition ${
                          isSel
                            ? "bg-selected text-text-strong"
                            : "text-text hover:bg-hover"
                        }`}
                      >
                        <span
                          className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-micro font-bold ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                        <span
                          className="min-w-0 flex-1 truncate font-mono text-xs"
                          title={entry.origPath ? `${entry.origPath} → ${entry.path}` : entry.path}
                        >
                          {entry.origPath ? `${entry.origPath} → ${entry.path}` : entry.path}
                        </span>
                        {entry.isSubmodule && (
                          <span
                            className="shrink-0 rounded border border-info-border bg-info-soft px-1 text-[9px] font-medium text-info-text"
                            title="Submodule gitlink pointer"
                          >
                            SUB
                          </span>
                        )}
                        {entry.isLfs && (
                          <span
                            className={`shrink-0 rounded border px-1 text-[9px] font-medium ${
                              entry.lfsStatus
                                ? lfsStatusMeta(entry.lfsStatus).className
                                : "border-info-border bg-info-soft text-info-text"
                            }`}
                            title={`Git LFS · object ${formatLfsBytes(entry.lfsObjectSize)} · worktree ${formatLfsBytes(entry.lfsWorktreeSize)}`}
                          >
                            LFS
                          </span>
                        )}
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleUnstageEntry(entry);
                          }}
                          className="shrink-0 rounded p-0.5 text-text-muted opacity-0 transition hover:bg-active hover:text-text-strong group-hover:opacity-100 disabled:opacity-40"
                          title={formatWithShortcut("Unstage file", unstageShortcut)}
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* Unstaged + Untracked files */}
            <section>
              <div className="flex items-center justify-between bg-surface-subtle px-3 py-1.5">
                <span className="text-caption font-semibold tracking-wide text-warning-text uppercase">
                  Unstaged ({unstagedCombined.length})
                </span>
                {unstagedCombined.length > 0 && (
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void runAction("stage-all", () => ipc.stageAll(repoId))}
                    className="rounded px-1.5 py-0.5 text-caption text-text-muted hover:bg-hover hover:text-text-strong disabled:opacity-50"
                  >
                    Stage All
                  </button>
                )}
              </div>
              {unstagedCombined.length === 0 ? (
                <div className="flex items-center gap-1.5 px-3 py-3 text-caption text-text-faint italic">
                  {staged.length === 0 && conflicted.length === 0 ? (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5 text-success-icon" />
                      <span>Nothing to stage</span>
                    </>
                  ) : (
                    <span>All working tree changes staged</span>
                  )}
                </div>
              ) : (
                <ul className="divide-y divide-border-subtle">
                  {unstagedCombined.map((item) => {
                    const key = selectionKey(item)!;
                    const isSel = selectionKey(selected) === key;
                    const isConfirming = confirmDiscardKey === key;
                    const badge = statusBadgeMeta(item.entry.worktreeStatus);
                    return (
                      <li
                        key={key}
                        role="option"
                        aria-selected={isSel}
                        data-file-path={item.entry.path}
                        data-tine-changes-item={key}
                        onClick={() => {
                          selectItem(item);
                          changesListRef.current?.focus();
                          if (confirmDiscardKey && confirmDiscardKey !== key) {
                            setConfirmDiscardKey(null);
                          }
                        }}
                        onContextMenu={(event) =>
                          handleOpenFileMenu(item, event)
                        }
                        className={`group flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-xs transition ${
                          isSel
                            ? "bg-warning-soft text-text-strong"
                            : "text-text hover:bg-hover"
                        }`}
                      >
                        <span
                          className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-micro font-bold ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                        <span
                          className="min-w-0 flex-1 truncate font-mono text-xs"
                          title={item.entry.path}
                        >
                          {item.entry.path}
                        </span>
                        {item.entry.isSubmodule && (
                          <span
                            className="shrink-0 rounded border border-info-border bg-info-soft px-1 text-[9px] font-medium text-info-text"
                            title="Submodule gitlink pointer (cannot discard directly)"
                          >
                            SUB
                          </span>
                        )}
                        {item.entry.isLfs && (
                          <span
                            className={`shrink-0 rounded border px-1 text-[9px] font-medium ${
                              item.entry.lfsStatus
                                ? lfsStatusMeta(item.entry.lfsStatus).className
                                : "border-info-border bg-info-soft text-info-text"
                            }`}
                            title={`Git LFS · object ${formatLfsBytes(item.entry.lfsObjectSize)} · worktree ${formatLfsBytes(item.entry.lfsWorktreeSize)}`}
                          >
                            LFS
                          </span>
                        )}

                        <div className="flex shrink-0 items-center gap-0.5">
                          {!item.entry.isSubmodule && (
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDiscardItem(item);
                              }}
                              className={`rounded px-1 py-0.5 text-micro transition ${
                                isConfirming
                                  ? "bg-danger-solid font-semibold text-danger-fg"
                                  : "text-text-muted opacity-0 hover:bg-danger-soft hover:text-danger-text group-hover:opacity-100"
                              }`}
                              title={
                                isConfirming
                                  ? "Click again to permanently discard changes"
                                  : item.section === "untracked"
                                    ? "Delete untracked file"
                                    : "Discard working tree changes"
                              }
                            >
                              {isConfirming ? (
                                "Discard?"
                              ) : (
                                <RotateCcw className="h-3.5 w-3.5" />
                              )}
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleStageEntry(item.entry);
                            }}
                            className="rounded p-0.5 text-text-muted opacity-0 transition hover:bg-success-soft hover:text-success-text group-hover:opacity-100 disabled:opacity-40"
                            title={formatWithShortcut("Stage file", stageShortcut)}
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>

          {/* Commit panel */}
          <div className="shrink-0 border-t border-border bg-chrome p-3">
            {commitNotice && (
              <div className="mb-2 flex items-center gap-1.5 rounded border border-success-border bg-success-soft px-2.5 py-1 text-caption text-success-text">
                <Check className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{commitNotice}</span>
              </div>
            )}

            <div className="mb-1 flex items-center justify-between text-caption text-text-muted">
              <span>Commit Message</span>
              <span
                className={
                  firstLineLen > 72
                    ? "text-warning-text"
                    : firstLineLen > 50
                      ? "text-text-secondary"
                      : "text-text-faint"
                }
              >
                {firstLineLen}/72
              </span>
            </div>

            <textarea
              ref={commitTextareaRef}
              data-tine-context="commit-message"
              value={commitMessage}
              onChange={(e) => {
                updateWorkspace(repoId, { commitMessage: e.target.value });
                if (commitNotice) setCommitNotice(null);
              }}
              rows={4}
              placeholder="Summary (first line)&#10;&#10;Optional detailed description..."
              className="w-full resize-none rounded-md border border-input-border bg-input-bg p-2 font-mono text-xs text-text placeholder:text-text-faint outline-none focus:border-focus-ring"
            />

            <div className="mt-2 flex items-center justify-between gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-text-secondary select-none">
                <input
                  type="checkbox"
                  disabled={!status?.branchOid || committing}
                  checked={amend}
                  onChange={(e) => void handleToggleAmend(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-input-border bg-input-bg accent-accent"
                />
                <span>Amend</span>
              </label>

              <button
                type="button"
                disabled={!canCommit}
                onClick={() => void handleCommit()}
                className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-disabled"
                title={formatWithShortcut("Commit staged changes", commitShortcut)}
              >
                {committing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <GitCommitHorizontal className="h-3.5 w-3.5" />
                )}
                <span>{amend ? "Amend" : "Commit"}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Right column: Submodule summary or live DiffViewer */}
        <div ref={diffContainerRef} className="min-w-0 flex-1 overflow-hidden">
          {selected && selected.entry.isSubmodule && selected.section !== "untracked" ? (
            <SubmoduleChangeView
              repoId={repoId}
              entry={selected.entry}
              section={selected.section}
              busy={busyKey !== null}
              onStage={() => handleStageEntry(selected.entry)}
              onUnstage={() => handleUnstageEntry(selected.entry)}
              onOpenRepoPath={onOpenRepoPath}
            />
          ) : (
            <DiffViewer
            repoId={repoId}
            target={diffTarget}
            emptyMessage={
              totalChanges === 0
                ? "Working tree clean — no changes to preview."
                : "Select a file from Staged or Unstaged to inspect its diff."
            }
            onOpenFileHistory={
              selected
                ? () =>
                    startChangesFileHistory(
                      repoId,
                      selected.entry,
                      selected.section,
                      "history",
                    )
                : undefined
            }
            onOpenBlame={
              selected
                ? () =>
                    startChangesFileHistory(
                      repoId,
                      selected.entry,
                      selected.section,
                      "blame",
                    )
                : undefined
            }
            historyDisabledReason={
              selected
                ? selectedHistoryAccess?.enabled
                  ? null
                  : (selectedHistoryAccess?.reason ??
                    "File history is unavailable for this file.")
                : "Select a file first."
            }
            blameDisabledReason={
              selected
                ? selectedBlameAccess?.enabled
                  ? null
                  : (selectedBlameAccess?.reason ??
                    "Blame is unavailable for this file.")
                : "Select a file first."
            }
          />
          )}
        </div>
      </div>
      {fileMenu && (
        <FileContextMenu
          title={fileMenu.item.entry.path}
          subtitle={
            fileMenu.item.entry.origPath
              ? `${fileMenu.item.entry.origPath} → ${fileMenu.item.entry.path}`
              : `${fileMenu.item.section} · ${statusBadgeMeta(fileMenu.item.entry.worktreeStatus).label}`
          }
          items={fileMenuItems}
          x={fileMenu.x}
          y={fileMenu.y}
          onClose={() => setFileMenu(null)}
        />
      )}
      {lfsDetailPath &&
        (() => {
          const currentRepo = useUiStore
            .getState()
            .openRepos.find((r) => r.repoId === repoId);
          if (!currentRepo) return null;
          return (
            <Suspense fallback={null}>
              <LfsManagerDialog
                repo={currentRepo}
                initialTab="files"
                initialSelectedPath={lfsDetailPath}
                onClose={() => setLfsDetailPath(null)}
              />
            </Suspense>
          );
        })()}
      {lfsTrackPath && (
        <Suspense fallback={null}>
          <TrackPatternDialog
            repoId={repoId}
            initialPattern={lfsTrackPath}
            initialLiteral
            onClose={() => setLfsTrackPath(null)}
            onTracked={() => {
              void refreshRelatedWorktrees(queryClient, repoId, true);
              setConflictNotice(
                `Added Git LFS tracking rule for ${lfsTrackPath}.`,
              );
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
