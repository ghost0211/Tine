import { t, type TranslateFn } from "@/i18n";
import type {
  ConflictBlock,
  ConflictFile,
  ConflictSide,
  LineRange,
  MergeDocument,
} from "@/lib/types";

export type BlockStatus = "unresolved" | "resolved";

export type BlockChoice =
  | "ours"
  | "theirs"
  | "bothOursTheirs"
  | "bothTheirsOurs"
  | "base";

export interface BlockMeta {
  id: string;
  index: number;
  oursText: string;
  theirsText: string;
  baseText: string | null;
  baseRange: LineRange | null;
  oursRange: LineRange;
  theirsRange: LineRange;
  initialFrom: number | null;
  initialTo: number | null;
  initialText: string | null;
  assumedResolved: boolean;
}

export interface ConflictModel {
  blocks: BlockMeta[];
  /** Blocks that have a mapped editable range in resultText. */
  mappedBlockIds: string[];
  totalBlocks: number;
  assumedResolvedCount: number;
  manualMapping: boolean;
}

export interface ConflictProgress {
  total: number;
  mapped: number;
  resolved: number;
  remaining: number;
  assumedResolved: number;
  manualMapping: boolean;
  allResolved: boolean;
}

export function normalizeEditorText(input: string): string {
  return input.includes("\r\n") ? input.replace(/\r\n/g, "\n") : input;
}

export function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

export function offsetForLine(
  starts: readonly number[],
  textLength: number,
  line: number,
): number {
  if (line < 0) return 0;
  if (line >= starts.length) return textLength;
  return Math.min(starts[line], textLength);
}

export function lineRangeToOffsets(
  text: string,
  starts: readonly number[],
  range: LineRange,
): { from: number; to: number } {
  const from = offsetForLine(starts, text.length, range.start);
  const to = Math.max(from, offsetForLine(starts, text.length, range.end));
  return { from, to };
}

export function buildConflictModel(doc: MergeDocument): ConflictModel {
  const starts = computeLineStarts(doc.resultText);
  const blocks = doc.blocks.map((block): BlockMeta => {
    const initial = block.resultRange
      ? lineRangeToOffsets(doc.resultText, starts, block.resultRange)
      : null;
    return {
      id: block.id,
      index: block.index,
      oursText: block.oursText,
      theirsText: block.theirsText,
      baseText: block.baseText,
      baseRange: block.baseRange,
      oursRange: block.oursRange,
      theirsRange: block.theirsRange,
      initialFrom: initial?.from ?? null,
      initialTo: initial?.to ?? null,
      initialText:
        initial !== null
          ? doc.resultText.slice(initial.from, initial.to)
          : null,
      assumedResolved: block.assumedResolved,
    };
  });
  const mappedBlockIds = blocks
    .filter((block) => block.initialFrom !== null && block.initialTo !== null)
    .map((block) => block.id);
  return {
    blocks,
    mappedBlockIds,
    totalBlocks: blocks.length,
    assumedResolvedCount: blocks.filter((block) => block.assumedResolved).length,
    manualMapping: doc.mapping === "manual",
  };
}

export function joinTexts(first: string, second: string): string {
  if (!first) return second;
  if (!second) return first;
  return first.endsWith("\n") ? first + second : `${first}\n${second}`;
}

export function choiceReplacementText(
  block: BlockMeta,
  choice: BlockChoice,
): string | null {
  switch (choice) {
    case "ours":
      return block.oursText;
    case "theirs":
      return block.theirsText;
    case "bothOursTheirs":
      return joinTexts(block.oursText, block.theirsText);
    case "bothTheirsOurs":
      return joinTexts(block.theirsText, block.oursText);
    case "base":
      return block.baseText;
  }
}

export function choiceAvailable(block: BlockMeta, choice: BlockChoice): boolean {
  if (choice === "base") return block.baseText !== null;
  return true;
}

export function prepareReplacementText(
  replacement: string,
  to: number,
  docLength: number,
): string {
  const normalized = normalizeEditorText(replacement);
  if (normalized.length === 0) return normalized;
  if (to < docLength && !normalized.endsWith("\n")) return `${normalized}\n`;
  return normalized;
}

export function computeProgress(
  model: ConflictModel,
  statuses: Readonly<Record<string, BlockStatus>>,
): ConflictProgress {
  const mappedSet = new Set(model.mappedBlockIds);
  let trackedResolved = 0;
  let trackedUnresolved = 0;
  for (const id of model.mappedBlockIds) {
    if ((statuses[id] ?? "unresolved") === "resolved") trackedResolved += 1;
    else trackedUnresolved += 1;
  }
  const assumedResolved = model.manualMapping
    ? 0
    : Math.max(0, model.totalBlocks - mappedSet.size);
  const unresolved = model.manualMapping ? model.totalBlocks : trackedUnresolved;
  const resolved = model.manualMapping
    ? 0
    : trackedResolved + assumedResolved;
  return {
    total: model.totalBlocks,
    mapped: model.manualMapping ? 0 : mappedSet.size,
    resolved,
    remaining: unresolved,
    assumedResolved,
    manualMapping: model.manualMapping,
    allResolved: !model.manualMapping && unresolved === 0,
  };
}

export function nextUnresolvedBlockId(
  doc: MergeDocument,
  statuses: Readonly<Record<string, BlockStatus>>,
  activeId: string | null,
  direction: 1 | -1,
): string | null {
  const model = buildConflictModel(doc);
  const mapped = model.blocks.filter(
    (block) => block.initialFrom !== null && block.initialTo !== null,
  );
  if (mapped.length === 0) return null;
  const currentIndex = mapped.findIndex((block) => block.id === activeId);
  const start = currentIndex >= 0 ? currentIndex : direction === 1 ? -1 : 0;
  for (let step = 1; step <= mapped.length; step++) {
    const index =
      (((start + direction * step) % mapped.length) + mapped.length) %
      mapped.length;
    if (index === currentIndex) continue;
    const candidate = mapped[index];
    if ((statuses[candidate.id] ?? "unresolved") !== "resolved") {
      return candidate.id;
    }
  }
  return null;
}

export function adjacentBlockId(
  model: ConflictModel,
  activeId: string | null,
  direction: 1 | -1,
): string | null {
  const blocks = model.blocks;
  if (blocks.length === 0) return null;
  const currentIndex = blocks.findIndex((block) => block.id === activeId);
  if (currentIndex < 0) return blocks[direction === 1 ? 0 : blocks.length - 1]?.id ?? null;
  const next = currentIndex + direction;
  if (next < 0 || next >= blocks.length) return null;
  return blocks[next].id;
}

export interface ResolutionViewAvailability {
  canUseOurs: boolean;
  canUseTheirs: boolean;
  canKeepWorktree: boolean;
  canDelete: boolean;
}

export function resolutionAvailability(file: ConflictFile): ResolutionViewAvailability {
  const isSubmodule = [file.base.mode, file.ours.mode, file.theirs.mode].some(
    (mode) => mode === 0o160000,
  );
  const unsupported = isSubmodule || file.worktree.isDir || file.contentKind === "special";
  return {
    canUseOurs: file.ours.present && !unsupported,
    canUseTheirs: file.theirs.present && !unsupported,
    canKeepWorktree: file.worktree.exists && !unsupported,
    canDelete: !unsupported,
  };
}

export function conflictSideLabel(
  file: ConflictFile,
  side: ConflictSide,
): { title: string; description: string; present: boolean } {
  const label = side === "ours" ? file.sources.ours : file.sources.theirs;
  return {
    title: label.title,
    description: label.description,
    present: label.present,
  };
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function formatMode(mode: number | null | undefined): string {
  if (mode === null || mode === undefined) return "—";
  return mode.toString(8).padStart(6, "0");
}

export function describeEol(
  style: ConflictFile["worktreeEol"]["style"],
  translate: TranslateFn = t,
): string {
  switch (style) {
    case "lf":
      return translate("conflict.eol.lf");
    case "crLf":
      return translate("conflict.eol.crlf");
    case "mixed":
      return translate("conflict.eol.mixed");
    case "none":
      return translate("conflict.eol.none");
  }
}

export function isStaleSnapshotError(err: { code?: string } | null | undefined): boolean {
  return err?.code === "staleSnapshot";
}

export function isUnresolvedConflictsError(err: { code?: string } | null | undefined): boolean {
  return err?.code === "unresolvedConflicts";
}

export function blockStatusSummary(
  model: ConflictModel,
  statuses: Readonly<Record<string, BlockStatus>>,
): {
  resolvedIds: string[];
  unresolvedIds: string[];
  manuallyEditedIds: string[];
} {
  const resolvedIds: string[] = [];
  const unresolvedIds: string[] = [];
  const manuallyEditedIds: string[] = [];
  for (const block of model.blocks) {
    if (block.initialFrom === null || block.initialTo === null) continue;
    if ((statuses[block.id] ?? "unresolved") === "resolved") {
      resolvedIds.push(block.id);
    } else {
      unresolvedIds.push(block.id);
    }
  }
  return { resolvedIds, unresolvedIds, manuallyEditedIds };
}

export function needsUnresolvedConfirmation(
  mapping: MergeDocument["mapping"],
  progress: ConflictProgress,
): boolean {
  return mapping === "manual" || progress.remaining > 0;
}

export function unresolvedConfirmationMessage(
  mapping: MergeDocument["mapping"],
  blocksLength: number,
  progress: ConflictProgress,
  translate: TranslateFn = t,
): string {
  if (mapping === "manual") {
    return blocksLength === 1
      ? translate("conflict.modal.unresolvedManualOne")
      : translate("conflict.modal.unresolvedManualMany", { count: blocksLength });
  }
  return progress.remaining === 1
    ? translate("conflict.modal.unresolvedOne")
    : translate("conflict.modal.unresolvedMany", { count: progress.remaining });
}

export function blockById(
  blocks: readonly ConflictBlock[] | readonly BlockMeta[],
  id: string | null,
): BlockMeta | null {
  if (!id) return null;
  return (blocks as readonly BlockMeta[]).find((block) => block.id === id) ?? null;
}

export function parseChoiceLabel(
  choice: BlockChoice,
  translate: TranslateFn = t,
): string {
  switch (choice) {
    case "ours":
      return translate("conflict.oursShort");
    case "theirs":
      return translate("conflict.theirsShort");
    case "bothOursTheirs":
      return translate("conflict.choice.bothOursTheirs");
    case "bothTheirsOurs":
      return translate("conflict.choice.bothTheirsOurs");
    case "base":
      return translate("conflict.base");
  }
}
