import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import type {
  AppError,
  AppSettingsState,
  AppearanceSettings,
  DiagnosticsInfo,
  DiffSettings,
  ExportDiagnosticBundleResult,
  GeneralSettings,
  GitPathValidation,
  GitSettings,
  GlobalGitIdentity,
  LanguageSettings,
  ShortcutSettings,
  UpdateChannel,
  UpdateCheckResult,
  UpdateSelection,
  UpdateInstallResult,
  UpdateProgressEvent,
  UpdaterConfigStatus,
  UpdateSettings,
  BlameRequest,
  BlameResult,
  CommandLogEntry,
  CommitDetail,
  CommitResult,
  CommitOperationPreview,
  CommitOperationPreviewRequest,
  CommitOperationRequest,
  CommitOperationResult,
  ConflictFile,
  ConflictSide,
  DiffTarget,
  FileDiff,
  FileHistoryPage,
  FileHistoryRequest,
  HistoricalFileContent,
  HistoricalFileDiffRequest,
  HistoricalFileDiffResult,
  HistoricalFileRequest,
  GitEnvironment,
  GraphPage,
  GraphQuery,
  OpenedRepo,
  MergeDocument,
  PatchRequest,
  RebasePlanItem,
  ResolveConflictResult,
  SaveConflictRequest,
  SaveConflictResult,
  RebaseStartResult,
  RebaseStateResponse,
  RepoOperationState,
  RefAction,
  RemoteInfo,
  StatusSummary,
  SubmitRebaseMessage,
  SyncAction,
  PreviousBlameRequest,
  PreviousBlameTarget,
  Progress,
  ProxyConfig,
  ProxyTestRequest,
  ProxyTestResult,
  RepoConfig,
  RepoConfigLoadResult,
  RepoProxyState,
  StashEntry,
  StashAction,
  SubmoduleActionResult,
  SubmoduleAddOutcome,
  SubmoduleAddRequest,
  SubmoduleBatchResult,
  SubmoduleDetail,
  SubmoduleEntry,
  SubmoduleProgress,
  SubmoduleSnapshot,
  SubmoduleSyncPreviewItem,
  SubmoduleUpdateMode,
  WorktreeActionResult,
  WorktreeCreatePreview,
  WorktreeCreateRequest,
  WorktreeDetail,
  WorktreeEntry,
  WorktreePrunePreview,
  WorktreePruneResult,
  WorktreeSnapshot,
  LfsCheckoutMode,
  LfsEnvironment,
  LfsFileDetail,
  LfsFilesSummary,
  LfsHookState,
  LfsInitPreview,
  LfsInitResult,
  LfsProgress,
  LfsPullPreview,
  LfsRenormalizePreview,
  LfsRenormalizeResult,
  LfsRulePreview,
  LfsRulesSnapshot,
  LfsTransferOutcome,
  ThemeMode,
  WindowChromeInfo,
  WindowThemeSyncResult,
} from "./types";

export function normalizeAppError(err: unknown): AppError {
  if (typeof err === "object" && err !== null && "code" in err && "message" in err) {
    return err as AppError;
  }
  return {
    code: "internalError",
    message: err instanceof Error ? err.message : String(err),
    command: null,
    exitCode: null,
    stderr: null,
    retryable: false,
  };
}

function ensureTauriRuntime(): void {
  if (!isTauri()) {
    const err: AppError = {
      code: "internalError",
      message: "Tine backend is only available inside the Tauri desktop window (`pnpm tauri dev`).",
      command: null,
      exitCode: null,
      stderr: null,
      retryable: false,
    };
    throw err;
  }
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  ensureTauriRuntime();
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw normalizeAppError(err);
  }
}

let cancelTaskCounter = 0;

function newCancelTaskId(): string {
  cancelTaskCounter += 1;
  return `tine-task-${Date.now()}-${cancelTaskCounter}`;
}

async function callCancellable<T>(
  signal: AbortSignal | undefined,
  run: (taskId: string) => Promise<T>,
): Promise<T> {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  const taskId = newCancelTaskId();
  const onAbort = () => {
    void call<boolean>("cancel_git_task", { taskId }).catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await run(taskId);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export const ipc = {
  isDesktop: (): boolean => isTauri(),

  pickDirectory: async (options?: {
    title?: string;
    defaultPath?: string;
  }): Promise<string | null> => {
    ensureTauriRuntime();
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: options?.title ?? "Open Git Repository",
      defaultPath: options?.defaultPath,
    });
    return typeof selected === "string" ? selected : null;
  },

  pickFile: async (options?: {
    title?: string;
    defaultPath?: string;
    filters?: Array<{ name: string; extensions: string[] }>;
  }): Promise<string | null> => {
    ensureTauriRuntime();
    const selected = await openDialog({
      directory: false,
      multiple: false,
      title: options?.title,
      defaultPath: options?.defaultPath,
      filters: options?.filters,
    });
    return typeof selected === "string" ? selected : null;
  },

  saveFile: async (options?: {
    title?: string;
    defaultPath?: string;
    filters?: Array<{ name: string; extensions: string[] }>;
  }): Promise<string | null> => {
    ensureTauriRuntime();
    const selected = await saveDialog({
      title: options?.title,
      defaultPath: options?.defaultPath,
      filters: options?.filters,
    });
    return typeof selected === "string" ? selected : null;
  },

  detectGitEnv: (customPath?: string | null): Promise<GitEnvironment> =>
    call<GitEnvironment>("detect_git_env", { customPath: customPath ?? null }),

  validateGitPath: (path: string): Promise<GitPathValidation> =>
    call<GitPathValidation>("validate_git_path", { path }),

  getGlobalGitIdentity: (): Promise<GlobalGitIdentity> =>
    call<GlobalGitIdentity>("get_global_git_identity"),

  setGlobalGitIdentity: (
    expected: GlobalGitIdentity,
    name: string,
    email: string,
  ): Promise<GlobalGitIdentity> =>
    call<GlobalGitIdentity>("set_global_git_identity", { expected, name, email }),

  openRepo: (path: string): Promise<OpenedRepo> =>
    call<OpenedRepo>("open_repo", { path }),

  checkExit: () => call<void>("check_exit"),

  closeRepos: (repoIds: string[]) => call<void>("close_repos", { repoIds }),

  closeRepo: (repoId: string): Promise<void> =>
    call<void>("close_repo", { repoId }),

  loadRepoConfig: (
    legacyRecentPaths: string[] = [],
  ): Promise<RepoConfigLoadResult> =>
    call<RepoConfigLoadResult>("load_repo_config", {
      legacyRecentPaths,
    }),

  getRepoConfig: (): Promise<RepoConfig> =>
    call<RepoConfig>("get_repo_config"),

  saveRepoConfig: (config: RepoConfig): Promise<RepoConfig> =>
    call<RepoConfig>("save_repo_config", { config }),

  getRepoProxyConfig: (repoId: string): Promise<RepoProxyState> =>
    call<RepoProxyState>("get_repo_proxy_config", { repoId }),

  setRepoProxyConfig: (
    repoId: string,
    proxy: ProxyConfig,
  ): Promise<RepoProxyState> =>
    call<RepoProxyState>("set_repo_proxy_config", { repoId, proxy }),

  testRepoProxy: (
    repoId: string,
    request: ProxyTestRequest,
    signal?: AbortSignal,
  ): Promise<ProxyTestResult> =>
    callCancellable(signal, (taskId) =>
      call<ProxyTestResult>("test_repo_proxy", { repoId, request, taskId }),
    ),

  revealRepoPath: (options: {
    repoId?: string | null;
    path?: string | null;
  }): Promise<void> =>
    call<void>("reveal_repo_path", {
      repoId: options.repoId ?? null,
      path: options.path ?? null,
    }),

  getRepoOverview: (repoId: string): Promise<OpenedRepo> =>
    call<OpenedRepo>("get_repo_overview", { repoId }),

  listRemotes: (repoId: string): Promise<RemoteInfo[]> =>
    call<RemoteInfo[]>("list_remotes", { repoId }),

  applyRefAction: (repoId: string, action: RefAction): Promise<void> =>
    call<void>("apply_ref_action", { repoId, action }),

  getStatus: (repoId: string): Promise<StatusSummary> =>
    call<StatusSummary>("get_status", { repoId }),

  startGraphSession: (
    repoId: string,
    query: GraphQuery,
    pageSize = 200,
  ): Promise<GraphPage> =>
    call<GraphPage>("start_graph_session", { repoId, query, pageSize }),

  getGraphNextPage: (sessionId: string, pageSize = 200): Promise<GraphPage> =>
    call<GraphPage>("get_graph_next_page", { sessionId, pageSize }),

  getFileDiff: (
    repoId: string,
    target: DiffTarget,
    forceLarge = false,
    options?: {
      contextLines?: number | null;
      ignoreWhitespace?: boolean | null;
    },
  ): Promise<FileDiff> =>
    call<FileDiff>("get_file_diff", {
      repoId,
      target,
      forceLarge,
      contextLines: options?.contextLines ?? null,
      ignoreWhitespace: options?.ignoreWhitespace ?? null,
    }),

  getCommitDetail: (repoId: string, oid: string): Promise<CommitDetail> =>
    call<CommitDetail>("get_commit_detail", { repoId, oid }),

  getLastCommitMessage: (repoId: string): Promise<string | null> =>
    call<string | null>("get_last_commit_message", { repoId }),

  applySelection: (repoId: string, request: PatchRequest) =>
    call<void>("apply_selection", { repoId, request }),

  getConflictFile: (repoId: string, path: string): Promise<ConflictFile> =>
    call<ConflictFile>("get_conflict_file", { repoId, path }),

  getConflictMergeDocument: (
    repoId: string,
    path: string,
    useWorktree = true,
  ): Promise<MergeDocument> =>
    call<MergeDocument>("get_conflict_merge_document", {
      repoId,
      path,
      useWorktree,
    }),

  saveConflictResult: (
    repoId: string,
    request: SaveConflictRequest,
  ): Promise<SaveConflictResult> =>
    call<SaveConflictResult>("save_conflict_result", { repoId, request }),

  resolveConflict: (
    repoId: string,
    path: string,
    snapshotId: string,
    confirmUnresolved = false,
  ): Promise<ResolveConflictResult> =>
    call<ResolveConflictResult>("resolve_conflict", {
      repoId,
      path,
      snapshotId,
      confirmUnresolved,
    }),

  resolveConflictWithSide: (
    repoId: string,
    path: string,
    snapshotId: string,
    side: ConflictSide,
  ): Promise<ResolveConflictResult> =>
    call<ResolveConflictResult>("resolve_conflict_with_side", {
      repoId,
      path,
      snapshotId,
      side,
    }),

  resolveConflictAsDeleted: (
    repoId: string,
    path: string,
    snapshotId: string,
  ): Promise<ResolveConflictResult> =>
    call<ResolveConflictResult>("resolve_conflict_as_deleted", {
      repoId,
      path,
      snapshotId,
    }),

  stageFiles: (
    repoId: string,
    paths: string[],
    expectedPatchId?: string | null,
    untracked = false,
    contextLines?: number | null,
  ): Promise<void> =>
    call<void>("stage_files", {
      repoId,
      paths,
      expectedPatchId,
      untracked,
      contextLines: contextLines ?? null,
    }),

  stageAll: (repoId: string): Promise<void> =>
    call<void>("stage_all", { repoId }),

  unstageFiles: (
    repoId: string,
    paths: string[],
    expectedPatchId?: string | null,
    contextLines?: number | null,
  ): Promise<void> =>
    call<void>("unstage_files", {
      repoId,
      paths,
      expectedPatchId,
      contextLines: contextLines ?? null,
    }),

  unstageAll: (repoId: string): Promise<void> =>
    call<void>("unstage_all", { repoId }),

  prepareDiscard: (repoId: string, path: string, untracked: boolean) =>
    call<string>("prepare_discard", { repoId, path, untracked }),

  discardFiles: (repoId: string, path: string, untracked: boolean, snapshot: string) =>
    call<void>("discard_files", { repoId, path, untracked, snapshot }),

  createCommit: (
    repoId: string,
    message: string,
    amend: boolean,
    expectedHeadOid: string | null,
    expectedBranch: string | null,
  ): Promise<CommitResult> =>
    call<CommitResult>("create_commit", { repoId, message, amend, expectedHeadOid, expectedBranch }),

  watchRepo: (repoId: string | null, seq?: number) =>
    call<void>("watch_repo", { repoId, seq: seq ?? null }),

  syncRemote: (repoId: string, taskId: string, action: SyncAction, onProgress: (event: Progress) => void) => {
    const progress = new Channel<Progress>();
    progress.onmessage = onProgress;
    return call<void>("sync_remote", { repoId, taskId, action, progress });
  },

  cancelSync: (repoId: string, taskId: string) => call<void>("cancel_sync", { repoId, taskId }),

  listStashes: (repoId: string) => call<StashEntry[]>("list_stashes", { repoId }),

  applyStashAction: (repoId: string, action: StashAction) =>
    call<void>("apply_stash_action", { repoId, action }),

  copyText: (text: string) => call<void>("plugin:clipboard-manager|write_text", { text }),

  getLogStderr: (id: number) => call<string | null>("get_log_stderr", { id }),

  getCommandLog: (): Promise<CommandLogEntry[]> =>
    call<CommandLogEntry[]>("get_command_log"),

  clearCommandLog: (): Promise<void> =>
    call<void>("clear_command_log"),

  getRebaseState: (repoId: string): Promise<RebaseStateResponse> =>
    call<RebaseStateResponse>("get_rebase_state", { repoId }),

  startInteractiveRebase: (repoId: string, baseCommit: string): Promise<RebaseStartResult> =>
    call<RebaseStartResult>("start_interactive_rebase", { repoId, baseCommit }),

  submitRebasePlan: (
    repoId: string,
    entries: RebasePlanItem[],
  ): Promise<RebaseStateResponse> =>
    call<RebaseStateResponse>("submit_rebase_plan", { repoId, submission: { entries } }),

  submitRebaseMessage: (
    repoId: string,
    submission: SubmitRebaseMessage,
  ): Promise<RebaseStateResponse> =>
    call<RebaseStateResponse>("submit_rebase_message", { repoId, submission }),

  cancelRebase: (repoId: string): Promise<RebaseStateResponse> =>
    call<RebaseStateResponse>("cancel_rebase", { repoId }),

  continueRebase: (repoId: string, expected: RepoOperationState): Promise<RebaseStateResponse> =>
    call<RebaseStateResponse>("continue_rebase", { repoId, expected }),

  skipRebase: (repoId: string, expected: RepoOperationState): Promise<RebaseStateResponse> =>
    call<RebaseStateResponse>("skip_rebase", { repoId, expected }),

  abortRebase: (repoId: string, expected: RepoOperationState): Promise<RebaseStateResponse> =>
    call<RebaseStateResponse>("abort_rebase", { repoId, expected }),

  continueRepoOperation: (repoId: string, expected: RepoOperationState): Promise<RebaseStateResponse> =>
    call<RebaseStateResponse>("continue_repo_operation", { repoId, expected }),

  skipRepoOperation: (repoId: string, expected: RepoOperationState): Promise<RebaseStateResponse> =>
    call<RebaseStateResponse>("skip_repo_operation", { repoId, expected }),

  abortRepoOperation: (repoId: string, expected: RepoOperationState): Promise<RebaseStateResponse> =>
    call<RebaseStateResponse>("abort_repo_operation", { repoId, expected }),

  previewCommitOperation: (
    repoId: string,
    request: CommitOperationPreviewRequest,
  ): Promise<CommitOperationPreview> =>
    call<CommitOperationPreview>("preview_commit_operation", { repoId, request }),

  executeCommitOperation: (
    repoId: string,
    request: CommitOperationRequest,
  ): Promise<CommitOperationResult> =>
    call<CommitOperationResult>("execute_commit_operation", { repoId, request }),

  startFileHistory: (
    repoId: string,
    request: FileHistoryRequest,
    pageSize = 50,
    signal?: AbortSignal,
  ): Promise<FileHistoryPage> =>
    callCancellable(signal, (taskId) =>
      call<FileHistoryPage>("start_file_history", {
        repoId,
        request,
        pageSize,
        taskId,
      }),
    ),

  getFileHistoryNextPage: (
    repoId: string,
    sessionId: string,
    cursor: string | null,
    pageSize = 50,
    signal?: AbortSignal,
  ): Promise<FileHistoryPage> =>
    callCancellable(signal, (taskId) =>
      call<FileHistoryPage>("get_file_history_next_page", {
        repoId,
        sessionId,
        cursor,
        pageSize,
        taskId,
      }),
    ),

  closeFileHistory: (repoId: string, sessionId: string): Promise<void> =>
    call<void>("close_file_history", { repoId, sessionId }),

  getFileBlame: (
    repoId: string,
    request: BlameRequest,
    signal?: AbortSignal,
  ): Promise<BlameResult> =>
    callCancellable(signal, (taskId) =>
      call<BlameResult>("get_file_blame", { repoId, request, taskId }),
    ),

  getBlamePreviousTarget: (
    repoId: string,
    request: PreviousBlameRequest,
  ): Promise<PreviousBlameTarget> =>
    call<PreviousBlameTarget>("get_blame_previous_target", { repoId, request }),

  getHistoricalFile: (
    repoId: string,
    request: HistoricalFileRequest,
    signal?: AbortSignal,
  ): Promise<HistoricalFileContent> =>
    callCancellable(signal, (taskId) =>
      call<HistoricalFileContent>("get_historical_file", {
        repoId,
        request,
        taskId,
      }),
    ),

  getHistoricalFileDiff: (
    repoId: string,
    request: HistoricalFileDiffRequest,
    signal?: AbortSignal,
  ): Promise<HistoricalFileDiffResult> =>
    callCancellable(signal, (taskId) =>
      call<HistoricalFileDiffResult>("get_historical_file_diff", {
        repoId,
        request,
        taskId,
      }),
    ),

  cancelGitTask: (taskId: string): Promise<boolean> =>
    call<boolean>("cancel_git_task", { taskId }),

  listSubmodules: (
    repoId: string,
    parentChain: string[] = [],
  ): Promise<SubmoduleEntry[]> =>
    call<SubmoduleEntry[]>("list_submodules", {
      repoId,
      parentChain: parentChain.length > 0 ? parentChain : null,
    }),

  getSubmoduleDetail: (
    repoId: string,
    path: string,
    parentChain: string[] = [],
  ): Promise<SubmoduleDetail> =>
    call<SubmoduleDetail>("get_submodule_detail", {
      repoId,
      parentChain: parentChain.length > 0 ? parentChain : null,
      path,
    }),

  previewSubmoduleSync: (
    repoId: string,
    path: string | null = null,
    recursive: boolean,
    parentChain: string[],
  ): Promise<SubmoduleSyncPreviewItem[]> =>
    call<SubmoduleSyncPreviewItem[]>("preview_submodule_sync", {
      repoId,
      path,
      recursive,
      parentChain,
    }),

  initSubmodule: (
    repoId: string,
    path: string,
    expectedSnapshot: SubmoduleSnapshot,
    parentChain: string[] = [],
  ): Promise<SubmoduleActionResult> =>
    call<SubmoduleActionResult>("init_submodule", {
      repoId,
      parentChain: parentChain.length > 0 ? parentChain : null,
      path,
      expectedSnapshot,
    }),

  updateSubmodule: (
    repoId: string,
    path: string,
    mode: SubmoduleUpdateMode,
    init: boolean,
    expectedSnapshot: SubmoduleSnapshot,
    taskId: string,
    onProgress: (event: SubmoduleProgress) => void,
    parentChain: string[] = [],
  ): Promise<SubmoduleActionResult> => {
    const progress = new Channel<SubmoduleProgress>();
    progress.onmessage = onProgress;
    return call<SubmoduleActionResult>("update_submodule", {
      repoId,
      parentChain: parentChain.length > 0 ? parentChain : null,
      path,
      mode,
      init,
      expectedSnapshot,
      taskId,
      progress,
    });
  },

  batchUpdateSubmodules: (
    repoId: string,
    mode: SubmoduleUpdateMode,
    init: boolean,
    recursive: boolean,
    taskId: string,
    onProgress: (event: SubmoduleProgress) => void,
  ): Promise<SubmoduleBatchResult> => {
    const progress = new Channel<SubmoduleProgress>();
    progress.onmessage = onProgress;
    return call<SubmoduleBatchResult>("batch_update_submodules", {
      repoId,
      mode,
      init,
      recursive,
      taskId,
      progress,
    });
  },

  syncSubmodules: (
    repoId: string,
    path: string | null = null,
    recursive: boolean,
    parentChain: string[],
    expectedSnapshots: string[],
  ): Promise<SubmoduleBatchResult> =>
    call<SubmoduleBatchResult>("sync_submodules", {
      repoId,
      path,
      recursive,
      parentChain,
      expectedSnapshots,
    }),

  addSubmodule: (
    repoId: string,
    request: SubmoduleAddRequest,
    taskId: string,
    onProgress: (event: SubmoduleProgress) => void,
  ): Promise<SubmoduleAddOutcome> => {
    const progress = new Channel<SubmoduleProgress>();
    progress.onmessage = onProgress;
    return call<SubmoduleAddOutcome>("add_submodule", {
      repoId,
      request,
      taskId,
      progress,
    });
  },

  deinitSubmodule: (
    repoId: string,
    path: string,
    expectedSnapshot: SubmoduleSnapshot,
    parentChain: string[] = [],
  ): Promise<SubmoduleActionResult> =>
    call<SubmoduleActionResult>("deinit_submodule", {
      repoId,
      parentChain: parentChain.length > 0 ? parentChain : null,
      path,
      expectedSnapshot,
    }),

  removeSubmodule: (
    repoId: string,
    path: string,
    expectedSnapshot: SubmoduleSnapshot,
    parentChain: string[] = [],
  ): Promise<SubmoduleActionResult> =>
    call<SubmoduleActionResult>("remove_submodule", {
      repoId,
      parentChain: parentChain.length > 0 ? parentChain : null,
      path,
      expectedSnapshot,
    }),

  verifySubmoduleOpenPath: (
    repoId: string,
    path: string,
    parentChain: string[] = [],
  ): Promise<string> =>
    call<string>("verify_submodule_open_path", {
      repoId,
      parentChain: parentChain.length > 0 ? parentChain : null,
      path,
    }),

  cancelSubmoduleTask: (repoId: string, taskId: string): Promise<boolean> =>
    call<boolean>("cancel_submodule_task", { repoId, taskId }),

  listWorktrees: (repoId: string): Promise<WorktreeEntry[]> =>
    call<WorktreeEntry[]>("list_worktrees", { repoId }),

  getWorktreeDetail: (repoId: string, path: string): Promise<WorktreeDetail> =>
    call<WorktreeDetail>("get_worktree_detail", { repoId, path }),

  suggestWorktreePath: (
    repoId: string,
    branchOrRef: string,
  ): Promise<string> =>
    call<string>("suggest_worktree_path", { repoId, branchOrRef }),

  previewCreateWorktree: (
    repoId: string,
    request: WorktreeCreateRequest,
  ): Promise<WorktreeCreatePreview> =>
    call<WorktreeCreatePreview>("preview_create_worktree", { repoId, request }),

  createWorktree: (
    repoId: string,
    request: WorktreeCreateRequest,
    expectedPreview: WorktreeCreatePreview,
    taskId: string,
  ): Promise<WorktreeActionResult> =>
    call<WorktreeActionResult>("create_worktree", { repoId, request, expectedPreview, taskId }),

  lockWorktree: (
    repoId: string,
    path: string,
    reason: string | null,
    expectedSnapshot: WorktreeSnapshot,
  ): Promise<WorktreeActionResult> =>
    call<WorktreeActionResult>("lock_worktree", {
      repoId,
      path,
      reason,
      expectedSnapshot,
    }),

  unlockWorktree: (
    repoId: string,
    path: string,
    expectedSnapshot: WorktreeSnapshot,
  ): Promise<WorktreeActionResult> =>
    call<WorktreeActionResult>("unlock_worktree", {
      repoId,
      path,
      expectedSnapshot,
    }),

  moveWorktree: (
    repoId: string,
    path: string,
    targetPath: string,
    expectedSnapshot: WorktreeSnapshot,
  ): Promise<WorktreeActionResult> =>
    call<WorktreeActionResult>("move_worktree", {
      repoId,
      path,
      targetPath,
      expectedSnapshot,
    }),

  removeWorktree: (
    repoId: string,
    path: string,
    expectedSnapshot: WorktreeSnapshot,
  ): Promise<WorktreeActionResult> =>
    call<WorktreeActionResult>("remove_worktree", {
      repoId,
      path,
      expectedSnapshot,
    }),

  previewPruneWorktrees: (
    repoId: string,
    expire: string | null = null,
  ): Promise<WorktreePrunePreview> =>
    call<WorktreePrunePreview>("preview_prune_worktrees", { repoId, expire }),

  pruneWorktrees: (
    repoId: string,
    expire: string | null,
    expectedSnapshotId: string,
  ): Promise<WorktreePruneResult> =>
    call<WorktreePruneResult>("prune_worktrees", {
      repoId,
      expire,
      expectedSnapshotId,
    }),

  verifyWorktreeOpenPath: (repoId: string, path: string): Promise<string> =>
    call<string>("verify_worktree_open_path", { repoId, path }),

  cancelWorktreeTask: (repoId: string, taskId: string): Promise<boolean> =>
    call<boolean>("cancel_worktree_task", { repoId, taskId }),

  detectLfsEnv: (
    repoId: string,
    forceRefresh = false,
  ): Promise<LfsEnvironment> =>
    call<LfsEnvironment>("detect_lfs_env", { repoId, forceRefresh }),

  previewLfsInit: (
    repoId: string,
    skipHooks: boolean,
  ): Promise<LfsInitPreview> =>
    call<LfsInitPreview>("preview_lfs_init", { repoId, skipHooks }),

  initLfsLocal: (
    repoId: string,
    skipHooks: boolean,
    expectedHookState: LfsHookState,
  ): Promise<LfsInitResult> =>
    call<LfsInitResult>("init_lfs_local", {
      repoId,
      skipHooks,
      expectedHookState,
    }),

  listLfsRules: (repoId: string): Promise<LfsRulesSnapshot> =>
    call<LfsRulesSnapshot>("list_lfs_rules", { repoId }),

  previewLfsTrack: (
    repoId: string,
    pattern: string,
    literal: boolean,
    lockable: boolean,
  ): Promise<LfsRulePreview> =>
    call<LfsRulePreview>("preview_lfs_track", {
      repoId,
      pattern,
      literal,
      lockable,
    }),

  trackLfsPattern: (
    repoId: string,
    pattern: string,
    literal: boolean,
    lockable: boolean,
    expectedRootAttributesHash: string | null,
  ): Promise<LfsRulesSnapshot> =>
    call<LfsRulesSnapshot>("track_lfs_pattern", {
      repoId,
      pattern,
      literal,
      lockable,
      expectedRootAttributesHash,
    }),

  previewLfsUntrack: (
    repoId: string,
    pattern: string,
  ): Promise<LfsRulePreview> =>
    call<LfsRulePreview>("preview_lfs_untrack", { repoId, pattern }),

  untrackLfsPattern: (
    repoId: string,
    pattern: string,
    expectedRootAttributesHash: string | null,
  ): Promise<LfsRulesSnapshot> =>
    call<LfsRulesSnapshot>("untrack_lfs_pattern", {
      repoId,
      pattern,
      expectedRootAttributesHash,
    }),

  previewLfsRenormalize: (
    repoId: string,
    paths: string[],
  ): Promise<LfsRenormalizePreview> =>
    call<LfsRenormalizePreview>("preview_lfs_renormalize", { repoId, paths }),

  renormalizeLfsFiles: (
    repoId: string,
    paths: string[],
    expectedSnapshotId: string,
  ): Promise<LfsRenormalizeResult> =>
    call<LfsRenormalizeResult>("renormalize_lfs_files", {
      repoId,
      paths,
      expectedSnapshotId,
    }),

  listLfsFiles: (repoId: string): Promise<LfsFilesSummary> =>
    call<LfsFilesSummary>("list_lfs_files", { repoId }),

  getLfsFileDetail: (
    repoId: string,
    path: string,
    remote: string | null = null,
  ): Promise<LfsFileDetail> =>
    call<LfsFileDetail>("get_lfs_file_detail", { repoId, path, remote }),

  lfsFetch: (
    repoId: string,
    taskId: string,
    remote: string,
    reference: string | null,
    includePaths: string[] | null,
    onProgress: (event: LfsProgress) => void,
  ): Promise<LfsTransferOutcome> => {
    const progress = new Channel<LfsProgress>();
    progress.onmessage = onProgress;
    return call<LfsTransferOutcome>("lfs_fetch", {
      repoId,
      taskId,
      remote,
      reference,
      includePaths,
      progress,
    });
  },

  fetchHistoricalLfsObject: (
    repoId: string,
    taskId: string,
    remote: string,
    commitOid: string,
    path: string,
    expectedOid: string,
    onProgress: (event: LfsProgress) => void,
  ): Promise<LfsTransferOutcome> => {
    const progress = new Channel<LfsProgress>();
    progress.onmessage = onProgress;
    return call<LfsTransferOutcome>("fetch_historical_lfs_object", {
      repoId,
      taskId,
      remote,
      commitOid,
      path,
      expectedOid,
      progress,
    });
  },

  previewLfsPull: (
    repoId: string,
    remote: string,
    reference: string | null,
    paths: string[] | null,
    mode: LfsCheckoutMode = "fetchAndCheckout",
  ): Promise<LfsPullPreview> =>
    call<LfsPullPreview>("preview_lfs_pull", {
      repoId,
      remote,
      reference,
      paths,
      mode,
    }),

  lfsPull: (
    repoId: string,
    taskId: string,
    remote: string,
    reference: string | null,
    paths: string[] | null,
    expectedSnapshotId: string,
    onProgress: (event: LfsProgress) => void,
  ): Promise<LfsTransferOutcome> => {
    const progress = new Channel<LfsProgress>();
    progress.onmessage = onProgress;
    return call<LfsTransferOutcome>("lfs_pull", {
      repoId,
      taskId,
      remote,
      reference,
      paths,
      expectedSnapshotId,
      progress,
    });
  },

  lfsCheckout: (
    repoId: string,
    taskId: string,
    paths: string[],
    mode: LfsCheckoutMode,
    remote: string | null,
    reference: string | null,
    expectedSnapshotId: string,
    onProgress: (event: LfsProgress) => void,
  ): Promise<LfsTransferOutcome> => {
    const progress = new Channel<LfsProgress>();
    progress.onmessage = onProgress;
    return call<LfsTransferOutcome>("lfs_checkout", {
      repoId,
      taskId,
      paths,
      mode,
      remote,
      reference,
      expectedSnapshotId,
      progress,
    });
  },

  cancelLfsTask: (repoId: string, taskId: string): Promise<boolean> =>
    call<boolean>("cancel_lfs_task", { repoId, taskId }),

  getAppSettings: (reload = false): Promise<AppSettingsState> =>
    call<AppSettingsState>("get_app_settings", { reload }),

  updateAppearanceSettings: (
    appearance: AppearanceSettings,
    clientSeq?: number,
  ): Promise<AppSettingsState> =>
    call<AppSettingsState>("update_appearance_settings", {
      appearance,
      clientSeq: clientSeq ?? null,
    }),

  resetAppearanceSettings: (clientSeq?: number): Promise<AppSettingsState> =>
    call<AppSettingsState>("reset_appearance_settings", {
      clientSeq: clientSeq ?? null,
    }),

  updateShortcutSettings: (
    shortcuts: Pick<ShortcutSettings, "bindings">,
    clientSeq?: number,
  ): Promise<AppSettingsState> =>
    call<AppSettingsState>("update_shortcut_settings", {
      shortcuts: { bindings: shortcuts.bindings },
      clientSeq: clientSeq ?? null,
    }),

  resetShortcutSettings: (
    commandIds?: readonly string[],
    clientSeq?: number,
  ): Promise<AppSettingsState> =>
    call<AppSettingsState>("reset_shortcut_settings", {
      commandIds: commandIds ? [...commandIds] : null,
      clientSeq: clientSeq ?? null,
    }),

  updateLanguageSettings: (
    language: Pick<LanguageSettings, "locale">,
    clientSeq?: number,
  ): Promise<AppSettingsState> =>
    call<AppSettingsState>("update_language_settings", {
      language: { locale: language.locale },
      clientSeq: clientSeq ?? null,
    }),

  resetLanguageSettings: (clientSeq?: number): Promise<AppSettingsState> =>
    call<AppSettingsState>("reset_language_settings", {
      clientSeq: clientSeq ?? null,
    }),

  updateGeneralSettings: (
    general: Pick<GeneralSettings, "confirmBeforeDiscard">,
    clientSeq?: number,
  ): Promise<AppSettingsState> =>
    call<AppSettingsState>("update_general_settings", {
      general: { confirmBeforeDiscard: general.confirmBeforeDiscard },
      clientSeq: clientSeq ?? null,
    }),

  resetGeneralSettings: (clientSeq?: number): Promise<AppSettingsState> =>
    call<AppSettingsState>("reset_general_settings", {
      clientSeq: clientSeq ?? null,
    }),

  updateGitSettings: (
    git: Pick<GitSettings, "customGitPath">,
    clientSeq?: number,
  ): Promise<AppSettingsState> =>
    call<AppSettingsState>("update_git_settings", {
      git: { customGitPath: git.customGitPath },
      clientSeq: clientSeq ?? null,
    }),

  resetGitSettings: (clientSeq?: number): Promise<AppSettingsState> =>
    call<AppSettingsState>("reset_git_settings", {
      clientSeq: clientSeq ?? null,
    }),

  updateDiffSettings: (
    diff: Pick<DiffSettings, "contextLines" | "ignoreWhitespace" | "wordWrap">,
    clientSeq?: number,
  ): Promise<AppSettingsState> =>
    call<AppSettingsState>("update_diff_settings", {
      diff: {
        contextLines: diff.contextLines,
        ignoreWhitespace: diff.ignoreWhitespace,
        wordWrap: diff.wordWrap,
      },
      clientSeq: clientSeq ?? null,
    }),

  resetDiffSettings: (clientSeq?: number): Promise<AppSettingsState> =>
    call<AppSettingsState>("reset_diff_settings", {
      clientSeq: clientSeq ?? null,
    }),

  updateUpdatesSettings: (
    updates: Pick<UpdateSettings, "autoCheck" | "channel" | "skippedVersion">,
    clientSeq?: number,
  ): Promise<AppSettingsState> =>
    call<AppSettingsState>("update_updates_settings", {
      updates: {
        autoCheck: updates.autoCheck,
        channel: updates.channel,
        skippedVersion: updates.skippedVersion,
      },
      clientSeq: clientSeq ?? null,
    }),

  resetUpdatesSettings: (clientSeq?: number): Promise<AppSettingsState> =>
    call<AppSettingsState>("reset_updates_settings", {
      clientSeq: clientSeq ?? null,
    }),

  syncWindowTheme: (theme: ThemeMode): Promise<WindowThemeSyncResult> =>
    call<WindowThemeSyncResult>("sync_window_theme", { theme }),

  getWindowChromeInfo: async (): Promise<WindowChromeInfo> => {
    if (!isTauri()) {
      return { platform: "web", customTitlebar: false };
    }
    return call<WindowChromeInfo>("get_window_chrome_info");
  },

  getDiagnosticsInfo: (): Promise<DiagnosticsInfo> =>
    call<DiagnosticsInfo>("get_diagnostics_info"),

  openLogDirectory: (): Promise<void> => call<void>("open_log_directory"),

  exportDiagnosticBundle: (
    destinationPath: string,
  ): Promise<ExportDiagnosticBundleResult> =>
    call<ExportDiagnosticBundleResult>("export_diagnostic_bundle", {
      destinationPath,
    }),

  getUpdaterConfigStatus: (): Promise<UpdaterConfigStatus> =>
    call<UpdaterConfigStatus>("get_updater_config_status"),

  checkForUpdates: (
    channel?: UpdateChannel | null,
    automatic = false,
  ): Promise<UpdateCheckResult> =>
    call<UpdateCheckResult>("check_for_updates", {
      channel: channel ?? null,
      automatic,
    }),

  cancelUpdate: (checkId: string) => call<void>("cancel_update", { checkId }),

  installUpdate: (selection: UpdateSelection) =>
    call<UpdateInstallResult>("install_update", { selection }),

  restartApp: (): Promise<void> => call<void>("restart_app"),

  downloadUpdate: (
    selection: UpdateSelection,
    onProgress: (event: UpdateProgressEvent) => void,
  ): Promise<void> => {
    const channel = new Channel<UpdateProgressEvent>();
    channel.onmessage = onProgress;
    return call<void>("download_update", {
      selection,
      onProgress: channel,
    });
  },
};
