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
import { useI18n } from "@/i18n";
import type { LineRange } from "@/lib/types";
import { useSettingsStore } from "@/stores/settingsStore";
import { computeLineStarts, offsetForLine } from "./conflictModel";
import { createTineEditorAppearance } from "./editorTheme";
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
    border: "border-info-border",
    badge: "border-info-border bg-info-soft text-info-text",
    header: "bg-info-soft",
    highlight: "cm-pane-highlight",
  },
  theirs: {
    border: "border-purple-border",
    badge: "border-purple-border bg-purple-soft text-purple-text",
    header: "bg-purple-soft",
    highlight: "cm-pane-highlight",
  },
  base: {
    border: "border-border",
    badge: "border-border-strong bg-surface-subtle text-text-secondary",
    header: "bg-panel",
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
  const { t } = useI18n();
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const codeFontFamily = useSettingsStore((s) => s.appearance.codeFontFamily);
  const codeFontSize = useSettingsStore((s) => s.appearance.codeFontSize);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const appearanceCompartmentRef = useRef<Compartment | null>(null);
  const styles = SIDE_STYLES[side];
  const callbacksRef = useRef({ onScrollerReady, path });
  callbacksRef.current = { onScrollerReady, path };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const language = new Compartment();
    const appearance = new Compartment();
    appearanceCompartmentRef.current = appearance;
    const initialSettings = useSettingsStore.getState();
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
        appearance.of(
          createTineEditorAppearance(initialSettings.resolvedTheme, {
            fontFamily: initialSettings.appearance.codeFontFamily,
            fontSize: initialSettings.appearance.codeFontSize,
          }),
        ),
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
      appearanceCompartmentRef.current = null;
    };
    // Pane text is immutable for one document load; parent remounts on reload.
    // Theme & font updates reconfigure via Compartment without recreating the view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, text, side]);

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
      className={`flex min-h-0 min-w-0 flex-1 flex-col border-r ${styles.border} bg-bg`}
    >
      <header
        className={`flex shrink-0 items-start justify-between gap-2 border-b border-border px-3 py-2 ${styles.header}`}
      >
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`shrink-0 rounded border px-1.5 py-0.5 text-micro font-semibold uppercase ${styles.badge}`}
            >
              {side}
            </span>
            <span
              className="truncate text-xs font-medium text-text-strong"
              title={title}
            >
              {title}
            </span>
            {!present && (
              <span className="shrink-0 rounded border border-border bg-surface px-1.5 py-0.5 text-micro text-text-muted">
                {t("conflict.notPresent")}
              </span>
            )}
          </div>
          <p
            className="mt-0.5 truncate text-caption text-text-muted"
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
            className="shrink-0 rounded-md border border-border-strong bg-control-bg px-2.5 py-1 text-caption font-medium text-text-strong hover:border-accent-border hover:bg-accent-soft hover:text-accent-text disabled:cursor-not-allowed disabled:opacity-40"
          >
            {acceptLabel}
          </button>
        )}
      </header>
      {present ? (
        <div ref={hostRef} className="min-h-0 flex-1 overflow-hidden" />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-xs text-text-faint italic">
          {t("conflict.absentPlaceholder")}
        </div>
      )}
    </section>
  );
}
