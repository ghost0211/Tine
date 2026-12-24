import { useEffect, useRef } from "react";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  undo,
} from "@codemirror/commands";
import {
  bracketMatching,
  indentOnInput,
  indentUnit,
} from "@codemirror/language";
import { openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, StateEffect, Transaction } from "@codemirror/state";
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import type { MergeDocument } from "@/lib/types";
import {
  conflictDecorations,
} from "./conflictDecorations";
import {
  acceptAllSpec,
  acceptBlockSpec,
  blockStatuses,
  conflictHistoryExtension,
  conflictStateField,
  createInitialConflictState,
  manualEditedCount,
  resetBlockSpec,
  setActiveBlockEffect,
  setBlockStatusSpec,
  trackedBlock,
} from "./conflictRanges";
import type {
  BlockChoice,
  BlockStatus,
  ConflictModel,
} from "./conflictModel";
import { useSettingsStore } from "@/stores/settingsStore";
import { createTineEditorAppearance } from "./editorTheme";
import { loadLanguageExtension } from "./language";

export interface ConflictResultController {
  acceptBlock: (id: string, choice: BlockChoice) => boolean;
  markBlockResolved: (id: string, resolved: boolean) => void;
  resetBlock: (id: string) => boolean;
  acceptAll: (choice: BlockChoice) => boolean;
  undo: () => void;
  redo: () => void;
  openSearch: () => void;
  focus: () => void;
  getText: () => string;
  getState: () => EditorState;
  setActiveBlock: (id: string | null, reveal?: boolean) => void;
  hasCustomizedBlocks: () => boolean;
  getScrollDOM: () => HTMLElement | null;
}

interface ConflictResultEditorProps {
  document: MergeDocument;
  model: ConflictModel;
  activeBlockId: string | null;
  onController: (controller: ConflictResultController | null) => void;
  onStateChange: (
    statuses: Record<string, BlockStatus>,
    activeBlockId: string | null,
    editedCount: number,
  ) => void;
  onDirty: () => void;
  onViewReady?: (scrollDOM: HTMLElement | null) => void;
}

export function ConflictResultEditor({
  document,
  model,
  activeBlockId,
  onController,
  onStateChange,
  onDirty,
  onViewReady,
}: ConflictResultEditorProps) {
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const codeFontFamily = useSettingsStore((s) => s.appearance.codeFontFamily);
  const codeFontSize = useSettingsStore((s) => s.appearance.codeFontSize);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const appearanceCompartmentRef = useRef<Compartment | null>(null);
  const activeRef = useRef(activeBlockId);
  const callbacksRef = useRef({ onController, onStateChange, onDirty, onViewReady, model });
  callbacksRef.current = { onController, onStateChange, onDirty, onViewReady, model };
  activeRef.current = activeBlockId;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const modelRef = callbacksRef.current.model;
    const language = new Compartment();
    const appearance = new Compartment();
    appearanceCompartmentRef.current = appearance;
    const initialSettings = useSettingsStore.getState();
    const state = EditorState.create({
      doc: document.resultText,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        history(),
        drawSelection(),
        dropCursor(),
        EditorState.tabSize.of(2),
        indentUnit.of("  "),
        indentOnInput(),
        bracketMatching(),
        search({ top: true }),
        keymap.of([
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
          indentWithTab,
        ]),
        appearance.of(
          createTineEditorAppearance(initialSettings.resolvedTheme, {
            fontFamily: initialSettings.appearance.codeFontFamily,
            fontSize: initialSettings.appearance.codeFontSize,
          }),
        ),
        language.of([]),
        conflictStateField.init(() => createInitialConflictState(modelRef)),
        conflictHistoryExtension,
        conflictDecorations,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            callbacksRef.current.onDirty();
          }
          const prev =
            update.startState.field(conflictStateField, false) ?? null;
          const next = update.state.field(conflictStateField);
          if (update.docChanged || prev !== next) {
            callbacksRef.current.onStateChange(
              blockStatuses(update.state),
              next.activeBlockId,
              manualEditedCount(update.state, modelRef),
            );
          }
        }),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    const controller: ConflictResultController = {
      acceptBlock(id, choice) {
        const meta = modelRef.blocks.find((block) => block.id === id);
        if (!meta) return false;
        const spec = acceptBlockSpec(view.state, meta, choice);
        if (!spec) return false;
        view.dispatch(spec);
        return true;
      },
      markBlockResolved(id, resolved) {
        if (!trackedBlock(view.state, id)) return;
        view.dispatch(setBlockStatusSpec(id, resolved ? "resolved" : "unresolved"));
      },
      resetBlock(id) {
        const meta = modelRef.blocks.find((block) => block.id === id);
        if (!meta) return false;
        const spec = resetBlockSpec(view.state, meta);
        if (!spec) return false;
        view.dispatch(spec);
        return true;
      },
      acceptAll(choice) {
        const spec = acceptAllSpec(view.state, modelRef, choice);
        if (!spec) return false;
        view.dispatch(spec);
        return true;
      },
      undo() {
        undo(view);
      },
      redo() {
        redo(view);
      },
      openSearch() {
        openSearchPanel(view);
      },
      focus() {
        view.focus();
      },
      getText() {
        return view.state.doc.toString();
      },
      getState() {
        return view.state;
      },
      setActiveBlock(id, reveal = true) {
        const block = id ? trackedBlock(view.state, id) : null;
        const effects: StateEffect<unknown>[] = [setActiveBlockEffect.of(id)];
        if (reveal && block) {
          effects.push(
            EditorView.scrollIntoView(Math.min(block.from, view.state.doc.length), {
              y: "center",
            }),
          );
        }
        view.dispatch({
          effects,
          annotations: Transaction.addToHistory.of(false),
        });
        if (reveal && block) {
          view.focus();
        }
      },
      hasCustomizedBlocks() {
        const tracked = new Map(
          view.state
            .field(conflictStateField)
            .blocks.map((block) => [block.id, block]),
        );
        for (const meta of modelRef.blocks) {
          const block = tracked.get(meta.id);
          if (!block) continue;
          if (block.status === "resolved") return true;
          if (
            view.state.doc.sliceString(block.from, block.to) !== block.initialText
          ) {
            return true;
          }
        }
        return false;
      },
      getScrollDOM() {
        return view.scrollDOM;
      },
    };

    callbacksRef.current.onController(controller);
    callbacksRef.current.onViewReady?.(view.scrollDOM);
    callbacksRef.current.onStateChange(
      blockStatuses(view.state),
      view.state.field(conflictStateField).activeBlockId,
      manualEditedCount(view.state, modelRef),
    );

    let disposed = false;
    void loadLanguageExtension(document.file.path).then((extension) => {
      if (disposed || !extension) return;
      view.dispatch({ effects: language.reconfigure(extension) });
    });

    return () => {
      disposed = true;
      callbacksRef.current.onViewReady?.(null);
      callbacksRef.current.onController(null);
      view.destroy();
      viewRef.current = null;
      appearanceCompartmentRef.current = null;
    };
    // Editor is intentionally recreated only when remounted (key changes on reload).
    // Theme & font updates reconfigure dynamically via Compartment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [document.resultText, document.file.path]);

  useEffect(() => {
    const view = viewRef.current;
    const compartment = appearanceCompartmentRef.current;
    if (!view || !compartment) return;
    view.dispatch({
      effects: compartment.reconfigure(
        createTineEditorAppearance(resolvedTheme, {
          fontFamily: codeFontFamily,
          fontSize: codeFontSize,
        }),
      ),
      annotations: Transaction.addToHistory.of(false),
    });
  }, [resolvedTheme, codeFontFamily, codeFontSize]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const block = activeBlockId ? trackedBlock(view.state, activeBlockId) : null;
    const effects: StateEffect<unknown>[] = [
      setActiveBlockEffect.of(activeBlockId),
      ...(block
        ? [
            EditorView.scrollIntoView(
              Math.min(block.from, view.state.doc.length),
              { y: "center" },
            ),
          ]
        : []),
    ];
    view.dispatch({
      effects,
      annotations: Transaction.addToHistory.of(false),
    });
  }, [activeBlockId]);

  return <div ref={hostRef} className="h-full min-h-0 w-full overflow-hidden" />;
}
