export type ErrorCode =
  | "notARepo"
  | "gitNotFound"
  | "gitVersionUnsupported"
  | "gitLfsNotInstalled"
  | "gitLfsUnsupportedVersion"
  | "gitLfsNotConfigured"
  | "objectMissing"
  | "lockBusy"
  | "authFailed"
  | "conflict"
  | "staleSnapshot"
  | "unresolvedConflicts"
  | "cancelled"
  | "invalidInput"
  | "commandFailed"
  | "outputLimitExceeded"
  | "ioError"
  | "internalError";

export interface AppError {
  code: ErrorCode;
  message: string;
  command: string | null;
  exitCode: number | null;
  stderr: string | null;
  retryable: boolean;
}

export type GitExecutableSource = "custom" | "path" | "windowsDefault";

export interface GitEnvironment {
  executable: string;
  versionRaw: string;
  major: number;
  minor: number;
  patch: number;
  supported: boolean;
  minSupported: string;
  source?: GitExecutableSource;
  customPath?: string | null;
  customPathError?: string | null;
}

export interface GitPathValidation {
  valid: boolean;
  supported: boolean;
  inputPath: string;
  resolvedPath: string | null;
  versionRaw: string | null;
  major: number | null;
  minor: number | null;
  patch: number | null;
  minSupported: string;
  error: string | null;
}

export interface GlobalGitIdentity {
  name: string | null;
  email: string | null;
}

export type RepoState =
  | "clean"
  | "merging"
  | "rebasing"
  | "rebasingInteractive"
  | "cherryPicking"
  | "reverting"
  | "bisecting"
  | "applyMailbox";

export interface RepoInfo {
  rootPath: string;
  gitDir: string;
  commonDir?: string | null;
  workdir: string | null;
  name: string;
  isBare: boolean;
  headBranch: string | null;
  headOid: string | null;
  isDetached: boolean;
  state: RepoState;
}

export type RefKind = "head" | "localBranch" | "remoteBranch" | "tag" | "stash" | "other";

export interface RefInfo {
  name: string;
  fullName: string;
  targetOid: string;
  kind: RefKind;
  isHead: boolean;
}

export type RepoLifecycle = "active" | "suspended" | "closed";

export interface OpenedRepo {
  repoId: string;
  info: RepoInfo;
  refs: RefInfo[];
  lifecycle?: RepoLifecycle;
}

export interface RepoChangedEvent {
  repoId: string;
  scopes: string[];
  watchSeq: number;
}

export interface RepoWatchErrorEvent {
  repoId: string;
  watchSeq: number;
}

export interface BranchAheadBehind {
  ahead: number;
  behind: number;
}

export type FileChangeKind =
  | "unmodified"
  | "modified"
  | "typeChanged"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "untracked"
  | "ignored";

export interface StatusEntry {
  path: string;
  origPath: string | null;
  indexStatus: FileChangeKind;
  worktreeStatus: FileChangeKind;
  isSubmodule: boolean;
  submoduleCommitChanged?: boolean;
  submoduleModified?: boolean;
  submoduleUntracked?: boolean;
  headOid?: string | null;
  indexOid?: string | null;
  isLfs?: boolean;
  lfsObjectSize?: number | null;
  lfsWorktreeSize?: number | null;
  lfsStatus?: LfsFileStatus | null;
}

export type ConflictKind =
  | "bothDeleted"
  | "addedByUs"
  | "deletedByThem"
  | "addedByThem"
  | "deletedByUs"
  | "bothAdded"
  | "bothModified";

export interface ConflictEntry {
  path: string;
  kind: ConflictKind;
  baseOid: string | null;
  oursOid: string | null;
  theirsOid: string | null;
  baseMode: number | null;
  oursMode: number | null;
  theirsMode: number | null;
  worktreeMode: number | null;
}

export interface StatusSummary {
  branchOid: string | null;
  branchHead: string | null;
  upstream: string | null;
  aheadBehind: BranchAheadBehind | null;
  staged: StatusEntry[];
  unstaged: StatusEntry[];
  untracked: StatusEntry[];
  conflicted: ConflictEntry[];
}

export interface CommitSummary {
  oid: string;
  shortOid: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  commitTime: number;
  subject: string;
  refs: RefInfo[];
}

export type SegmentKind = "straight" | "mergeIn" | "branchOut";

export interface LaneSegment {
  fromCol: number;
  toCol: number;
  color: number;
  kind: SegmentKind;
}

export interface GraphRow {
  index: number;
  commit: CommitSummary;
  nodeColumn: number;
  nodeColor: number;
  isMerge: boolean;
  incomingLanes: LaneSegment[];
  outgoingLanes: LaneSegment[];
  maxColumns: number;
}

export type GraphScope = "allRefs" | "currentBranch";
export type GraphSortOrder = "commitTime" | "topo";

export interface GraphQuery {
  scope: GraphScope;
  sort: GraphSortOrder;
  search: string | null;
}

export interface GraphPage {
  sessionId: string;
  rows: GraphRow[];
  nextOffset: number;
  hasMore: boolean;
  maxColumns: number;
  elapsedMs: number;
}

export interface CommandLogEntry {
  id: number;
  timestampMs: number;
  repoPath: string | null;
  command: string;
  exitCode: number | null;
  durationMs: number;
  stderrPreview: string | null;
  succeeded: boolean;
}

export type DiffLineKind = "context" | "addition" | "deletion" | "noNewline";

export interface DiffLine {
  kind: DiffLineKind;
  oldLineNo: number | null;
  newLineNo: number | null;
  content: string;
  eol: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export type PatchAction = "stage" | "unstage" | "discard";
export type LineIndex = [hunk: number, line: number];
export type PatchSelection =
  | { kind: "hunk"; hunk: number }
  | { kind: "lines"; lines: LineIndex[] };
export interface PatchRequest {
  target: DiffTarget;
  patchId: string;
  action: PatchAction;
  selection: PatchSelection;
  contextLines?: number | null;
  ignoreWhitespace?: boolean | null;
}

export interface FileDiff {
  wholeFilePatchId?: string | null;
  patchId: string | null;
  oldPath: string | null;
  newPath: string | null;
  status: FileChangeKind;
  isBinary: boolean;
  isTruncated: boolean;
  totalBytes: number;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  rawHeaders: string[];
  lfsDiff?: LfsDiffMetadata | null;
  ignoreWhitespace?: boolean;
}

export type DiffTarget =
  | { kind: "worktreeUnstaged"; path: string }
  | { kind: "worktreeStaged"; path: string }
  | { kind: "untracked"; path: string }
  | {
      kind: "commitFile";
      oid: string;
      path: string;
      oldPath?: string | null;
      parentIndex?: number | null;
    };

export interface CommitFileChange {
  path: string;
  origPath: string | null;
  status: FileChangeKind;
  additions: number | null;
  deletions: number | null;
  isBinary: boolean;
}

export interface CommitDetail {
  oid: string;
  shortOid: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorTime: number;
  committerName: string;
  committerEmail: string;
  commitTime: number;
  subject: string;
  body: string;
  files: CommitFileChange[];
}

export interface CommitResult {
  oid: string | null;
  summary: string;
}

export type DiffViewMode = "unified" | "split";

export interface RemoteInfo {
  name: string;
  fetchUrl: string;
  pushUrls: string[];
}

export type RefAction =
  | { kind: "createBranch"; name: string; target: string; switch: boolean }
  | { kind: "trackBranch"; name: string; upstream: string }
  | { kind: "switchBranch" | "deleteBranch" | "deleteTag" | "removeRemote"; name: string }
  | { kind: "renameBranch" | "renameTag" | "renameRemote"; name: string; newName: string }
  | { kind: "createTag"; name: string; target: string; message: string }
  | { kind: "addRemote" | "setRemoteUrl"; name: string; url: string };

export type SyncAction =
  | { kind: "fetch"; remote: string }
  | { kind: "pull"; remote: string; local: string; branch: string }
  | { kind: "push"; remote: string; local: string; branch: string; setUpstream: boolean };

export interface Progress {
  message: string;
  percent: number | null;
}

export interface StashEntry {
  index: number;
  oid: string;
  subject: string;
  timestamp: number;
}

export type StashAction =
  | { kind: "save"; message: string; includeUntracked: boolean; keepIndex: boolean }
  | { kind: "apply" | "pop" | "drop"; index: number; oid: string };

export type RebaseTodoAction = "pick" | "reword" | "edit" | "squash" | "fixup" | "drop";

export interface RebasePlanEntry {
  oid: string;
  shortOid: string;
  subject: string;
  action: RebaseTodoAction;
}

export interface RebasePlan {
  baseOid: string;
  baseShortOid: string;
  baseSubject: string;
  headOid: string;
  headBranch: string;
  entries: RebasePlanEntry[];
}

export interface RebasePlanItem {
  oid: string;
  action: RebaseTodoAction;
}

export interface RebasePlanSubmission {
  entries: RebasePlanItem[];
}

export type RebaseMessageKind = "reword" | "squash" | "other";

export interface RebaseMessageRequest {
  id: string;
  kind: RebaseMessageKind;
  content: string;
  commitOid: string | null;
  commitShortOid: string | null;
  commitSubject: string | null;
}

export interface SubmitRebaseMessage {
  requestId: string;
  content: string;
}

export type RepoOperationKind = "rebase" | "merge" | "cherryPick" | "revert";
export type OperationPauseReason = "conflict" | "edit" | "stopped" | "empty";

export interface RepoOperationState {
  kind: RepoOperationKind;
  interactive: boolean;
  pauseReason: OperationPauseReason | null;
  progressCurrent: number | null;
  progressTotal: number | null;
  stoppedOid: string | null;
  stoppedShortOid: string | null;
  stoppedSubject: string | null;
  headBranch: string | null;
  canContinue: boolean;
  canSkip: boolean;
  canAbort: boolean;
  conflictCount: number;
}

export type RebaseOutcome = "completed" | "cancelled" | "aborted" | "failed";

export interface RebaseStateResponse {
  operation: RepoOperationState | null;
  pendingPlan: RebasePlan | null;
  pendingMessage: RebaseMessageRequest | null;
  busy: boolean;
  sessionActive: boolean;
  outcome: RebaseOutcome | null;
}

export type RebaseUpdateKind = "messageRequested" | "stateChanged" | "ended";

export interface RebaseSessionUpdate {
  kind: RebaseUpdateKind;
  state: RebaseStateResponse;
  message: RebaseMessageRequest | null;
  error: AppError | null;
  outcome: RebaseOutcome | null;
}

export interface RebaseStartResult {
  plan: RebasePlan;
  state: RebaseStateResponse;
}

export type CommitOperationKind = "cherryPick" | "revert";

export interface CommitOperationPreviewRequest {
  mainlineParent: number | null;
  kind: CommitOperationKind;
  sourceOid: string;
}

export interface MainlineParent {
  number: number;
  oid: string;
  shortOid: string;
  subject: string;
  refs: RefInfo[];
}

export type CommitOperationBlockerCode =
  | "bareRepository"
  | "unbornHead"
  | "detachedHead"
  | "unresolvedConflicts"
  | "stagedChanges"
  | "unstagedChanges"
  | "untrackedFiles"
  | "operationInProgress"
  | "activeSession"
  | "mainlineRequired"
  | "invalidMainline";

export interface CommitOperationBlocker {
  code: CommitOperationBlockerCode;
  message: string;
}

export interface CommitOperationPreview {
  repoIdentity: string;
  kind: CommitOperationKind;
  sourceOid: string;
  sourceShortOid: string;
  sourceSubject: string;
  sourceBody: string;
  sourceAuthorName: string;
  sourceAuthorEmail: string;
  sourceAuthorTime: number;
  sourceCommitTime: number;
  targetBranch: string | null;
  targetHeadOid: string | null;
  targetHeadShortOid: string | null;
  isBare: boolean;
  isRoot: boolean;
  isMerge: boolean;
  requiresMainlineParent: boolean;
  parents: MainlineParent[];
  changedFiles: CommitFileChange[];
  additions: number;
  deletions: number;
  blockers: CommitOperationBlocker[];
  canExecute: boolean;
  supportsRecordSource: boolean;
}

export interface CommitOperationRequest {
  kind: CommitOperationKind;
  sourceOid: string;
  mainlineParent: number | null;
  recordSource: boolean;
  expectedRepoIdentity: string;
  expectedHeadOid: string;
  expectedBranch: string;
}

export type CommitOperationOutcomeKind = "completed" | "pausedConflict" | "empty";

export interface CommitOperationResult {
  kind: CommitOperationKind;
  outcome: CommitOperationOutcomeKind;
  message: string;
  headOid: string | null;
  newCommitOid: string | null;
  newCommitShortOid: string | null;
  newCommitSubject: string | null;
  operation: RepoOperationState | null;
  conflictCount: number;
}


export type ConflictContentKind =
  | "text"
  | "binary"
  | "nonUtf8"
  | "special"
  | "unsupported";

export type EolStyle = "lf" | "crLf" | "mixed" | "none";

export interface EolSummary {
  style: EolStyle;
  lfCount: number;
  crlfCount: number;
  noNewlineCount: number;
  endsWithNewline: boolean | null;
}

export interface ConflictStageInfo {
  present: boolean;
  oid: string | null;
  mode: number | null;
  size: number | null;
  executable: boolean;
}

export type WorktreeEntryKind = "missing" | "file" | "symlink" | "directory" | "other";

export interface WorktreeFileInfo {
  exists: boolean;
  kind: WorktreeEntryKind;
  isRegularFile: boolean;
  isSymlink: boolean;
  isDir: boolean;
  size: number | null;
  executable: boolean;
  mode: number | null;
  sha256: string | null;
}

export interface ConflictSnapshot {
  repoIdentity: string;
  path: string;
  conflictKind: ConflictKind;
  baseOid: string | null;
  oursOid: string | null;
  theirsOid: string | null;
  baseMode: number | null;
  oursMode: number | null;
  theirsMode: number | null;
  worktreeExists: boolean;
  worktreeKind: WorktreeEntryKind;
  worktreeSha256: string | null;
  operationContext: string;
  snapshotId: string;
}

export interface ConflictSideLabel {
  stage: number;
  short: string;
  title: string;
  description: string;
  present: boolean;
}

export interface ConflictSourceLabels {
  operationKind: RepoOperationKind | null;
  operationLabel: string;
  interactive: boolean;
  progressCurrent: number | null;
  progressTotal: number | null;
  ours: ConflictSideLabel;
  theirs: ConflictSideLabel;
  note: string;
}

export interface ConflictFile {
  path: string;
  conflictKind: ConflictKind;
  contentKind: ConflictContentKind;
  canTextMerge: boolean;
  editable: boolean;
  isBinary: boolean;
  isLarge: boolean;
  sizeLimit: number;
  lineLimit: number;
  unsupportedReason: string | null;
  base: ConflictStageInfo;
  ours: ConflictStageInfo;
  theirs: ConflictStageInfo;
  worktree: WorktreeFileInfo;
  snapshot: ConflictSnapshot;
  sources: ConflictSourceLabels;
  markerSize: number;
  worktreeEol: EolSummary;
  bom: boolean;
  lfsMeta?: LfsConflictMeta | null;
}

export interface TextSide {
  text: string;
  lineCount: number;
  bytes: number;
  eol: EolSummary;
  bom: boolean;
}

export interface LineRange {
  /** 0-based inclusive line index */
  start: number;
  /** 0-based exclusive line index */
  end: number;
}

export interface ConflictBlock {
  id: string;
  index: number;
  baseRange: LineRange | null;
  oursRange: LineRange;
  theirsRange: LineRange;
  baseText: string | null;
  oursText: string;
  theirsText: string;
  resultRange: LineRange | null;
  assumedResolved: boolean;
}

export type DocumentMapping = "worktree" | "generated" | "manual";

export interface MergeDocument {
  file: ConflictFile;
  base: TextSide | null;
  ours: TextSide;
  theirs: TextSide;
  resultText: string;
  resultLineCount: number;
  worktreeText: string;
  mapping: DocumentMapping;
  blocks: ConflictBlock[];
  eol: EolSummary;
  bom: boolean;
  notices: string[];
}

export type ConflictSide = "ours" | "theirs";

export interface SaveConflictRequest {
  path: string;
  snapshotId: string;
  content: string;
  markResolved: boolean;
  confirmUnresolved: boolean;
}

export interface SaveConflictResult {
  saved: boolean;
  resolved: boolean;
  snapshot: ConflictSnapshot;
  stageError: AppError | null;
  notice: string | null;
}

export interface ResolveConflictResult {
  resolved: boolean;
  snapshot: ConflictSnapshot;
  stageError: AppError | null;
  notice: string | null;
}


export interface FileHistoryRequest {
  startOid: string | null;
  path: string;
}

export interface FileHistoryStartInfo {
  oid: string;
  shortOid: string;
  path: string;
  fromHead: boolean;
}

export interface FileHistoryEntry {
  oid: string;
  shortOid: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorTime: number;
  commitTime: number;
  subject: string;
  path: string;
  origPath: string | null;
  status: FileChangeKind;
  additions: number | null;
  deletions: number | null;
  isBinary: boolean;
  fileExists: boolean;
}

export interface FileHistoryPage {
  sessionId: string;
  entries: FileHistoryEntry[];
  nextCursor: string | null;
  hasMore: boolean;
  start: FileHistoryStartInfo;
}

export interface BlameOptions {
  ignoreWhitespace: boolean;
  detectMoved: boolean;
  detectCopied: boolean;
}

export interface BlameRequest {
  oid: string | null;
  path: string;
  options: BlameOptions;
  forceLarge: boolean;
}

export type BlameScope = "commit" | "worktree";

export type BlameStatus =
  | "ok"
  | "worktreeMissing"
  | "fileMissing"
  | "binary"
  | "nonUtf8"
  | "unsupportedFile"
  | "largeFile"
  | "outputTooLarge";

export interface RevisionFileRef {
  oid: string;
  shortOid: string;
  path: string;
  label: string;
}

export interface BlameCommit {
  oid: string;
  shortOid: string;
  authorName: string;
  authorEmail: string;
  authorTime: number;
  authorTz: string;
  committerName: string;
  committerEmail: string;
  commitTime: number;
  committerTz: string;
  summary: string;
}

export interface BlamePrevious {
  oid: string;
  path: string;
}

export interface BlameOriginGroup {
  commitIndex: number | null;
  path: string;
  previous: BlamePrevious | null;
  boundary: boolean;
}

export interface BlameLine {
  finalLineNo: number;
  originalLineNo: number;
  groupIndex: number;
  content: string;
  eol: string;
}

export interface BlameResult {
  scope: BlameScope;
  oid: string | null;
  headOid: string | null;
  path: string;
  options: BlameOptions;
  status: BlameStatus;
  reason: string | null;
  isBinary: boolean;
  isLarge: boolean;
  sizeBytes: number;
  lineCount: number | null;
  canForceLarge: boolean;
  commits: BlameCommit[];
  groups: BlameOriginGroup[];
  lines: BlameLine[];
  uncommittedLines: number;
  fallback: RevisionFileRef | null;
}

export interface PreviousBlameRequest {
  commitOid: string;
  previousOid: string;
  path: string;
  previousPath: string;
  originalLineNo: number;
}

export interface PreviousBlameTarget {
  oid: string;
  shortOid: string;
  path: string;
  line: number | null;
  exact: boolean;
  notice: string | null;
}

export type HistoricalFileKind =
  | "text"
  | "binary"
  | "nonUtf8"
  | "symlink"
  | "gitlink"
  | "missing"
  | "directory"
  | "tooLarge";

export interface HistoricalFileRequest {
  oid: string;
  path: string;
  forceLarge: boolean;
}

export interface HistoricalFileContent {
  oid: string;
  shortOid: string;
  path: string;
  exists: boolean;
  kind: HistoricalFileKind;
  sizeBytes: number | null;
  lineCount: number | null;
  isBinary: boolean;
  isLarge: boolean;
  isTruncated: boolean;
  canForceLarge: boolean;
  content: string | null;
  reason: string | null;
  fallback: RevisionFileRef | null;
  executable: boolean;
  mode: number | null;
  objectOid: string | null;
  isLfsPointer: boolean;
  lfsPointer?: LfsPointer | null;
  lfsObjectCached?: boolean | null;
  lfsPointerError?: string | null;
  bom: boolean;
}

export interface HistoricalFileDiffRequest {
  oid: string;
  path: string;
  oldPath: string | null;
  parentIndex: number | null;
  forceLarge: boolean;
  contextLines?: number | null;
  ignoreWhitespace?: boolean | null;
}

export interface HistoricalFileDiffResult {
  oid: string;
  shortOid: string;
  path: string;
  oldPath: string | null;
  status: FileChangeKind;
  baseOid: string | null;
  baseShortOid: string | null;
  baseSubject: string | null;
  parentIndex: number | null;
  isMerge: boolean;
  parents: string[];
  diff: FileDiff;
}

// Persisted repository configuration (`repos.json`). Keep in sync with
// `src-tauri/src/config.rs` (all fields use camelCase JSON).
export interface RecentRepoRecord {
  path: string;
  name?: string | null;
  lastOpenedAt?: number | null;
}

export interface FavoriteRepoRecord {
  path: string;
  name?: string;
  groupId?: string | null;
}

export interface FavoriteGroupRecord {
  id: string;
  name: string;
}

export interface PersistedBlameTrailRecord {
  targetMode?: "commit" | "worktree" | null;
  targetOid?: string | null;
  targetPath?: string | null;
  selectedLine?: number | null;
  scrollTop?: number | null;
  label?: string | null;
}

export interface PersistedHistoryWorkspace {
  id?: string | null;
  sourceView?: "graph" | "changes" | null;
  sourceSelectedCommitOid?: string | null;
  sourceSelectedFile?: string | null;
  sourceDiffViewMode?: DiffViewMode | null;
  displayPath?: string | null;
  historyPath?: string | null;
  startKind?: "head" | "commit" | null;
  startOid?: string | null;
  fromHead?: boolean | null;
  worktreeDirty?: boolean | null;
  renameNotice?: string | null;
  selectedEntryOid?: string | null;
  selectedEntryPath?: string | null;
  activeTab?: HistoryTabName | null;
  diffParentIndex?: number | null;
  historyScrollTop?: number | null;
  blameTargetMode?: "commit" | "worktree" | null;
  blameTargetOid?: string | null;
  blameTargetPath?: string | null;
  blameOptionsIgnoreWhitespace?: boolean | null;
  blameOptionsDetectMoved?: boolean | null;
  blameOptionsDetectCopied?: boolean | null;
  blameSelectedLine?: number | null;
  blameScrollTop?: number | null;
  blameTrail?: PersistedBlameTrailRecord[] | null;
}

export interface PersistedChangesSelection {
  section: "staged" | "unstaged" | "untracked";
  path: string;
  origPath?: string | null;
}

export interface PersistedWorkspace {
  activeView?: MainViewName | null;
  selectedCommitOid?: string | null;
  graphScope?: GraphScope | null;
  graphSort?: GraphSortOrder | null;
  graphSearch?: string | null;
  diffViewMode?: DiffViewMode | null;
  changesSelection?: PersistedChangesSelection | null;
  changesScrollTop?: number | null;
  graphScrollTop?: number | null;
  graphAnchorOid?: string | null;
  commitDetailSelectedPath?: string | null;
  sidebarExpanded?: Record<string, boolean> | null;
  sidebarScrollTop?: number | null;
  historyPanelWidth?: number | null;
  historyPanelCollapsed?: boolean | null;
  history?: PersistedHistoryWorkspace | null;
  suspendedHistory?: PersistedHistoryWorkspace | null;
}

export type ProxyMode = "followSystem" | "disabled" | "custom";

export interface ProxyConfig {
  mode: ProxyMode;
  url?: string | null;
}

export interface RepoProxyState {
  repoPath: string;
  name: string;
  proxy: ProxyConfig;
  invalidSavedMessage: string | null;
  canSave: boolean;
  saveDisabledReason: string | null;
}

export type RemoteTransport =
  | "http"
  | "https"
  | "ssh"
  | "git"
  | "file"
  | "local"
  | "other";

export type NetworkErrorKind =
  | "invalidProxyUrl"
  | "proxyConnectionFailed"
  | "proxyAuthFailed"
  | "dnsResolutionFailed"
  | "timeout"
  | "tlsError"
  | "authFailed"
  | "permissionDenied"
  | "repositoryNotFound"
  | "cancelled"
  | "unknown";

export interface ProxyTestRequest {
  remote: string;
  proxy: ProxyConfig;
}

export interface ProxyTestResult {
  ok: boolean;
  remote: string;
  remoteUrlDisplay: string;
  transport: RemoteTransport;
  effectiveMode: ProxyMode;
  proxyApplied: boolean;
  proxyUrlDisplay: string | null;
  elapsedMs: number;
  emptyRepository: boolean;
  message: string;
  note: string | null;
  errorKind: NetworkErrorKind | null;
  command: string | null;
  stderr: string | null;
}

export interface RepoSettingsRecord {
  proxy?: unknown;
  [key: string]: unknown;
}

export interface RepoConfig {
  version: number;
  recent: RecentRepoRecord[];
  favorites: FavoriteRepoRecord[];
  groups: FavoriteGroupRecord[];
  openTabs: string[];
  activeTabPath: string | null;
  restoreWorkspace: boolean;
  workspaces: Record<string, PersistedWorkspace>;
  repoSettings: Record<string, RepoSettingsRecord>;
}

export interface RepoConfigLoadResult {
  config: RepoConfig;
  notice: string | null;
  missingPaths: string[];
}

export type MainViewName = "graph" | "changes";
export type HistoryTabName = "changes" | "file" | "blame";

export interface SubmoduleStateFlags {
  uninitialized: boolean;
  initialized: boolean;
  clean: boolean;
  commitChanged: boolean;
  modified: boolean;
  untracked: boolean;
  conflicted: boolean;
  missing: boolean;
  invalidConfiguration: boolean;
  unavailable: boolean;
}

export type SubmoduleProxySource =
  | "submoduleOverride"
  | "inheritedParent"
  | "followSystem";

export interface SubmoduleProxyInfo {
  mode: ProxyMode;
  urlDisplay: string | null;
  source: SubmoduleProxySource;
  invalidReason: string | null;
}

export interface SubmoduleActionAvailability {
  enabled: boolean;
  reason: string | null;
}

export interface SubmoduleActionCapabilities {
  init: SubmoduleActionAvailability;
  initAndUpdate: SubmoduleActionAvailability;
  update: SubmoduleActionAvailability;
  updateToRemote: SubmoduleActionAvailability;
  sync: SubmoduleActionAvailability;
  deinit: SubmoduleActionAvailability;
  remove: SubmoduleActionAvailability;
  openInTab: SubmoduleActionAvailability;
}

export interface SubmoduleSnapshot {
  repoIdentity: string;
  path: string;
  name: string | null;
  parentHeadOid: string | null;
  parentHeadBranch: string | null;
  headGitlinkOid: string | null;
  indexGitlinkOid: string | null;
  actualHeadOid: string | null;
  declaredUrlDigest: string | null;
  configuredUrlDigest: string | null;
  configuredBranch: string | null;
  gitmodulesDigest: string | null;
  isInitialized: boolean;
  isCheckedOut: boolean;
  hasStaged: boolean;
  hasUnstaged: boolean;
  hasUntracked: boolean;
  hasConflict: boolean;
  operationKind: RepoOperationKind | null;
  snapshotId: string;
}

export interface SubmoduleEntry {
  name: string;
  path: string;
  parentChain: string[];
  declaredUrl: string | null;
  effectiveUrl: string | null;
  configuredBranch: string | null;
  isInitialized: boolean;
  isCheckedOut: boolean;
  hasValidGitRepo: boolean;
  isGitFile: boolean;
  hasGitmodulesEntry: boolean;
  hasHeadGitlink: boolean;
  hasIndexGitlink: boolean;
  headOid: string | null;
  indexOid: string | null;
  actualHeadOid: string | null;
  currentBranch: string | null;
  isDetached: boolean;
  hasCommitDrift: boolean;
  hasStagedChanges: boolean;
  hasUnstagedChanges: boolean;
  hasUntrackedFiles: boolean;
  hasConflicts: boolean;
  hasParentGitlinkConflict: boolean;
  hasNestedSubmodules: boolean;
  customUpdateCommand: string | null;
  operationInProgress: RepoOperationKind | null;
  flags: SubmoduleStateFlags;
  unavailableReason: string | null;
  hasInvalidUtf8: boolean;
  absolutePath: string | null;
  proxy: SubmoduleProxyInfo;
  actions: SubmoduleActionCapabilities;
}

export interface SubmoduleDetail {
  entry: SubmoduleEntry;
  resolvedTargetUrl: string | null;
  resolvedRemoteName: string | null;
  resolvedRemoteBranch: string | null;
  remoteTargetNote: string | null;
  gitmodulesConflicted: boolean;
  gitmodulesDirty: boolean;
  gitmodulesError: string | null;
  hasDetachedUniqueCommit: boolean;
  hasUnpushedLocalCommits: boolean;
  safetyWarnings: string[];
  snapshot: SubmoduleSnapshot;
  workdirParentPath: string;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  conflictCount: number;
}

export interface SubmoduleSyncPreviewItem {
  snapshotId: string;
  name: string;
  path: string;
  currentUrlDisplay: string | null;
  targetUrlDisplay: string | null;
  willChange: boolean;
  blockedReason: string | null;
  depth: number;
}

export interface SubmoduleActionResult {
  path: string;
  name: string | null;
  message: string;
  warnings: string[];
  parentGitlinkChanged: boolean;
  newActualHeadOid: string | null;
  newIndexOid: string | null;
}

export type SubmoduleBatchStatus =
  | "succeeded"
  | "failed"
  | "skipped"
  | "cancelled";

export interface SubmoduleBatchItemResult {
  path: string;
  name: string | null;
  depth: number;
  status: SubmoduleBatchStatus;
  message: string;
  warnings: string[];
  error: AppError | null;
}

export interface SubmoduleBatchResult {
  operation: string;
  succeeded: number;
  failed: number;
  skipped: number;
  cancelled: number;
  allSucceeded: boolean;
  items: SubmoduleBatchItemResult[];
  summary: string;
}

export interface SubmoduleAddRequest {
  url: string;
  path: string;
  name?: string | null;
  branch?: string | null;
}

export type SubmoduleUpdateMode = "checkoutRecorded" | "remote";

export interface SubmoduleProgress {
  repoId: string;
  path: string | null;
  stage: string;
  message: string;
  percent: number | null;
  completed: number;
  total: number;
}

export interface SubmoduleAddOutcome {
  ok: boolean;
  path: string;
  name: string;
  message: string;
  recoveryHints: string[];
  errorKind: NetworkErrorKind | null;
  error: AppError | null;
}

export interface WorktreeStateFlags {
  main: boolean;
  current: boolean;
  bare: boolean;
  linked: boolean;
  detached: boolean;
  unborn: boolean;
  locked: boolean;
  prunable: boolean;
  missing: boolean;
  inaccessible: boolean;
  corrupt: boolean;
  dirty: boolean;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  operationInProgress: boolean;
  unavailable: boolean;
}

export interface WorktreeActionAvailability {
  enabled: boolean;
  reason: string | null;
}

export interface WorktreeActionCapabilities {
  openInTab: WorktreeActionAvailability;
  lock: WorktreeActionAvailability;
  unlock: WorktreeActionAvailability;
  moveWorktree: WorktreeActionAvailability;
  remove: WorktreeActionAvailability;
  prune: WorktreeActionAvailability;
}

export interface WorktreeEntry {
  path: string;
  rawPath: string;
  canonicalPath: string | null;
  gitDir: string | null;
  commonDir: string;
  isMain: boolean;
  isCurrent: boolean;
  isBare: boolean;
  isLinked: boolean;
  isOpenInTine: boolean;
  headOid: string | null;
  shortOid: string | null;
  headBranch: string | null;
  branchRef: string | null;
  isDetached: boolean;
  isUnborn: boolean;
  isLocked: boolean;
  lockReason: string | null;
  isPrunable: boolean;
  pruneReason: string | null;
  isMissing: boolean;
  isInaccessible: boolean;
  isCorrupt: boolean;
  hasStaged: boolean;
  hasUnstaged: boolean;
  hasUntracked: boolean;
  hasConflicts: boolean;
  isDirty: boolean;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  conflictCount: number;
  operationInProgress: RepoOperationKind | null;
  unavailableReason: string | null;
  hasInvalidUtf8: boolean;
  unknownFields: string[];
  flags: WorktreeStateFlags;
  actions: WorktreeActionCapabilities;
}

export interface WorktreeSnapshot {
  repoIdentity: string;
  worktreePath: string;
  canonicalPath: string | null;
  gitDir: string | null;
  commonDir: string;
  isMain: boolean;
  isBare: boolean;
  headOid: string | null;
  headBranch: string | null;
  isDetached: boolean;
  isUnborn: boolean;
  isLocked: boolean;
  lockReason: string | null;
  isPrunable: boolean;
  pruneReason: string | null;
  isMissing: boolean;
  isInaccessible: boolean;
  isCorrupt: boolean;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  ignoredCount: number;
  conflictCount: number;
  operationKind: RepoOperationKind | null;
  hasDetachedUniqueCommit: boolean;
  initializedSubmodules: string[];
  snapshotId: string;
}

export interface WorktreeDetail {
  entry: WorktreeEntry;
  headSubject: string | null;
  ignoredCount: number;
  hasIgnoredFiles: boolean;
  hasDetachedUniqueCommit: boolean;
  hasInitializedSubmodules: boolean;
  initializedSubmodulePaths: string[];
  removalBlockers: string[];
  moveBlockers: string[];
  safetyWarnings: string[];
  snapshot: WorktreeSnapshot;
  commonDirMatchesRepo: boolean;
}

export type WorktreeCreateMode =
  | "existingBranch"
  | "newBranch"
  | "trackRemoteBranch"
  | "detached";

export interface WorktreeCreateRequest {
  mode: WorktreeCreateMode;
  targetPath: string;
  branchName: string | null;
  startPoint: string | null;
}

export interface WorktreeCreatePreview {
  targetPath: string;
  resolvedPath: string;
  mode: WorktreeCreateMode;
  branchName: string | null;
  resolvedStartOid: string | null;
  resolvedStartShortOid: string | null;
  resolvedStartSubject: string | null;
  resolvedUpstream: string | null;
  occupiedByPath: string | null;
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface WorktreeActionResult {
  path: string;
  newPath: string | null;
  branch: string | null;
  headOid: string | null;
  message: string;
  warnings: string[];
  configMigrationFailed: boolean;
  configMigrationError: string | null;
}

export interface WorktreePruneCandidate {
  worktreePath: string | null;
  adminDir: string | null;
  reason: string;
  isLocked: boolean;
  lockReason: string | null;
  isMissing: boolean;
  isInaccessible: boolean;
  isCorrupt: boolean;
  isPrunable: boolean;
  rawLine: string;
}

export interface WorktreePrunePreview {
  commonDir: string;
  expire: string | null;
  effectiveExpireLabel: string;
  candidates: WorktreePruneCandidate[];
  protectedEntries: WorktreePruneCandidate[];
  snapshotId: string;
  warnings: string[];
}

export interface WorktreePruneResult {
  removedCount: number;
  removedPaths: string[];
  stdout: string;
  stderr: string;
  message: string;
  warnings: string[];
}

export type LfsErrorKind =
  | "gitLfsNotInstalled"
  | "gitLfsUnsupportedVersion"
  | "gitLfsNotConfigured"
  | "invalidPointer"
  | "objectMissing"
  | "remoteObjectNotFound"
  | "authenticationFailed"
  | "proxyAuthFailed"
  | "proxyConnectionFailed"
  | "networkTimeout"
  | "transferCancelled"
  | "quotaExceeded"
  | "diskFull"
  | "localChangesWouldBeOverwritten"
  | "staleSnapshot"
  | "lockBusy"
  | "commandFailed";

export type LfsCapabilityState =
  | "available"
  | "notInstalled"
  | "unsupportedVersion"
  | "checkFailed";

export type LfsConfigScope =
  | "none"
  | "local"
  | "worktree"
  | "global"
  | "system"
  | "mixed"
  | "unknown";

export type LfsHookState =
  | "missing"
  | "lfsManaged"
  | "customHook"
  | "sharedHooksDir"
  | "unreadable"
  | "notApplicable";

export interface LfsInstallGuidance {
  officialUrl: string;
  windows: string;
  linux: string;
  macos: string;
}

export interface LfsEndpointInfo {
  remote: string | null;
  endpointDisplay: string;
  authMode: string | null;
  transport: RemoteTransport;
  source: string;
  proxySupported: boolean;
  limitation: string | null;
}

export interface LfsCapabilities {
  supportsLsFilesJson: boolean;
  supportsStatusJson: boolean;
  supportsTrackFilename: boolean;
  supportsTrackDryRun: boolean;
  supportsInstallLocal: boolean;
  supportsInstallSkipRepo: boolean;
  supportsCheckoutConflictTo: boolean;
  supportsFetchIncludeExclude: boolean;
}

export interface LfsEnvironment {
  installed: boolean;
  state: LfsCapabilityState;
  versionRaw: string | null;
  major: number | null;
  minor: number | null;
  patch: number | null;
  minSupported: string;
  supported: boolean;
  capabilities: LfsCapabilities;
  filterConfigured: boolean;
  filterClean: string | null;
  filterSmudge: string | null;
  filterProcess: string | null;
  filterRequired: boolean | null;
  filterScope: LfsConfigScope;
  lfsFormatVersion: string | null;
  hasTrackRules: boolean;
  hasLfsPointers: boolean;
  repoUsesLfs: boolean;
  configuredOk: boolean;
  hookState: LfsHookState;
  effectiveHooksDir: string | null;
  prePushHookPath: string | null;
  hooksPathConfigured: boolean;
  hooksPathIsShared: boolean;
  hookWarning: string | null;
  localWorkingDir: string | null;
  localGitDir: string | null;
  localGitStorageDir: string | null;
  localMediaDir: string | null;
  lfsStorageDir: string | null;
  tempDir: string | null;
  customStorageConfigured: boolean;
  defaultEndpoint: LfsEndpointInfo | null;
  remoteEndpoints: LfsEndpointInfo[];
  downloadTransfers: string[];
  uploadTransfers: string[];
  hasLfsConfigFile: boolean;
  isBare: boolean;
  isUnborn: boolean;
  isLinkedWorktree: boolean;
  isReadOnlyConfig: boolean;
  canAutoInitLocal: boolean;
  autoInitBlockReason: string | null;
  canInitConfigOnly: boolean;
  diagnostics: string[];
  warnings: string[];
  installGuidance: LfsInstallGuidance;
}

export interface LfsInitPreview {
  skipHooks: boolean;
  configScopeDescription: string;
  configFilePath: string | null;
  existingFilterSummary: string[];
  effectiveHooksDir: string | null;
  prePushHookPath: string | null;
  hookState: LfsHookState;
  affectsSharedWorktrees: boolean;
  sharedHooksDir: boolean;
  allowed: boolean;
  blockReason: string | null;
  warnings: string[];
  manualInstructions: string | null;
  commandPreview: string;
}

export interface LfsInitResult {
  ok: boolean;
  partialConfigWritten: boolean;
  hookSkipped: boolean;
  message: string;
  manualInstructions: string | null;
  warnings: string[];
  environment: LfsEnvironment;
}

export type LfsPointerStatus =
  | "valid"
  | "corruptOrNonStandard"
  | "notAPointer"
  | "tooLargeToConfirm";

export interface LfsPointerExtension {
  key: string;
  sortOrder: number;
  name: string;
  oidType: string;
  oid: string;
}

export interface LfsPointer {
  version: string;
  oidType: string;
  oid: string;
  size: number;
  extensions: LfsPointerExtension[];
  raw: string;
  canonical: boolean;
  lineEnding: string;
}

export type LfsRuleSource =
  | "rootGitattributes"
  | "subdirGitattributes"
  | "infoAttributes"
  | "globalAttributes"
  | "systemAttributes";

export interface LfsTrackingRule {
  pattern: string;
  rawPattern: string;
  lineNumber: number;
  source: LfsRuleSource;
  sourcePath: string;
  attributes: string[];
  filter: string | null;
  diff: string | null;
  merge: string | null;
  text: string | null;
  lockable: boolean;
  isExcluded: boolean;
  editable: boolean;
  readOnlyReason: string | null;
  parseError: string | null;
}

export interface LfsRulesSnapshot {
  rules: LfsTrackingRule[];
  rootAttributesHash: string | null;
  rootAttributesExists: boolean;
  rootAttributesStaged: boolean;
  rootAttributesUnstaged: boolean;
  rootAttributesConflicted: boolean;
  rootAttributesCorrupt: boolean;
  rootAttributesSymlink: boolean;
  warnings: string[];
}

export type LfsRuleAction = "track" | "untrack";

export interface LfsRulePreview {
  action: LfsRuleAction;
  inputPattern: string;
  effectivePattern: string;
  literal: boolean;
  lockable: boolean;
  valid: boolean;
  duplicate: boolean;
  errors: string[];
  warnings: string[];
  targetFile: string;
  diffPreview: string;
  affectedTrackedFiles: string[];
  affectedTrackedCount: number;
  otherCoveringRules: string[];
  expectedRootAttributesHash: string | null;
  expectedHeadOid: string | null;
}

export interface LfsRenormalizeFileItem {
  path: string;
  effectiveFilter: string | null;
  isTracked: boolean;
  alreadyPointer: boolean;
  hasStagedChanges: boolean;
  hasUnstagedChanges: boolean;
  hasConflict: boolean;
  worktreeSize: number | null;
  indexOid: string | null;
  eligible: boolean;
  blockReason: string | null;
}

export interface LfsRenormalizePreview {
  files: LfsRenormalizeFileItem[];
  valid: boolean;
  eligibleCount: number;
  blockedCount: number;
  rootAttributesHash: string | null;
  headOid: string | null;
  snapshotId: string;
  warnings: string[];
  errors: string[];
}

export interface LfsRenormalizeFileOutcome {
  path: string;
  beforeOid: string | null;
  afterOid: string | null;
  convertedToPointer: boolean;
  pointerOid: string | null;
  pointerSize: number | null;
  note: string | null;
}

export interface LfsRenormalizeResult {
  ok: boolean;
  convertedCount: number;
  files: LfsRenormalizeFileOutcome[];
  message: string;
  warnings: string[];
}

export type LfsFileStatus =
  | "checkedOut"
  | "pointerOnly"
  | "missingObject"
  | "modified"
  | "deleted"
  | "stagedNew"
  | "untrackedNew"
  | "conflicted"
  | "invalidPointer"
  | "unknown";

export interface LfsFileEntry {
  path: string;
  oid: string | null;
  oidType: string | null;
  size: number | null;
  pointerSize: number | null;
  downloaded: boolean | null;
  checkedOut: boolean;
  worktreeIsPointer: boolean;
  worktreeExists: boolean;
  worktreeSize: number | null;
  isModified: boolean;
  isDeleted: boolean;
  isStagedNew: boolean;
  isUntracked: boolean;
  isConflicted: boolean;
  hasInvalidPointer: boolean;
  status: LfsFileStatus;
  statusReason: string | null;
  canFetch: boolean;
  fetchDisabledReason: string | null;
  canCheckout: boolean;
  checkoutDisabledReason: string | null;
}

export interface LfsFilesSummary {
  files: LfsFileEntry[];
  totalCount: number;
  checkedOutCount: number;
  pointerOnlyCount: number;
  missingCacheCount: number;
  modifiedCount: number;
  deletedCount: number;
  invalidCount: number;
  usedJsonOutput: boolean;
  usedFallbackScan: boolean;
  warnings: string[];
}

export interface LfsLayerState {
  kind: string;
  oid: string | null;
  size: number | null;
  pointerStatus: LfsPointerStatus | null;
  note: string | null;
}

export interface LfsEffectiveAttribute {
  name: string;
  value: string;
}

export interface LfsProxyInfo {
  mode: ProxyMode;
  source: string;
  urlDisplay: string | null;
  endpointDisplay: string | null;
  transport: RemoteTransport | null;
  invalidReason: string | null;
  limitation: string | null;
}

export interface LfsFileDetail {
  entry: LfsFileEntry;
  pointer: LfsPointer | null;
  rawPointer: string | null;
  pointerError: string | null;
  headState: LfsLayerState;
  indexState: LfsLayerState;
  worktreeState: LfsLayerState;
  effectiveAttributes: LfsEffectiveAttribute[];
  localCachePresent: boolean;
  localCacheSize: number | null;
  endpointDisplay: string | null;
  proxyInfo: LfsProxyInfo;
  warnings: string[];
  snapshotId: string;
}

export type LfsTransferStage =
  | "preparing"
  | "fetching"
  | "checkingOut"
  | "verifying"
  | "completed"
  | "failed"
  | "cancelled";

export interface LfsProgress {
  taskId: string;
  stage: LfsTransferStage;
  message: string;
  filesDone: number | null;
  filesTotal: number | null;
  bytesDone: number | null;
  bytesTotal: number | null;
  speedBytesPerSec: number | null;
  percent: number | null;
}

export type LfsCheckoutMode = "localOnly" | "fetchAndCheckout";

export interface LfsPullPreview {
  remote: string;
  reference: string | null;
  endpointDisplay: string | null;
  transport: RemoteTransport;
  proxyInfo: LfsProxyInfo;
  eligiblePaths: string[];
  protectedModifiedPaths: string[];
  protectedDeletedPaths: string[];
  missingCachePaths: string[];
  hasConflicts: boolean;
  operationInProgress: string | null;
  allowed: boolean;
  blockReason: string | null;
  warnings: string[];
  snapshotId: string;
}

export interface LfsFileTransferError {
  path: string;
  reason: string;
}

export interface LfsTransferOutcome {
  succeeded: boolean;
  partial: boolean;
  cancelled: boolean;
  filesRequested: number;
  filesSucceeded: number;
  filesFailed: number;
  filesStillPointer: number;
  filesSkipped: number;
  stillPointerPaths: string[];
  skippedPaths: string[];
  perFileErrors: LfsFileTransferError[];
  warnings: string[];
  message: string;
  errorKind: LfsErrorKind | null;
}

export interface LfsDiffMetadata {
  pointerStatus: LfsPointerStatus;
  previousOid: string | null;
  currentOid: string | null;
  previousSize: number | null;
  currentSize: number | null;
  sizeDelta: number | null;
  previousCached: boolean | null;
  currentCached: boolean | null;
  oidType: string | null;
  isBinaryNonPointer: boolean;
  note: string | null;
}

export interface LfsConflictStageMeta {
  label: string;
  oid: string;
  oidType: string;
  size: number;
  cached: boolean | null;
}

export interface LfsConflictMeta {
  base: LfsConflictStageMeta | null;
  ours: LfsConflictStageMeta | null;
  theirs: LfsConflictStageMeta | null;
}

export type ThemeMode = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";
export type AppLocale = "system" | "en" | "zh-CN";
export type UpdateChannel = "stable" | "prerelease";

export interface AppearanceSettings {
  theme: ThemeMode;
  uiFontFamily: string;
  uiFontSize: number;
  codeFontFamily: string;
  codeFontSize: number;
}

export interface ShortcutSettings {
  bindings: Record<string, string | null>;
  [key: string]: unknown;
}

export interface LanguageSettings {
  locale: AppLocale;
  [key: string]: unknown;
}

export interface GeneralSettings {
  confirmBeforeDiscard: boolean;
  [key: string]: unknown;
}

export interface GitSettings {
  customGitPath: string | null;
  [key: string]: unknown;
}

export interface DiffSettings {
  contextLines: number;
  ignoreWhitespace: boolean;
  wordWrap: boolean;
  [key: string]: unknown;
}

export interface UpdateSettings {
  autoCheck: boolean;
  channel: UpdateChannel;
  skippedVersion: string | null;
  [key: string]: unknown;
}

export interface AppSettings {
  version: number;
  appearance: AppearanceSettings;
  shortcuts?: ShortcutSettings;
  language: LanguageSettings;
  general: GeneralSettings;
  git: GitSettings;
  diff: DiffSettings;
  updates: UpdateSettings;
  [key: string]: unknown;
}

export interface AppSettingsState {
  settings: AppSettings;
  revision: number;
  lastClientSeq: number;
  canSave: boolean;
  saveDisabledReason: string | null;
  notice: string | null;
  systemTheme?: ResolvedTheme | null;
}

export interface WindowThemeSyncResult {
  systemTheme: ResolvedTheme | null;
}

export interface WindowChromeInfo {
  platform: string;
  customTitlebar: boolean;
}

export interface LogFileInfo {
  name: string;
  sizeBytes: number;
  modifiedMs: number | null;
}

export interface LfsDiagnosticStatus {
  installed: boolean;
  supported: boolean;
  versionRaw: string | null;
  diagnostic: string | null;
}

export interface DiagnosticsInfo {
  appVersion: string;
  os: string;
  arch: string;
  osFamily: string;
  gitEnv: GitEnvironment | null;
  gitError: string | null;
  lfsStatus: LfsDiagnosticStatus;
  configDir: string | null;
  logDir: string | null;
  loggingActive: boolean;
  logFiles: LogFileInfo[];
  openRepoCount: number;
  commandLogCount: number;
}

export interface ExportDiagnosticBundleResult {
  path: string;
  sizeBytes: number;
  includedLogFile: string | null;
  logTailTruncated: boolean;
  commandLogEntries: number;
}

export interface UpdaterConfigStatus {
  configured: boolean;
  currentVersion: string;
  channel: UpdateChannel;
  autoCheck: boolean;
  skippedVersion: string | null;
  endpointsConfigured: boolean;
  pubkeyConfigured: boolean;
  endpoints: string[];
  unconfiguredReason: string | null;
}

export type UpdateCheckStatus =
  | "unconfigured"
  | "upToDate"
  | "available"
  | "error";

export interface UpdateSelection {
  checkId: string;
  channel: UpdateChannel;
  version: string;
}

export interface AvailableUpdateInfo {
  checkId: string | null;
  version: string;
  currentVersion: string;
  date: string | null;
  notes: string | null;
  channel: UpdateChannel;
  isPrerelease: boolean;
  skipped: boolean;
}

export interface UpdateCheckResult {
  status: UpdateCheckStatus;
  currentVersion: string;
  channel: UpdateChannel;
  available: AvailableUpdateInfo | null;
  message: string | null;
  checkedAtMs: number;
}

export type UpdateProgressEvent =
  | { event: "started"; version: string; contentLength: number | null }
  | {
      event: "progress";
      chunkLength: number;
      downloadedBytes: number;
      contentLength: number | null;
    }
  | { event: "finished"; version: string; downloadedBytes: number }
  | { event: "installing"; version: string };

export interface UpdateInstallResult {
  version: string;
  installed: boolean;
  restartRequired: boolean;
  message: string;
}
