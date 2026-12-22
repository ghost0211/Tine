import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { EditorView } from "@codemirror/view";

const highlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], color: "#c4b5fd" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "#86efac" },
  { tag: [tags.number, tags.bool, tags.null], color: "#fcd34d" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "#64748b", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.definition(tags.variableName)], color: "#7dd3fc" },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "#f0abfc" },
  { tag: [tags.propertyName, tags.attributeName], color: "#93c5fd" },
  { tag: [tags.tagName], color: "#fb7185" },
  { tag: [tags.heading], fontWeight: "600", color: "#f8fafc" },
  { tag: [tags.link, tags.url], color: "#67e8f9", textDecoration: "underline" },
  { tag: [tags.meta, tags.annotation], color: "#94a3b8" },
]);

export const tineEditorTheme = EditorView.theme(
  {
    "&": {
      color: "#e2e8f0",
      backgroundColor: "#0b0f17",
      height: "100%",
      fontSize: "12px",
    },
    ".cm-scroller": {
      overflow: "auto",
      fontFamily:
        'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
      lineHeight: "1.55",
    },
    ".cm-content": {
      caretColor: "#34d399",
      padding: "4px 0",
    },
    ".cm-line": {
      padding: "0 8px 0 4px",
    },
    ".cm-gutters": {
      backgroundColor: "#0f1522",
      color: "#64748b",
      border: "none",
      borderRight: "1px solid #1e293b",
      fontSize: "11px",
    },
    ".cm-lineNumbers .cm-gutterElement": {
      padding: "0 8px 0 6px",
      minWidth: "28px",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "#172033",
      color: "#cbd5e1",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(30, 41, 59, 0.45)",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "#34d399",
    },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
      {
        backgroundColor: "rgba(56, 189, 248, 0.28)",
      },
    ".cm-foldPlaceholder": {
      backgroundColor: "#1e293b",
      border: "none",
      color: "#94a3b8",
    },
    ".cm-search": {
      backgroundColor: "#0f1522",
      borderBottom: "1px solid #1e293b",
      color: "#e2e8f0",
      padding: "5px 6px",
      gap: "4px",
      fontFamily: "inherit",
      fontSize: "11px",
    },
    ".cm-search input, .cm-search button": {
      backgroundColor: "#0b1220",
      color: "#e2e8f0",
      border: "1px solid #334155",
      borderRadius: "4px",
      padding: "2px 5px",
      fontSize: "11px",
    },
    ".cm-search button": {
      cursor: "pointer",
    },
    ".cm-search button:hover": {
      backgroundColor: "#1e293b",
    },
    ".cm-search label": {
      color: "#94a3b8",
      fontSize: "11px",
    },
    ".cm-panels": {
      backgroundColor: "#0f1522",
      color: "#e2e8f0",
    },
    ".cm-tooltip": {
      backgroundColor: "#0f172a",
      border: "1px solid #334155",
    },
    ".cm-conflict-block": {
      backgroundColor: "rgba(244, 63, 94, 0.10)",
    },
    ".cm-conflict-unresolved": {
      backgroundColor: "rgba(244, 63, 94, 0.12)",
    },
    ".cm-conflict-resolved": {
      backgroundColor: "rgba(52, 211, 153, 0.10)",
    },
    ".cm-conflict-active": {
      backgroundColor: "rgba(251, 191, 36, 0.18)",
      boxShadow: "inset 0 0 0 1px rgba(251, 191, 36, 0.35)",
    },
    ".cm-pane-highlight": {
      backgroundColor: "rgba(56, 189, 248, 0.14)",
      boxShadow: "inset 2px 0 0 rgba(56, 189, 248, 0.75)",
    },
    ".cm-pane-highlight-base": {
      backgroundColor: "rgba(148, 163, 184, 0.12)",
      boxShadow: "inset 2px 0 0 rgba(148, 163, 184, 0.6)",
    },
  },
  { dark: true },
);

export function tineHighlighting() {
  return syntaxHighlighting(highlightStyle);
}
