import { invertedEffects, isolateHistory } from "@codemirror/commands";
import {
  Annotation,
  EditorState,
  StateEffect,
  StateField,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import {
  choiceReplacementText,
  prepareReplacementText,
  type BlockChoice,
  type BlockMeta,
  type BlockStatus,
  type ConflictModel,
} from "./conflictModel";

export const conflictActionAnnotation = Annotation.define<string>();

export interface TrackedBlock {
  id: string;
  from: number;
  to: number;
  status: BlockStatus;
  initialText: string;
}

export interface ConflictEditorState {
  blocks: TrackedBlock[];
  activeBlockId: string | null;
}

export const setBlockStatusEffect = StateEffect.define<{
  id: string;
  status: BlockStatus;
}>();

export const setActiveBlockEffect = StateEffect.define<string | null>();

export function createInitialConflictState(model: ConflictModel): ConflictEditorState {
  const blocks: TrackedBlock[] = [];
  for (const block of model.blocks) {
    if (block.initialFrom === null || block.initialTo === null) continue;
    blocks.push({
      id: block.id,
      from: block.initialFrom,
      to: block.initialTo,
      status: "unresolved",
      initialText: block.initialText ?? "",
    });
  }
  return {
    blocks,
    activeBlockId: blocks[0]?.id ?? model.blocks[0]?.id ?? null,
  };
}

// A deletion that spans multiple blocks is not invertible from positions alone.
const restoreBlocks = StateEffect.define<TrackedBlock[]>();

export function mapBlocks(
  blocks: readonly TrackedBlock[],
  changes: Transaction["changes"],
  targets: ReadonlySet<string> = new Set(),
): TrackedBlock[] {
  return blocks.map((block) => {
    // Keep adjacent manual insertions outside the block. An explicit accept/reset
    // into an empty range, however, must own the text that it just inserted.
    const expand = block.from === block.to && targets.has(block.id);
    const from = changes.mapPos(block.from, expand ? -1 : 1);
    const to = changes.mapPos(block.to, expand ? 1 : -1);
    return { ...block, from, to: Math.max(from, to) };
  });
}

export const conflictStateField = StateField.define<ConflictEditorState>({
  create() {
    return { blocks: [], activeBlockId: null };
  },
  update(value, tr) {
    if (!tr.docChanged && tr.effects.length === 0) return value;
    let blocks = value.blocks;
    if (tr.docChanged) {
      const targets = new Set(
        tr.effects.flatMap((e) => (e.is(setBlockStatusEffect) ? [e.value.id] : [])),
      );
      blocks = mapBlocks(blocks, tr.changes, targets);
    }
    let activeBlockId = value.activeBlockId;
    for (const effect of tr.effects) {
      if (effect.is(restoreBlocks)) {
        blocks = effect.value;
      } else if (effect.is(setBlockStatusEffect)) {
        const { id, status } = effect.value;
        blocks = blocks.map((block) =>
          block.id === id ? { ...block, status } : block,
        );
      } else if (effect.is(setActiveBlockEffect)) {
        activeBlockId = effect.value;
      }
    }
    return { blocks, activeBlockId };
  },
});

/** Keeps block status changes synchronized with CodeMirror's undo/redo history. */
export const conflictHistoryExtension = invertedEffects.of((tr) => {
  if (!tr.docChanged && !tr.effects.some((e) => e.is(setBlockStatusEffect) || e.is(restoreBlocks))) {
    return [];
  }
  return [restoreBlocks.of(tr.startState.field(conflictStateField).blocks)];
});

export function trackedBlocks(state: EditorState): readonly TrackedBlock[] {
  return state.field(conflictStateField).blocks;
}

export function trackedBlock(
  state: EditorState,
  id: string,
): TrackedBlock | null {
  return (
    state.field(conflictStateField).blocks.find((block) => block.id === id) ??
    null
  );
}

export function blockStatuses(
  state: EditorState,
): Record<string, BlockStatus> {
  const result: Record<string, BlockStatus> = {};
  for (const block of state.field(conflictStateField).blocks) {
    result[block.id] = block.status;
  }
  return result;
}

export function isBlockManuallyEdited(
  state: EditorState,
  block: TrackedBlock,
): boolean {
  return state.doc.sliceString(block.from, block.to) !== block.initialText;
}

export function hasCustomizedBlocks(
  state: EditorState,
  model: ConflictModel,
): boolean {
  const tracked = trackedBlocks(state);
  const byId = new Map(tracked.map((block) => [block.id, block]));
  for (const meta of model.blocks) {
    if (meta.initialFrom === null) continue;
    const block = byId.get(meta.id);
    if (!block) continue;
    if (block.status === "resolved") return true;
    if (isBlockManuallyEdited(state, block)) return true;
  }
  return false;
}

export function replacementSpec(
  state: EditorState,
  id: string,
  replacement: string,
): { from: number; to: number; insert: string } | null {
  const block = trackedBlock(state, id);
  if (!block) return null;
  const insert = prepareReplacementText(
    replacement,
    block.to,
    state.doc.length,
  );
  return { from: block.from, to: block.to, insert };
}

export function acceptBlockSpec(
  state: EditorState,
  meta: BlockMeta,
  choice: BlockChoice,
): TransactionSpec | null {
  const replacement = choiceReplacementText(meta, choice);
  if (replacement === null) return null;
  const change = replacementSpec(state, meta.id, replacement);
  if (!change) return null;
  return {
    changes: change,
    effects: [
      setBlockStatusEffect.of({ id: meta.id, status: "resolved" }),
    ],
    annotations: [
      isolateHistory.of("full"),
      Transaction.userEvent.of("input.conflict-accept"),
      conflictActionAnnotation.of(choice),
    ],
    scrollIntoView: true,
  };
}

export function setBlockStatusSpec(
  id: string,
  status: BlockStatus,
): TransactionSpec {
  return {
    effects: [setBlockStatusEffect.of({ id, status })],
    annotations: [conflictActionAnnotation.of("toggle-status")],
  };
}

export function resetBlockSpec(
  state: EditorState,
  meta: BlockMeta,
): TransactionSpec | null {
  if (!meta.initialText) return null;
  const change = replacementSpec(state, meta.id, meta.initialText);
  if (!change) return null;
  return {
    changes: change,
    effects: [
      setBlockStatusEffect.of({ id: meta.id, status: "unresolved" }),
    ],
    annotations: [
      isolateHistory.of("full"),
      Transaction.userEvent.of("input.conflict-reset"),
      conflictActionAnnotation.of("reset"),
    ],
    scrollIntoView: true,
  };
}

export function acceptAllSpec(
  state: EditorState,
  model: ConflictModel,
  choice: BlockChoice,
): TransactionSpec | null {
  const tracked = new Map(
    trackedBlocks(state).map((block) => [block.id, block]),
  );
  const changes: { from: number; to: number; insert: string }[] = [];
  const effects: StateEffect<unknown>[] = [];
  const ordered = [...model.blocks].sort(
    (a, b) => (a.initialFrom ?? 0) - (b.initialFrom ?? 0),
  );
  let lastTo = -1;
  for (const meta of ordered) {
    const block = tracked.get(meta.id);
    if (!block) continue;
    const replacement = choiceReplacementText(meta, choice);
    if (replacement === null) continue;
    if (changes.length > 0 && block.from < lastTo) continue;
    const insert = prepareReplacementText(
      replacement,
      block.to,
      state.doc.length,
    );
    changes.push({ from: block.from, to: block.to, insert });
    effects.push(
      setBlockStatusEffect.of({ id: meta.id, status: "resolved" }),
    );
    lastTo = Math.max(lastTo, block.to);
  }
  if (changes.length === 0) return null;
  return {
    changes,
    effects,
    annotations: [
      isolateHistory.of("full"),
      Transaction.userEvent.of("input.conflict-accept-all"),
      conflictActionAnnotation.of(`all-${choice}`),
    ],
    scrollIntoView: true,
  };
}

export function activeBlockEffectSpec(id: string | null): TransactionSpec {
  return {
    effects: [setActiveBlockEffect.of(id)],
    annotations: [Transaction.addToHistory.of(false)],
  };
}

export function manualEditedCount(
  state: EditorState,
  model: ConflictModel,
): number {
  const tracked = new Map(
    trackedBlocks(state).map((block) => [block.id, block]),
  );
  let count = 0;
  for (const meta of model.blocks) {
    const block = tracked.get(meta.id);
    if (block && isBlockManuallyEdited(state, block)) count += 1;
  }
  return count;
}
