import { t, type TranslateFn } from "@/i18n";
import { isOidLike } from "@/lib/workspaceModel";
import type {
  PersistedBlameTrailRecord,
  PersistedHistoryWorkspace,
  BlameCommit,
  BlameLine,
  BlameOptions,
  BlameOriginGroup,
  BlameResult,
  CommitFileChange,
  DiffViewMode,
  FileChangeKind,
  FileHistoryEntry,
  FileHistoryPage,
  HistoricalFileContent,
  HistoricalFileDiffResult,
  PreviousBlameRequest,
  RevisionFileRef,
  StatusEntry,
} from "@/lib/types";

export type HistoryTab = "changes" | "file" | "blame";
export type ChangesSection = "staged" | "unstaged" | "untracked";

export interface HistoryStart {
  kind: "head" | "commit";
  oid: string;
}

export interface HistorySourceContext {
  repoId: string;
  view: "graph" | "changes";
  selectedCommitOid: string | null;
  selectedFile: string | null;
  diffViewMode: DiffViewMode;
}

export type BlameTarget =
  | { mode: "commit"; oid: string; path: string }
  | { mode: "worktree"; path: string };

export interface BlameTrailEntry {
  target: BlameTarget;
  selectedLine: number | null;
  scrollTop: number;
  label: string;
}

export interface HistoryEntryOverride {
  oid: string;
  path: string;
  oldPath: string | null;
  parentIndex: number | null;
}

export interface HistoryWorkspace {
  id: string;
  repoId: string;
  source: HistorySourceContext;
  displayPath: string;
  historyPath: string;
  start: HistoryStart;
  fromHead: boolean;
  worktreeDirty: boolean;
  renameNotice: string | null;
  selectedEntryOid: string | null;
  selectedEntryPath: string | null;
  activeTab: HistoryTab;
  sessionId: string | null;
  historyScrollTop: number;
  diffParentIndex: number | null;
  changesForceLarge: boolean;
  changesOverride: HistoryEntryOverride | null;
  fileForceLarge: boolean;
  fileOverride: { oid: string; path: string } | null;
  blameTarget: BlameTarget | null;
  blameTrail: BlameTrailEntry[];
  blameOptions: BlameOptions;
  blameForceLarge: boolean;
  blameSelectedLine: number | null;
  blameNotice: string | null;
  blameScrollTop: number;
  blameLineScrollRequest: { line: number; seq: number } | null;
}

export interface OpenHistoryInput {
  repoId: string;
  source: HistorySourceContext;
  displayPath: string;
  historyPath: string;
  start: HistoryStart;
  fromHead: boolean;
  worktreeDirty: boolean;
  renameNotice: string | null;
  initialTab: HistoryTab;
  initialBlameTarget?: BlameTarget | null;
}

let workspaceCounter = 0;

export function nextWorkspaceId(): string {
  workspaceCounter += 1;
  return `history-${Date.now()}-${workspaceCounter}`;
}

export const DEFAULT_BLAME_OPTIONS: BlameOptions = {
  ignoreWhitespace: false,
  detectMoved: false,
  detectCopied: false,
};

export function createHistoryWorkspace(input: OpenHistoryInput): HistoryWorkspace {
  return {
    id: nextWorkspaceId(),
    repoId: input.repoId,
    source: input.source,
    displayPath: input.displayPath,
    historyPath: input.historyPath,
    start: input.start,
    fromHead: input.fromHead,
    worktreeDirty: input.worktreeDirty,
    renameNotice: input.renameNotice,
    selectedEntryOid: null,
    selectedEntryPath: null,
    activeTab: input.initialTab,
    sessionId: null,
    historyScrollTop: 0,
    diffParentIndex: null,
    changesForceLarge: false,
    changesOverride: null,
    fileForceLarge: false,
    fileOverride: null,
    blameTarget: input.initialBlameTarget ?? null,
    blameTrail: [],
    blameOptions: { ...DEFAULT_BLAME_OPTIONS },
    blameForceLarge: false,
    blameSelectedLine: null,
    blameNotice: null,
    blameScrollTop: 0,
    blameLineScrollRequest: null,
  };
}

export interface HistoryAccess {
  enabled: boolean;
  reason: string | null;
  queryPath: string | null;
  displayPath: string;
  renameNotice: string | null;
  worktreeDirty: boolean;
}

export function resolveChangesHistoryAccess(
  entry: Pick<StatusEntry, "path" | "origPath" | "indexStatus" | "worktreeStatus">,
  section: ChangesSection,
  hasHead: boolean,
  translate: TranslateFn = t,
): HistoryAccess {
  const base: HistoryAccess = {
    enabled: false,
    reason: null,
    queryPath: null,
    displayPath: entry.path,
    renameNotice: null,
    worktreeDirty: section !== "staged" || entry.indexStatus !== "unmodified",
  };
  if (!hasHead) {
    return { ...base, reason: translate("history.access.noCommits") };
  }
  if (section === "untracked" || entry.indexStatus === "untracked") {
    return { ...base, reason: translate("history.access.untrackedNoHistory") };
  }
  if (section === "staged") {
    if (entry.indexStatus === "added" && !entry.origPath) {
      return { ...base, reason: translate("history.access.newlyStagedNoHistory") };
    }
    if (entry.origPath) {
      return {
        ...base,
        enabled: true,
        queryPath: entry.origPath,
        renameNotice: translate("history.access.trackingRenamedStaged", {
          origPath: entry.origPath,
          path: entry.path,
        }),
      };
    }
    if (entry.indexStatus === "deleted") {
      return {
        ...base,
        enabled: true,
        queryPath: entry.path,
        renameNotice: translate("history.access.deletedInIndex"),
      };
    }
    return { ...base, enabled: true, queryPath: entry.path };
  }
  if (entry.indexStatus === "added" && !entry.origPath) {
    return { ...base, reason: translate("history.access.newNoHistory") };
  }
  if (entry.origPath) {
    return {
      ...base,
      enabled: true,
      queryPath: entry.origPath,
      renameNotice: translate("history.access.trackingRenamedWorktree", {
        origPath: entry.origPath,
        path: entry.path,
      }),
    };
  }
  if (entry.worktreeStatus === "deleted") {
    return {
      ...base,
      enabled: true,
      queryPath: entry.path,
      renameNotice: translate("history.access.deletedInWorktree"),
    };
  }
  return { ...base, enabled: true, queryPath: entry.path };
}

export function resolveChangesBlameAccess(
  entry: Pick<StatusEntry, "path" | "origPath" | "indexStatus" | "worktreeStatus">,
  section: ChangesSection,
  hasHead: boolean,
  translate: TranslateFn = t,
): { enabled: boolean; reason: string | null; worktreePath: string; historyPath: string } {
  const base = { enabled: false, reason: null as string | null, worktreePath: entry.path, historyPath: entry.origPath ?? entry.path };
  if (!hasHead) {
    return { ...base, reason: translate("history.access.noCommits") };
  }
  if (section === "untracked" || entry.indexStatus === "untracked") {
    return { ...base, reason: translate("history.access.untrackedNoBlame") };
  }
  if (entry.indexStatus === "added" && !entry.origPath) {
    return { ...base, reason: translate("history.access.uncommittedNoBlame") };
  }
  if (entry.origPath) {
    return {
      ...base,
      enabled: true,
      reason: null,
      worktreePath: entry.path,
      historyPath: entry.origPath,
    };
  }
  return { ...base, enabled: true, reason: null };
}

export function resolveCommitHistoryAccess(
  file: Pick<CommitFileChange, "path" | "origPath" | "status">,
  _commitOid: string,
  translate: TranslateFn = t,
): HistoryAccess {
  return {
    enabled: true,
    reason: null,
    queryPath: file.path,
    displayPath: file.path,
    renameNotice: file.origPath
      ? translate("history.access.pathAtCommit", {
          origPath: file.origPath,
          path: file.path,
        })
      : null,
    worktreeDirty: false,
  };
}

export function resolveCommitBlameAccess(
  file: Pick<CommitFileChange, "path" | "status">,
  translate: TranslateFn = t,
): { enabled: boolean; reason: string | null } {
  if (file.status === "deleted") {
    return {
      enabled: false,
      reason: translate("history.access.deletedCommitBlame"),
    };
  }
  return { enabled: true, reason: null };
}

export function historyEntryKey(entry: Pick<FileHistoryEntry, "oid" | "path">): string {
  return `${entry.oid}:${entry.path}`;
}

export function historyEntryPathLabel(
  entry: Pick<FileHistoryEntry, "path" | "origPath">,
): string {
  return entry.origPath && entry.origPath !== entry.path
    ? `${entry.origPath} → ${entry.path}`
    : entry.path;
}

export function historyEntryMatches(
  entry: Pick<FileHistoryEntry, "oid" | "path">,
  oid: string | null,
  path: string | null,
): boolean {
  return Boolean(oid && path && entry.oid === oid && entry.path === path);
}

export function mergeHistoryPages(pages: readonly FileHistoryPage[]): FileHistoryEntry[] {
  const entries: FileHistoryEntry[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    for (const entry of page.entries) {
      const key = historyEntryKey(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(entry);
    }
  }
  return entries;
}

export function fileHistoryQueryKey(
  repoId: string,
  workspaceId: string,
  start: HistoryStart,
  path: string,
) {
  return ["repo", repoId, "fileHistory", start.kind, start.oid, path, workspaceId] as const;
}

export function blameOptionsKey(options: BlameOptions): string {
  return `${options.ignoreWhitespace ? 1 : 0}${options.detectMoved ? 1 : 0}${options.detectCopied ? 1 : 0}`;
}

export function blameQueryKey(
  repoId: string,
  target: BlameTarget,
  options: BlameOptions,
  forceLarge: boolean,
  worktreeHeadOid: string | null,
) {
  const optionsKey = blameOptionsKey(options);
  if (target.mode === "worktree") {
    return [
      "repo",
      repoId,
      "worktreeBlame",
      worktreeHeadOid ?? "unborn",
      target.path,
      optionsKey,
      forceLarge,
    ] as const;
  }
  return [
    "repo",
    repoId,
    "blame",
    target.oid,
    target.path,
    optionsKey,
    forceLarge,
  ] as const;
}

export function historicalFileQueryKey(
  repoId: string,
  oid: string,
  path: string,
  forceLarge: boolean,
) {
  return ["repo", repoId, "historicalFile", oid, path, forceLarge] as const;
}

export function historicalDiffQueryKey(
  repoId: string,
  request: {
    oid: string;
    path: string;
    oldPath: string | null;
    parentIndex: number | null;
    forceLarge: boolean;
  },
) {
  return [
    "repo",
    repoId,
    "historicalDiff",
    request.oid,
    request.path,
    request.oldPath ?? "",
    request.parentIndex ?? 0,
    request.forceLarge,
  ] as const;
}

export function formatBlameDate(epochSeconds: number): string {
  if (!epochSeconds) return "";
  const date = new Date(epochSeconds * 1000);
  if (Number.isNaN(date.getTime())) return "";
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatBlameDateTime(epochSeconds: number): string {
  if (!epochSeconds) return "";
  const date = new Date(epochSeconds * 1000);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
}

export function formatBlameAuthor(
  commit: BlameCommit | null,
  translate: TranslateFn = t,
): string {
  if (!commit) return "";
  return commit.authorName || translate("blame.unknownAuthor");
}

export function formatBlameCommitLabel(
  commit: BlameCommit | null,
  translate: TranslateFn = t,
): string {
  if (!commit) return translate("blame.uncommittedCommitLabel");
  return commit.shortOid || commit.oid.slice(0, 7);
}

export interface BlameRow {
  index: number;
  line: BlameLine;
  origin: BlameOriginGroup | null;
  commit: BlameCommit | null;
  commitKey: string;
  authorLabel: string;
  dateLabel: string;
  commitLabel: string;
  isGroupStart: boolean;
  isGroupEnd: boolean;
  isOriginGroupStart: boolean;
  uncommitted: boolean;
}

export function buildBlameRows(
  result: Pick<BlameResult, "lines" | "groups" | "commits">,
  translate: TranslateFn = t,
): BlameRow[] {
  const dates = result.commits.map((commit) => formatBlameDate(commit.authorTime));
  const rows: BlameRow[] = result.lines.map((line, index) => {
    const origin = result.groups[line.groupIndex] ?? null;
    const commit =
      origin && origin.commitIndex !== null
        ? (result.commits[origin.commitIndex] ?? null)
        : null;
    const commitKey = commit?.oid ?? (origin && origin.commitIndex === null ? "uncommitted" : "unknown");
    return {
      index,
      line,
      origin,
      commit,
      commitKey,
      authorLabel: formatBlameAuthor(commit, translate),
      dateLabel: origin?.commitIndex != null ? dates[origin.commitIndex] ?? "" : "",
      commitLabel: formatBlameCommitLabel(commit, translate),
      isGroupStart: false,
      isGroupEnd: false,
      isOriginGroupStart: false,
      uncommitted: !commit,
    };
  });
  for (let i = 0; i < rows.length; i++) {
    const prev = rows[i - 1];
    const next = rows[i + 1];
    rows[i].isGroupStart = !prev || prev.commitKey !== rows[i].commitKey;
    rows[i].isGroupEnd = !next || next.commitKey !== rows[i].commitKey;
    rows[i].isOriginGroupStart =
      !prev || prev.line.groupIndex !== rows[i].line.groupIndex;
  }
  return rows;
}

export function sameBlameCommit(left: string | null, right: string | null): boolean {
  return Boolean(left && right && left === right);
}

export function isUncommittedRow(row: Pick<BlameRow, "uncommitted">): boolean {
  return row.uncommitted;
}

const ZERO_OID = /^0+$/;

export interface PreviousBlameAvailability {
  enabled: boolean;
  reason: string | null;
}

export function previousBlameAvailability(
  row: Pick<BlameRow, "origin">,
  translate: TranslateFn = t,
): PreviousBlameAvailability {
  if (!row.origin || row.origin.commitIndex === null) {
    return {
      enabled: false,
      reason: translate("blame.prev.uncommitted"),
    };
  }
  if (row.origin.boundary) {
    return {
      enabled: false,
      reason: translate("blame.prev.boundary"),
    };
  }
  if (!row.origin.previous || ZERO_OID.test(row.origin.previous.oid)) {
    return {
      enabled: false,
      reason: translate("blame.prev.noPrevious"),
    };
  }
  return { enabled: true, reason: null };
}

export function buildPreviousBlameRequest(row: BlameRow): PreviousBlameRequest | null {
  if (!previousBlameAvailability(row).enabled) return null;
  if (!row.commit || !row.origin?.previous) return null;
  return {
    commitOid: row.commit.oid,
    previousOid: row.origin.previous.oid,
    path: row.origin.path,
    previousPath: row.origin.previous.path,
    originalLineNo: row.line.originalLineNo,
  };
}

export function formatBytes(
  bytes: number | null | undefined,
  translate: TranslateFn = t,
): string {
  if (bytes === null || bytes === undefined) return translate("history.unknownSize");
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function formatRevisionLabel(fallback: RevisionFileRef | null): string {
  if (!fallback) return "";
  return `${fallback.label} ${fallback.shortOid} (${fallback.path})`;
}

export interface BlameStatusView {
  showLines: boolean;
  title: string;
  message: string;
  showForceLarge: boolean;
  fallback: RevisionFileRef | null;
}

export function describeBlameStatus(
  result: BlameResult,
  translate: TranslateFn = t,
): BlameStatusView {
  const fallback = result.fallback;
  switch (result.status) {
    case "ok":
      return { showLines: true, title: "", message: "", showForceLarge: false, fallback: null };
    case "largeFile":
      return {
        showLines: false,
        title: translate("blame.status.largeTitle"),
        message:
          result.reason ??
          (result.lineCount !== null
            ? translate("blame.status.largeFileLinesMessage", {
                size: formatBytes(result.sizeBytes, translate),
                lines: result.lineCount.toLocaleString(),
              })
            : translate("blame.status.largeFileMessage", {
                size: formatBytes(result.sizeBytes, translate),
              })),
        showForceLarge: result.canForceLarge,
        fallback,
      };
    case "outputTooLarge":
      return {
        showLines: false,
        title: translate("blame.status.outputTooLargeTitle"),
        message: result.reason ?? translate("blame.status.outputTooLargeMessage"),
        showForceLarge: false,
        fallback,
      };
    case "binary":
      return {
        showLines: false,
        title: translate("blame.status.binaryTitle"),
        message: result.reason ?? translate("blame.status.binaryMessage"),
        showForceLarge: false,
        fallback,
      };
    case "nonUtf8":
      return {
        showLines: false,
        title: translate("blame.status.nonUtf8Title"),
        message: result.reason ?? translate("blame.status.nonUtf8Message"),
        showForceLarge: false,
        fallback,
      };
    case "unsupportedFile":
      return {
        showLines: false,
        title: translate("blame.status.unsupportedTitle"),
        message: result.reason ?? translate("blame.status.unsupportedMessage"),
        showForceLarge: false,
        fallback,
      };
    case "fileMissing":
      return {
        showLines: false,
        title: translate("blame.status.fileMissingTitle"),
        message: result.reason ?? translate("blame.status.fileMissingMessage"),
        showForceLarge: false,
        fallback,
      };
    case "worktreeMissing":
      return {
        showLines: false,
        title: translate("blame.status.worktreeMissingTitle"),
        message: result.reason ?? translate("blame.status.worktreeMissingMessage"),
        showForceLarge: false,
        fallback,
      };
  }
}

export interface HistoricalFileStatusView {
  showText: boolean;
  showSymlink: boolean;
  title: string;
  message: string;
  showForceLarge: boolean;
  fallback: RevisionFileRef | null;
}

export function describeHistoricalFile(
  content: HistoricalFileContent,
  translate: TranslateFn = t,
): HistoricalFileStatusView {
  const fallback = content.fallback;
  if (content.kind === "text" && content.content !== null) {
    return {
      showText: true,
      showSymlink: false,
      title: "",
      message: content.isLfsPointer
        ? translate("history.file.lfsPointerMessage")
        : content.isLarge
          ? translate("history.file.largeLoadedMessage", {
              size: formatBytes(content.sizeBytes, translate),
              lines: content.lineCount ?? "?",
            })
          : "",
      showForceLarge: false,
      fallback: null,
    };
  }
  if (content.isLarge && content.canForceLarge) {
    return {
      showText: false,
      showSymlink: false,
      title: translate("history.file.largeTitle"),
      message: content.reason ?? translate("history.file.largeDefaultMessage"),
      showForceLarge: true,
      fallback: null,
    };
  }
  switch (content.kind) {
    case "binary":
      return {
        showText: false,
        showSymlink: false,
        title: translate("history.file.binaryTitle"),
        message: content.reason ?? translate("history.file.binaryDefaultMessage"),
        showForceLarge: false,
        fallback: null,
      };
    case "nonUtf8":
      return {
        showText: false,
        showSymlink: false,
        title: translate("history.file.nonUtf8Title"),
        message: content.reason ?? translate("history.file.nonUtf8DefaultMessage"),
        showForceLarge: false,
        fallback: null,
      };
    case "symlink":
      return {
        showText: false,
        showSymlink: content.content !== null,
        title: translate("history.file.symlink"),
        message: content.reason ?? translate("history.file.symlinkDefaultMessage"),
        showForceLarge: false,
        fallback: null,
      };
    case "gitlink":
      return {
        showText: false,
        showSymlink: false,
        title: translate("history.file.gitlinkTitle"),
        message: content.reason ?? translate("history.file.gitlinkDefaultMessage"),
        showForceLarge: false,
        fallback: null,
      };
    case "missing":
      return {
        showText: false,
        showSymlink: false,
        title: translate("history.file.missingTitle"),
        message:
          content.reason ??
          (content.fallback
            ? translate("history.file.missingDeletedMessage")
            : translate("history.file.missingDefaultMessage")),
        showForceLarge: false,
        fallback,
      };
    case "directory":
      return {
        showText: false,
        showSymlink: false,
        title: translate("history.file.directoryTitle"),
        message: content.reason ?? translate("history.file.directoryDefaultMessage"),
        showForceLarge: false,
        fallback: null,
      };
    case "tooLarge":
      return {
        showText: false,
        showSymlink: false,
        title: translate("history.file.tooLargeTitle"),
        message: content.reason ?? translate("history.file.tooLargeDefaultMessage"),
        showForceLarge: false,
        fallback: null,
      };
    default:
      return {
        showText: false,
        showSymlink: false,
        title: translate("history.file.unavailableTitle"),
        message: content.reason ?? translate("history.file.unavailableDefaultMessage"),
        showForceLarge: content.canForceLarge,
        fallback,
      };
  }
}

export function describeDiffComparison(
  result: HistoricalFileDiffResult,
  translate: TranslateFn = t,
): string {
  if (!result.baseOid) {
    return translate("history.diff.rootCommit");
  }
  const base = result.baseShortOid ?? result.baseOid.slice(0, 7);
  const parentLabel =
    result.isMerge && result.parentIndex
      ? translate("history.diff.parentMerge", {
          index: result.parentIndex,
          sha: base,
        })
      : translate("history.diff.parentSingle", { sha: base });
  return result.baseSubject ? `${parentLabel} · ${result.baseSubject}` : parentLabel;
}

export function historyEntryStatusLabel(
  status: FileChangeKind,
  translate: TranslateFn = t,
): string {
  switch (status) {
    case "added":
      return translate("gitStatus.file.added");
    case "deleted":
      return translate("gitStatus.file.deleted");
    case "renamed":
      return translate("gitStatus.file.renamed");
    case "copied":
      return translate("gitStatus.file.copied");
    case "typeChanged":
      return translate("gitStatus.file.typeChanged");
    case "modified":
      return translate("gitStatus.file.modified");
    default:
      return translate("history.status.changed");
  }
}

export interface AsyncToken {
  seq: number;
  repoId: string;
  key: string;
}

export function shouldApplyAsyncResult(
  token: AsyncToken,
  latest: AsyncToken,
): boolean {
  return (
    token.seq === latest.seq &&
    token.repoId === latest.repoId &&
    token.key === latest.key
  );
}

export function blameTargetKey(target: BlameTarget | null): string {
  if (!target) return "none";
  return target.mode === "worktree"
    ? `worktree:${target.path}`
    : `commit:${target.oid}:${target.path}`;
}

export interface BlameRowPalette {
  background: string;
  metaBackground: string;
  stripe: string;
  ring: string;
}

const BLAME_PALETTES: readonly BlameRowPalette[] = [
  {
    background: "var(--tine-blame-0-bg)",
    metaBackground: "var(--tine-blame-0-meta)",
    stripe: "var(--tine-blame-0-stripe)",
    ring: "var(--tine-blame-0-ring)",
  },
  {
    background: "var(--tine-blame-1-bg)",
    metaBackground: "var(--tine-blame-1-meta)",
    stripe: "var(--tine-blame-1-stripe)",
    ring: "var(--tine-blame-1-ring)",
  },
  {
    background: "var(--tine-blame-2-bg)",
    metaBackground: "var(--tine-blame-2-meta)",
    stripe: "var(--tine-blame-2-stripe)",
    ring: "var(--tine-blame-2-ring)",
  },
  {
    background: "var(--tine-blame-3-bg)",
    metaBackground: "var(--tine-blame-3-meta)",
    stripe: "var(--tine-blame-3-stripe)",
    ring: "var(--tine-blame-3-ring)",
  },
  {
    background: "var(--tine-blame-4-bg)",
    metaBackground: "var(--tine-blame-4-meta)",
    stripe: "var(--tine-blame-4-stripe)",
    ring: "var(--tine-blame-4-ring)",
  },
  {
    background: "var(--tine-blame-5-bg)",
    metaBackground: "var(--tine-blame-5-meta)",
    stripe: "var(--tine-blame-5-stripe)",
    ring: "var(--tine-blame-5-ring)",
  },
  {
    background: "var(--tine-blame-6-bg)",
    metaBackground: "var(--tine-blame-6-meta)",
    stripe: "var(--tine-blame-6-stripe)",
    ring: "var(--tine-blame-6-ring)",
  },
  {
    background: "var(--tine-blame-7-bg)",
    metaBackground: "var(--tine-blame-7-meta)",
    stripe: "var(--tine-blame-7-stripe)",
    ring: "var(--tine-blame-7-ring)",
  },
];

const UNCOMMITTED_PALETTE: BlameRowPalette = {
  background: "var(--tine-blame-uncommitted-bg)",
  metaBackground: "var(--tine-blame-uncommitted-meta)",
  stripe: "var(--tine-blame-uncommitted-stripe)",
  ring: "var(--tine-blame-uncommitted-ring)",
};

export function blameCommitColor(commitKey: string): number {
  if (commitKey === "uncommitted") return -1;
  let hash = 0x811c9dc5;
  for (let i = 0; i < commitKey.length; i++) {
    hash ^= commitKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % BLAME_PALETTES.length;
}

export function blameRowPalette(commitKey: string): BlameRowPalette {
  const index = blameCommitColor(commitKey);
  return index < 0 ? UNCOMMITTED_PALETTE : BLAME_PALETTES[index];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cleanOid(value: unknown): string | null {
  return isOidLike(value) ? value.trim().toLowerCase() : null;
}

function cleanNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.min(1_000_000_000, value)
    : null;
}

function sanitizeBlameTrail(raw: unknown): PersistedBlameTrailRecord[] {
  if (!Array.isArray(raw)) return [];
  const trail: PersistedBlameTrailRecord[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const targetMode =
      entry.targetMode === "commit" || entry.targetMode === "worktree"
        ? entry.targetMode
        : null;
    const targetPath = cleanPath(entry.targetPath);
    if (!targetMode || !targetPath) continue;
    const targetOid = cleanOid(entry.targetOid);
    if (targetMode === "commit" && !targetOid) continue;
    const selectedLine =
      typeof entry.selectedLine === "number" &&
      Number.isFinite(entry.selectedLine) &&
      entry.selectedLine >= 0
        ? Math.floor(entry.selectedLine)
        : null;
    trail.push({
      targetMode,
      targetOid: targetMode === "commit" ? targetOid : null,
      targetPath,
      selectedLine,
      scrollTop: cleanNonNegative(entry.scrollTop),
      label:
        typeof entry.label === "string" && entry.label.trim()
          ? entry.label.trim().slice(0, 256)
          : null,
    });
  }
  return trail.slice(-20);
}

export function normalizePersistedHistory(
  raw: unknown,
): PersistedHistoryWorkspace | null {
  if (!isRecord(raw)) return null;
  const displayPath = cleanPath(raw.displayPath);
  const historyPath = cleanPath(raw.historyPath);
  const startKind =
    raw.startKind === "head" || raw.startKind === "commit"
      ? raw.startKind
      : null;
  const startOid = cleanOid(raw.startOid);
  if (!displayPath || !historyPath || !startKind || !startOid) return null;
  const sourceView =
    raw.sourceView === "graph" || raw.sourceView === "changes"
      ? raw.sourceView
      : "graph";
  const sourceDiffViewMode =
    raw.sourceDiffViewMode === "split" ? "split" : "unified";
  const activeTab =
    raw.activeTab === "file" || raw.activeTab === "blame"
      ? raw.activeTab
      : "changes";
  const blameTargetMode =
    raw.blameTargetMode === "commit" || raw.blameTargetMode === "worktree"
      ? raw.blameTargetMode
      : null;
  const blameTargetPath = cleanPath(raw.blameTargetPath);
  const blameTargetOid = cleanOid(raw.blameTargetOid);
  const blameTargetValid =
    blameTargetMode === "worktree"
      ? Boolean(blameTargetPath)
      : blameTargetMode === "commit"
        ? Boolean(blameTargetPath && blameTargetOid)
        : false;
  const diffParentIndex =
    typeof raw.diffParentIndex === "number" &&
    Number.isInteger(raw.diffParentIndex) &&
    raw.diffParentIndex > 0 &&
    raw.diffParentIndex <= 64
      ? raw.diffParentIndex
      : null;
  const blameSelectedLine =
    typeof raw.blameSelectedLine === "number" &&
    Number.isFinite(raw.blameSelectedLine) &&
    raw.blameSelectedLine >= 0
      ? Math.floor(raw.blameSelectedLine)
      : null;
  return {
    id:
      typeof raw.id === "string" && raw.id.trim()
        ? raw.id.trim().slice(0, 128)
        : null,
    sourceView,
    sourceSelectedCommitOid: cleanOid(raw.sourceSelectedCommitOid),
    sourceSelectedFile: cleanPath(raw.sourceSelectedFile),
    sourceDiffViewMode,
    displayPath,
    historyPath,
    startKind,
    startOid,
    fromHead: Boolean(raw.fromHead),
    worktreeDirty: Boolean(raw.worktreeDirty),
    renameNotice:
      typeof raw.renameNotice === "string" && raw.renameNotice.trim()
        ? raw.renameNotice.trim().slice(0, 512)
        : null,
    selectedEntryOid: cleanOid(raw.selectedEntryOid),
    selectedEntryPath: cleanPath(raw.selectedEntryPath),
    activeTab,
    diffParentIndex,
    historyScrollTop: cleanNonNegative(raw.historyScrollTop),
    blameTargetMode: blameTargetValid ? blameTargetMode : null,
    blameTargetOid: blameTargetValid ? blameTargetOid : null,
    blameTargetPath: blameTargetValid ? blameTargetPath : null,
    blameOptionsIgnoreWhitespace: Boolean(raw.blameOptionsIgnoreWhitespace),
    blameOptionsDetectMoved: Boolean(raw.blameOptionsDetectMoved),
    blameOptionsDetectCopied: Boolean(raw.blameOptionsDetectCopied),
    blameSelectedLine,
    blameScrollTop: cleanNonNegative(raw.blameScrollTop),
    blameTrail: sanitizeBlameTrail(raw.blameTrail),
  };
}

export function serializeHistoryWorkspace(
  workspace: HistoryWorkspace,
): PersistedHistoryWorkspace {
  const trail: PersistedBlameTrailRecord[] = workspace.blameTrail
    .slice(-20)
    .map((entry) => ({
      targetMode: entry.target.mode,
      targetOid: entry.target.mode === "commit" ? entry.target.oid : null,
      targetPath: entry.target.path,
      selectedLine: entry.selectedLine,
      scrollTop: entry.scrollTop,
      label: entry.label,
    }));
  return {
    sourceView: workspace.source.view,
    sourceSelectedCommitOid: workspace.source.selectedCommitOid,
    sourceSelectedFile: workspace.source.selectedFile,
    sourceDiffViewMode: workspace.source.diffViewMode,
    displayPath: workspace.displayPath,
    historyPath: workspace.historyPath,
    startKind: workspace.start.kind,
    startOid: workspace.start.oid,
    fromHead: workspace.fromHead,
    worktreeDirty: workspace.worktreeDirty,
    renameNotice: workspace.renameNotice,
    selectedEntryOid: workspace.selectedEntryOid,
    selectedEntryPath: workspace.selectedEntryPath,
    activeTab: workspace.activeTab,
    diffParentIndex: workspace.diffParentIndex,
    historyScrollTop: workspace.historyScrollTop,
    blameTargetMode: workspace.blameTarget?.mode ?? null,
    blameTargetOid:
      workspace.blameTarget?.mode === "commit"
        ? workspace.blameTarget.oid
        : null,
    blameTargetPath: workspace.blameTarget?.path ?? null,
    blameOptionsIgnoreWhitespace: workspace.blameOptions.ignoreWhitespace,
    blameOptionsDetectMoved: workspace.blameOptions.detectMoved,
    blameOptionsDetectCopied: workspace.blameOptions.detectCopied,
    blameSelectedLine: workspace.blameSelectedLine,
    blameScrollTop: workspace.blameScrollTop,
    blameTrail: trail,
  };
}

export function restoreHistoryWorkspace(
  raw: unknown,
  repoId: string,
): HistoryWorkspace | null {
  const persisted = normalizePersistedHistory(raw);
  if (!persisted) return null;
  const sourceView = persisted.sourceView ?? "graph";
  const sourceDiffViewMode = persisted.sourceDiffViewMode ?? "unified";
  const startKind = persisted.startKind ?? "commit";
  const startOid = persisted.startOid!;
  const blameTrail: BlameTrailEntry[] = (persisted.blameTrail ?? [])
    .map((entry) => {
      const target: BlameTarget | null =
        entry.targetMode === "commit" && entry.targetOid && entry.targetPath
          ? {
              mode: "commit",
              oid: entry.targetOid,
              path: entry.targetPath,
            }
          : entry.targetMode === "worktree" && entry.targetPath
            ? { mode: "worktree", path: entry.targetPath }
            : null;
      if (!target) return null;
      return {
        target,
        selectedLine: entry.selectedLine ?? null,
        scrollTop: entry.scrollTop ?? 0,
        label: entry.label ?? "",
      };
    })
    .filter((entry): entry is BlameTrailEntry => entry !== null);
  const blameTarget: BlameTarget | null =
    persisted.blameTargetMode === "commit" &&
    persisted.blameTargetOid &&
    persisted.blameTargetPath
      ? {
          mode: "commit",
          oid: persisted.blameTargetOid,
          path: persisted.blameTargetPath,
        }
      : persisted.blameTargetMode === "worktree" && persisted.blameTargetPath
        ? { mode: "worktree", path: persisted.blameTargetPath }
        : null;
  return {
    id: nextWorkspaceId(),
    repoId,
    source: {
      repoId,
      view: sourceView,
      selectedCommitOid: persisted.sourceSelectedCommitOid ?? null,
      selectedFile: persisted.sourceSelectedFile ?? null,
      diffViewMode: sourceDiffViewMode,
    },
    displayPath: persisted.displayPath!,
    historyPath: persisted.historyPath!,
    start: { kind: startKind, oid: startOid },
    fromHead: Boolean(persisted.fromHead),
    worktreeDirty: Boolean(persisted.worktreeDirty),
    renameNotice: persisted.renameNotice ?? null,
    selectedEntryOid: persisted.selectedEntryOid ?? null,
    selectedEntryPath: persisted.selectedEntryPath ?? null,
    activeTab: persisted.activeTab ?? "changes",
    sessionId: null,
    historyScrollTop: persisted.historyScrollTop ?? 0,
    diffParentIndex: persisted.diffParentIndex ?? null,
    changesForceLarge: false,
    changesOverride: null,
    fileForceLarge: false,
    fileOverride: null,
    blameTarget,
    blameTrail,
    blameOptions: {
      ignoreWhitespace: Boolean(persisted.blameOptionsIgnoreWhitespace),
      detectMoved: Boolean(persisted.blameOptionsDetectMoved),
      detectCopied: Boolean(persisted.blameOptionsDetectCopied),
    },
    blameForceLarge: false,
    blameSelectedLine: persisted.blameSelectedLine ?? null,
    blameNotice: null,
    blameScrollTop: persisted.blameScrollTop ?? 0,
    blameLineScrollRequest: null,
  };
}
