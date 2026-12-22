import { useEffect, useRef } from "react";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { indentOnInput } from "@codemirror/language";
import {
  Compartment,
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
  Transaction,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import type { LineRange } from "@/lib/types";
import { computeLineStarts, offsetForLine } from "./conflictModel";
import { tineEditorTheme, tineHighlighting } from "./editorTheme";
import { loadLanguageExtension } from "./language";

interface PaneRange {
  from: number;
  to: number;
}

const setPaneRangeEffect = StateEffect.define<PaneRange | null>();

const paneRangeField = StateField.define<PaneRange | null>({
  create() {
    return null;
  },
  update(value, tr) {
    if (!tr.docChanged) {
      for (const effect of tr.effects) {
        if (effect.is(setPaneRangeEffect)) return effect.value;
      }
      return value;
    }
    if (!value) return value;
    return {
      from: tr.changes.mapPos(value.from, -1),
      to: tr.changes.mapPos(value.to, 1),
    };
  },
});

function paneDecorations(className: string) {
  return EditorView.decorations.compute([paneRangeField], (state) => {
    const range = state.field(paneRangeField);
    if (!range || range.to <= range.from) return Decoration.none;
    const builder = new RangeSetBuilder<Decoration>();
    builder.add(
      range.from,
      Math.min(range.to, state.doc.length),
      Decoration.mark({ class: className }),
    );
    return builder.finish();
  });
}

export type PaneSide = "ours" | "theirs" | "base";

interface ConflictPaneProps {
  side: PaneSide;
  path: string;
  text: string;
  title: string;
  description: string;
  present?: boolean;
  activeRange: LineRange | null;
  showAccept?: boolean;
  acceptLabel?: string;
  acceptDisabled?: boolean;
  onAccept?: () => void;
  onScrollerReady?: (el: HTMLElement | null) => void;
}

const SIDE_STYLES: Record<
  PaneSide,
  { border: string; badge: string; header: string; highlight: string }
> = {
  ours: {
    border: "border-sky-500/25",
    badge: "border-sky-500/40 bg-sky-500/15 text-sky-200",
    header: "bg-sky-950/25",
    highlight: "cm-pane-highlight",
  },
  theirs: {
    border: "border-violet-500/25",
    badge: "border-violet-500/40 bg-violet-500/15 text-violet-200",
    header: "bg-violet-950/25",
    highlight: "cm-pane-highlight",
  },
  base: {
    border: "border-slate-600/40",
    badge: "border-slate-600 bg-slate-800/60 text-slate-300",
    header: "bg-slate-900/50",
    highlight: "cm-pane-highlight-base",
  },
};

export function ConflictPane({
  side,
  path,
  text,
  title,
  description,
  present = true,
  activeRange,
  showAccept = false,
  acceptLabel,
  acceptDisabled,
  onAccept,
  onScrollerReady,
}: ConflictPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const styles = SIDE_STYLES[side];
  const callbacksRef = useRef({ onScrollerReady, path });
  callbacksRef.current = { onScrollerReady, path };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const language = new Compartment();
    const state = EditorState.create({
      doc: text,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        history(),
        indentOnInput(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        tineEditorTheme,
        tineHighlighting(),
        language.of([]),
        paneRangeField,
        paneDecorations(styles.highlight),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    callbacksRef.current.onScrollerReady?.(view.scrollDOM);
    let disposed = false;
    void loadLanguageExtension(callbacksRef.current.path).then((extension) => {
      if (disposed || !extension) return;
      view.dispatch({ effects: language.reconfigure(extension) });
    });
    return () => {
      disposed = true;
      callbacksRef.current.onScrollerReady?.(null);
      view.destroy();
      viewRef.current = null;
    };
    // Pane text is immutable for one document load; parent remounts on reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, text, side]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!activeRange) {
      view.dispatch({ effects: setPaneRangeEffect.of(null) });
      return;
    }
    const starts = computeLineStarts(text);
    const from = offsetForLine(starts, text.length, activeRange.start);
    const to = offsetForLine(starts, text.length, activeRange.end);
    view.dispatch({
      effects: [
        setPaneRangeEffect.of({ from, to: Math.max(from, to) }),
        EditorView.scrollIntoView(from, { y: "center" }),
      ],
      annotations: Transaction.addToHistory.of(false),
    });
  }, [activeRange, text]);

  return (
    <section
      className={`flex min-h-0 min-w-0 flex-1 flex-col border-r ${styles.border} bg-[var(--tine-bg)]`}
    >
      <header
        className={`flex shrink-0 items-start justify-between gap-2 border-b border-slate-800 px-3 py-2 ${styles.header}`}
      >
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${styles.badge}`}
            >
              {side}
            </span>
            <span
              className="truncate text-xs font-medium text-slate-100"
              title={title}
            >
              {title}
            </span>
            {!present && (
              <span className="shrink-0 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-400">
                Not present / deleted
              </span>
            )}
          </div>
          <p
            className="mt-0.5 truncate text-[11px] text-slate-400"
            title={description}
          >
            {description}
          </p>
        </div>
        {showAccept && present && acceptLabel && onAccept && (
          <button
            type="button"
            disabled={acceptDisabled}
            onClick={onAccept}
            className="shrink-0 rounded-md border border-slate-600 bg-slate-900/80 px-2.5 py-1 text-[11px] font-medium text-slate-100 hover:border-emerald-500/60 hover:bg-emerald-500/15 hover:text-emerald-100 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {acceptLabel}
          </button>
        )}
      </header>
      {present ? (
        <div ref={hostRef} className="min-h-0 flex-1 overflow-hidden" />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-xs text-slate-500 italic">
          This side does not have a file version (deleted / not added).
        </div>
      )}
    </section>
  );
}
