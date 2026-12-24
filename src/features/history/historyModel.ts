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
    return { ...base, reason: "The repository has no commits yet." };
  }
  if (section === "untracked" || entry.indexStatus === "untracked") {
    return { ...base, reason: "Untracked files have no committed history." };
  }
  if (section === "staged") {
    if (entry.indexStatus === "added" && !entry.origPath) {
      return { ...base, reason: "This file is newly staged and has no committed history yet." };
    }
    if (entry.origPath) {
      return {
        ...base,
        enabled: true,
        queryPath: entry.origPath,
        renameNotice: `Tracking ${entry.origPath} at HEAD (renamed to ${entry.path})`,
      };
    }
    if (entry.indexStatus === "deleted") {
      return {
        ...base,
        enabled: true,
        queryPath: entry.path,
        renameNotice: "Deleted in the index; showing committed history from HEAD.",
      };
    }
    return { ...base, enabled: true, queryPath: entry.path };
  }
  if (entry.indexStatus === "added" && !entry.origPath) {
    return { ...base, reason: "This file is new and has no committed history yet." };
  }
  if (entry.origPath) {
    return {
      ...base,
      enabled: true,
      queryPath: entry.origPath,
      renameNotice: `Tracking ${entry.origPath} at HEAD (working tree path: ${entry.path})`,
    };
  }
  if (entry.worktreeStatus === "deleted") {
    return {
      ...base,
      enabled: true,
      queryPath: entry.path,
      renameNotice: "Deleted in the working tree; showing committed history from HEAD.",
    };
  }
  return { ...base, enabled: true, queryPath: entry.path };
}

export function resolveChangesBlameAccess(
  entry: Pick<StatusEntry, "path" | "origPath" | "indexStatus" | "worktreeStatus">,
  section: ChangesSection,
  hasHead: boolean,
): { enabled: boolean; reason: string | null; worktreePath: string; historyPath: string } {
  const base = { enabled: false, reason: null as string | null, worktreePath: entry.path, historyPath: entry.origPath ?? entry.path };
  if (!hasHead) {
    return { ...base, reason: "The repository has no commits yet." };
  }
  if (section === "untracked" || entry.indexStatus === "untracked") {
    return { ...base, reason: "Untracked files have no Git history to blame." };
  }
  if (entry.indexStatus === "added" && !entry.origPath) {
    return { ...base, reason: "This file is not committed yet; blame has no history to use." };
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
): HistoryAccess {
  return {
    enabled: true,
    reason: null,
    queryPath: file.path,
    displayPath: file.path,
    renameNotice: file.origPath ? `Path at this commit: ${file.origPath} → ${file.path}` : null,
    worktreeDirty: false,
  };
}

export function resolveCommitBlameAccess(
  file: Pick<CommitFileChange, "path" | "status">,
): { enabled: boolean; reason: string | null } {
  if (file.status === "deleted") {
    return {
      enabled: false,
      reason: "File is deleted in this commit. Open its previous version before blaming.",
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

export function formatBlameAuthor(commit: BlameCommit | null): string {
  if (!commit) return "";
  return commit.authorName || "(unknown author)";
}

export function formatBlameCommitLabel(commit: BlameCommit | null): string {
  if (!commit) return "uncommitted";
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
      authorLabel: formatBlameAuthor(commit),
      dateLabel: origin?.commitIndex != null ? dates[origin.commitIndex] ?? "" : "",
      commitLabel: formatBlameCommitLabel(commit),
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

export function previousBlameAvailability(row: Pick<BlameRow, "origin">): PreviousBlameAvailability {
  if (!row.origin || row.origin.commitIndex === null) {
    return {
      enabled: false,
      reason: "Uncommitted changes do not have a previous committed revision.",
    };
  }
  if (row.origin.boundary) {
    return {
      enabled: false,
      reason: "This line comes from the boundary commit (root or shallow history) and has no previous revision.",
    };
  }
  if (!row.origin.previous || ZERO_OID.test(row.origin.previous.oid)) {
    return {
      enabled: false,
      reason: "Git did not record a previous revision for this line.",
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

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "unknown size";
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

export function describeBlameStatus(result: BlameResult): BlameStatusView {
  const fallback = result.fallback;
  switch (result.status) {
    case "ok":
      return { showLines: true, title: "", message: "", showForceLarge: false, fallback: null };
    case "largeFile":
      return {
        showLines: false,
        title: "Large file protected",
        message:
          result.reason ??
          `File is ${formatBytes(result.sizeBytes)}${result.lineCount !== null ? ` and ${result.lineCount.toLocaleString()} lines` : ""}.`,
        showForceLarge: result.canForceLarge,
        fallback,
      };
    case "outputTooLarge":
      return {
        showLines: false,
        title: "Blame output too large",
        message: result.reason ?? "Blame output exceeded the safety limit.",
        showForceLarge: false,
        fallback,
      };
    case "binary":
      return {
        showLines: false,
        title: "Binary file",
        message: result.reason ?? "Binary files do not support line blame.",
        showForceLarge: false,
        fallback,
      };
    case "nonUtf8":
      return {
        showLines: false,
        title: "Non-UTF-8 file",
        message: result.reason ?? "The file is not valid UTF-8 text.",
        showForceLarge: false,
        fallback,
      };
    case "unsupportedFile":
      return {
        showLines: false,
        title: "File cannot be blamed",
        message: result.reason ?? "This file type does not support line blame.",
        showForceLarge: false,
        fallback,
      };
    case "fileMissing":
      return {
        showLines: false,
        title: "File does not exist in this commit",
        message: result.reason ?? "The file was deleted or never existed in this revision.",
        showForceLarge: false,
        fallback,
      };
    case "worktreeMissing":
      return {
        showLines: false,
        title: "File is missing from the working tree",
        message: result.reason ?? "The working tree file does not exist.",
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

export function describeHistoricalFile(content: HistoricalFileContent): HistoricalFileStatusView {
  const fallback = content.fallback;
  if (content.kind === "text" && content.content !== null) {
    return {
      showText: true,
      showSymlink: false,
      title: "",
      message: content.isLfsPointer
        ? "Git LFS pointer file (the LFS object itself was not fetched)."
        : content.isLarge
          ? `Large file loaded (${formatBytes(content.sizeBytes)}, ${content.lineCount ?? "?"} lines).`
          : "",
      showForceLarge: false,
      fallback: null,
    };
  }
  if (content.isLarge && content.canForceLarge) {
    return {
      showText: false,
      showSymlink: false,
      title: "Large file protected",
      message: content.reason ?? "This file exceeds the default preview limit.",
      showForceLarge: true,
      fallback: null,
    };
  }
  switch (content.kind) {
    case "binary":
      return {
        showText: false,
        showSymlink: false,
        title: "Binary file",
        message: content.reason ?? "Binary preview is unavailable.",
        showForceLarge: false,
        fallback: null,
      };
    case "nonUtf8":
      return {
        showText: false,
        showSymlink: false,
        title: "Non-UTF-8 file",
        message: content.reason ?? "The file is not valid UTF-8 text.",
        showForceLarge: false,
        fallback: null,
      };
    case "symlink":
      return {
        showText: false,
        showSymlink: content.content !== null,
        title: "Symbolic link",
        message: content.reason ?? "The entry is a symbolic link.",
        showForceLarge: false,
        fallback: null,
      };
    case "gitlink":
      return {
        showText: false,
        showSymlink: false,
        title: "Submodule (gitlink)",
        message: content.reason ?? "The entry points to a submodule commit.",
        showForceLarge: false,
        fallback: null,
      };
    case "missing":
      return {
        showText: false,
        showSymlink: false,
        title: "File does not exist in this commit",
        message:
          content.reason ??
          (content.fallback
            ? "The file is missing in this revision (deleted)."
            : "The file does not exist in this revision."),
        showForceLarge: false,
        fallback,
      };
    case "directory":
      return {
        showText: false,
        showSymlink: false,
        title: "Directory",
        message: content.reason ?? "The path refers to a directory.",
        showForceLarge: false,
        fallback: null,
      };
    case "tooLarge":
      return {
        showText: false,
        showSymlink: false,
        title: "File too large",
        message: content.reason ?? "The file exceeds the safety limit.",
        showForceLarge: false,
        fallback: null,
      };
    default:
      return {
        showText: false,
        showSymlink: false,
        title: "Content unavailable",
        message: content.reason ?? "File content could not be loaded.",
        showForceLarge: content.canForceLarge,
        fallback,
      };
  }
}

export function describeDiffComparison(result: HistoricalFileDiffResult): string {
  if (!result.baseOid) {
    return "Root commit (no parent)";
  }
  const base = result.baseShortOid ?? result.baseOid.slice(0, 7);
  const parentLabel = result.isMerge && result.parentIndex
    ? `Parent ${result.parentIndex} ${base}`
    : `Parent ${base}`;
  return result.baseSubject ? `${parentLabel} · ${result.baseSubject}` : parentLabel;
}

export function historyEntryStatusLabel(status: FileChangeKind): string {
  switch (status) {
    case "added":
      return "Added";
    case "deleted":
      return "Deleted";
    case "renamed":
      return "Renamed";
    case "copied":
      return "Copied";
    case "typeChanged":
      return "Type changed";
    case "modified":
      return "Modified";
    default:
      return "Changed";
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
