import { guardConflictLeave } from "@/features/conflict/conflictGuard";
import { ipc } from "@/lib/ipc";
import type {
  AppError,
  CommitFileChange,
  StatusEntry,
} from "@/lib/types";
import { useUiStore } from "@/stores/uiStore";
import {
  resolveChangesBlameAccess,
  resolveChangesHistoryAccess,
  resolveCommitBlameAccess,
  resolveCommitHistoryAccess,
  type ChangesSection,
  type HistorySourceContext,
  type HistoryWorkspace,
  type OpenHistoryInput,
} from "./historyModel";
import { useHistoryStore } from "./historyStore";

function unavailable(reason: string): void {
  const error: AppError = {
    code: "invalidInput",
    message: reason,
    command: null,
    exitCode: null,
    stderr: null,
    retryable: false,
  };
  useUiStore.getState().setLastError(error);
}

export function findRepoHeadOid(repoId: string): string | null {
  const repo = useUiStore
    .getState()
    .openRepos.find((candidate) => candidate.repoId === repoId);
  return repo?.info.headOid ?? null;
}

export function currentSourceContext(
  repoId: string,
  view: "graph" | "changes",
  selectedFile: string | null,
  selectedCommitOid?: string | null,
): HistorySourceContext {
  const ui = useUiStore.getState();
  return {
    repoId,
    view,
    selectedCommitOid:
      selectedCommitOid !== undefined
        ? selectedCommitOid
        : view === "graph"
          ? ui.selectedCommitOid
          : null,
    selectedFile,
    diffViewMode: ui.diffViewMode,
  };
}

function openWorkspace(input: OpenHistoryInput): void {
  const store = useHistoryStore.getState();
  closeWorkspaceSession(store.suspended);
  store.open(input);
}

export function startChangesFileHistory(
  repoId: string,
  entry: Pick<StatusEntry, "path" | "origPath" | "indexStatus" | "worktreeStatus">,
  section: ChangesSection,
  mode: "history" | "blame" = "history",
): boolean {
  const headOid = findRepoHeadOid(repoId);
  const access = resolveChangesHistoryAccess(entry, section, headOid !== null);
  if (!access.enabled || !access.queryPath) {
    unavailable(access.reason ?? "File history is unavailable for this file.");
    return false;
  }
  if (!headOid) {
    unavailable("The repository has no commits yet.");
    return false;
  }
  if (mode === "blame") {
    const blameAccess = resolveChangesBlameAccess(entry, section, true);
    if (!blameAccess.enabled) {
      unavailable(blameAccess.reason ?? "Blame is unavailable for this file.");
      return false;
    }
  }
  const source = currentSourceContext(repoId, "changes", entry.path);
  openWorkspace({
    repoId,
    source,
    displayPath: entry.path,
    historyPath: access.queryPath,
    start: { kind: "head", oid: headOid },
    fromHead: true,
    worktreeDirty: true,
    renameNotice: access.renameNotice,
    initialTab: mode === "blame" ? "blame" : "changes",
    initialBlameTarget:
      mode === "blame" ? { mode: "worktree", path: entry.path } : null,
  });
  return true;
}

export function startCommitFileHistory(
  repoId: string,
  commitOid: string,
  file: Pick<CommitFileChange, "path" | "origPath" | "status">,
  mode: "history" | "historyHead" | "blame",
): boolean {
  const headOid = findRepoHeadOid(repoId);
  const startHead = mode === "historyHead";
  if (startHead && !headOid) {
    unavailable("The repository has no commits yet.");
    return false;
  }
  if (mode === "blame") {
    const blameAccess = resolveCommitBlameAccess(file);
    if (!blameAccess.enabled) {
      unavailable(blameAccess.reason ?? "Blame is unavailable for this file.");
      return false;
    }
  }
  const access = resolveCommitHistoryAccess(file, commitOid);
  const source = currentSourceContext(repoId, "graph", file.path, commitOid);
  const startOid = startHead ? headOid! : commitOid;
  const input = {
    repoId,
    source,
    displayPath: file.path,
    historyPath: file.path,
    start: { kind: startHead ? ("head" as const) : ("commit" as const), oid: startOid },
    fromHead: startHead,
    worktreeDirty: false,
    renameNotice: startHead ? null : access.renameNotice,
    initialTab: mode === "blame" ? ("blame" as const) : ("changes" as const),
    initialBlameTarget:
      mode === "blame"
        ? { mode: "commit" as const, oid: commitOid, path: file.path }
        : null,
  };
  openWorkspace(input);
  return true;
}

export function startHistoryAtCommit(
  repoId: string,
  oid: string,
  path: string,
  source?: HistorySourceContext,
): boolean {
  if (source) {
    const store = useHistoryStore.getState();
    const current = store.workspace;
    if (current && current.repoId === repoId) {
      store.close();
    }
  }
  openWorkspace({
    repoId,
    source: source ?? currentSourceContext(repoId, "graph", path),
    displayPath: path,
    historyPath: path,
    start: { kind: "commit", oid },
    fromHead: false,
    worktreeDirty: false,
    renameNotice: null,
    initialTab: "changes",
    initialBlameTarget: null,
  });
  return true;
}

export function restoreHistorySourceView(workspace: HistoryWorkspace): void {
  const ui = useUiStore.getState();
  if (ui.activeRepoId !== workspace.repoId) return;
  ui.setActiveView(workspace.source.view);
  if (workspace.source.view === "graph") {
    const { selectedCommitOid, selectedFile } = workspace.source;
    if (ui.selectedCommitOid !== selectedCommitOid) ui.setGraphRevealOid(selectedCommitOid);
    ui.setSelectedCommitOid(selectedCommitOid);
    if (selectedCommitOid && selectedFile) {
      useUiStore.setState({ pendingCommitFile: { oid: selectedCommitOid, path: selectedFile } });
    }
  }
  ui.setDiffViewMode(workspace.source.diffViewMode);
}

export function closeHistoryWorkspace(): void {
  const workspace = useHistoryStore.getState().workspace;
  if (!workspace) return;
  useHistoryStore.getState().close();
  restoreHistorySourceView(workspace);
  if (workspace.source.view === "changes" && workspace.source.selectedFile) {
    useUiStore.getState().setPendingChangesPath(workspace.source.selectedFile);
  }
}

export function switchHistoryToHead(repoId: string): boolean {
  const workspace = useHistoryStore.getState().workspace;
  if (!workspace || workspace.repoId !== repoId) return false;
  const headOid = findRepoHeadOid(repoId);
  if (!headOid) {
    unavailable("The repository has no commits yet.");
    return false;
  }
  openWorkspace({
    repoId,
    source: workspace.source,
    displayPath: workspace.historyPath,
    historyPath: workspace.historyPath,
    start: { kind: "head", oid: headOid },
    fromHead: true,
    worktreeDirty: workspace.worktreeDirty,
    renameNotice: null,
    initialTab: workspace.activeTab,
    initialBlameTarget: null,
  });
  return true;
}

export function suspendHistoryForCommit(repoId: string, oid: string): void {
  const store = useHistoryStore.getState();
  const workspace = store.workspace;
  if (!workspace || workspace.repoId !== repoId) return;
  store.suspendForCommit(repoId);
  const ui = useUiStore.getState();
  ui.setActiveView("graph");
  ui.setSelectedCommitOid(oid);
  ui.setGraphRevealOid(oid);
}

export function returnToSuspendedHistory(repoId: string): boolean {
  const store = useHistoryStore.getState();
  if (!store.suspended || store.suspended.repoId !== repoId) return false;
  const ui = useUiStore.getState();
  if (ui.activeRepoId !== repoId) return false;
  return store.resume(repoId);
}

export function closeWorkspaceSession(workspace: HistoryWorkspace | null): void {
  if (!workspace?.sessionId || !ipc.isDesktop()) return;
  void ipc
    .closeFileHistory(workspace.repoId, workspace.sessionId)
    .catch(() => {});
}

export function closeAllHistoryForRepo(repoId: string): void {
  const store = useHistoryStore.getState();
  if (store.workspace?.repoId === repoId) closeWorkspaceSession(store.workspace);
  if (store.suspended?.repoId === repoId) closeWorkspaceSession(store.suspended);
  store.resetForRepo(repoId);
}

export function closeHistoryForRepoSwitch(nextRepoId: string | null): void {
  const store = useHistoryStore.getState();
  const candidates = [store.workspace, store.suspended].filter(
    (workspace): workspace is HistoryWorkspace =>
      Boolean(workspace) && workspace!.repoId !== nextRepoId,
  );
  for (const workspace of candidates) closeWorkspaceSession(workspace);
  store.clearExceptRepo(nextRepoId);
}

export function guardAndOpenHistory(
  repoId: string | null,
  purpose: string,
  open: () => void,
): void {
  guardConflictLeave(repoId, purpose, open);
}
