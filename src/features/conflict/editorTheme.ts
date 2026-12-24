import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { tags } from "@lezer/highlight";
import { EditorView } from "@codemirror/view";
import type { ResolvedTheme } from "@/lib/types";
import {
  clampCodeFontSize,
  DEFAULT_CODE_FONT_FAMILY,
  DEFAULT_CODE_FONT_SIZE,
  resolveCodeFontStack,
} from "@/lib/settingsModel";

export interface EditorSyntaxPalette {
  keyword: string;
  string: string;
  number: string;
  comment: string;
  function: string;
  type: string;
  property: string;
  tag: string;
  heading: string;
  link: string;
  meta: string;
}

export const EDITOR_SYNTAX_PALETTES: Record<ResolvedTheme, EditorSyntaxPalette> = {
  dark: {
    keyword: "#c4b5fd",
    string: "#86efac",
    number: "#fcd34d",
    comment: "#8295ae",
    function: "#7dd3fc",
    type: "#f0abfc",
    property: "#93c5fd",
    tag: "#fb7185",
    heading: "#f8fafc",
    link: "#67e8f9",
    meta: "#94a3b8",
  },
  light: {
    keyword: "#6d28d9",
    string: "#047857",
    number: "#b45309",
    comment: "#55667b",
    function: "#0369a1",
    type: "#a21caf",
    property: "#1d4ed8",
    tag: "#be123c",
    heading: "#0f172a",
    link: "#0e7490",
    meta: "#475569",
  },
};

function buildHighlightStyle(palette: EditorSyntaxPalette): HighlightStyle {
  return HighlightStyle.define([
    {
      tag: [tags.keyword, tags.modifier, tags.operatorKeyword],
      color: palette.keyword,
    },
    {
      tag: [tags.string, tags.special(tags.string), tags.regexp],
      color: palette.string,
    },
    {
      tag: [tags.number, tags.bool, tags.null],
      color: palette.number,
    },
    {
      tag: [tags.comment, tags.lineComment, tags.blockComment],
      color: palette.comment,
      fontStyle: "italic",
    },
    {
      tag: [
        tags.function(tags.variableName),
        tags.definition(tags.variableName),
      ],
      color: palette.function,
    },
    {
      tag: [tags.typeName, tags.className, tags.namespace],
      color: palette.type,
    },
    {
      tag: [tags.propertyName, tags.attributeName],
      color: palette.property,
    },
    { tag: [tags.tagName], color: palette.tag },
    { tag: [tags.heading], fontWeight: "600", color: palette.heading },
    {
      tag: [tags.link, tags.url],
      color: palette.link,
      textDecoration: "underline",
    },
    { tag: [tags.meta, tags.annotation], color: palette.meta },
  ]);
}

const darkHighlightStyle = buildHighlightStyle(EDITOR_SYNTAX_PALETTES.dark);
const lightHighlightStyle = buildHighlightStyle(EDITOR_SYNTAX_PALETTES.light);

export interface TineEditorTypography {
  fontFamily: string;
  fontSize: number;
}

export function createTineEditorTheme(
  resolvedTheme: ResolvedTheme,
  typography: TineEditorTypography = {
    fontFamily: DEFAULT_CODE_FONT_FAMILY,
    fontSize: DEFAULT_CODE_FONT_SIZE,
  },
): Extension {
  const fontSize = clampCodeFontSize(typography.fontSize);
  const gutterFontSize = Math.max(10, fontSize - 1);
  const fontStack = resolveCodeFontStack(typography.fontFamily);

  return EditorView.theme(
    {
      "&": {
        color: "var(--tine-editor-text)",
        backgroundColor: "var(--tine-editor-bg)",
        height: "100%",
        fontSize: `${fontSize}px`,
      },
      ".cm-scroller": {
        overflow: "auto",
        fontFamily: fontStack,
        lineHeight: "1.55",
      },
      ".cm-content": {
        caretColor: "var(--tine-editor-caret)",
        padding: "4px 0",
      },
      ".cm-line": {
        padding: "0 8px 0 4px",
      },
      ".cm-gutters": {
        backgroundColor: "var(--tine-editor-gutter-bg)",
        color: "var(--tine-editor-gutter-text)",
        border: "none",
        borderRight: "1px solid var(--tine-editor-gutter-border)",
        fontSize: `${gutterFontSize}px`,
      },
      ".cm-lineNumbers .cm-gutterElement": {
        padding: "0 8px 0 6px",
        minWidth: "28px",
      },
      ".cm-activeLineGutter": {
        backgroundColor: "var(--tine-editor-active-gutter)",
        color: "var(--tine-editor-active-gutter-text)",
      },
      ".cm-activeLine": {
        backgroundColor: "var(--tine-editor-active-line)",
      },
      ".cm-cursor, .cm-dropCursor": {
        borderLeftColor: "var(--tine-editor-caret)",
      },
      "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
        {
          backgroundColor: "var(--tine-editor-selection)",
        },
      ".cm-searchMatch": {
        backgroundColor: "var(--tine-editor-search-match)",
        borderRadius: "2px",
      },
      ".cm-searchMatch.cm-searchMatch-selected": {
        backgroundColor: "var(--tine-editor-search-current)",
      },
      ".cm-foldPlaceholder": {
        backgroundColor: "var(--tine-editor-fold-bg)",
        border: "none",
        color: "var(--tine-editor-fold-text)",
      },
      ".cm-search": {
        backgroundColor: "var(--tine-editor-panel-bg)",
        borderBottom: "1px solid var(--tine-editor-panel-border)",
        color: "var(--tine-text)",
        padding: "5px 6px",
        gap: "4px",
        fontFamily: "var(--tine-font-ui)",
        fontSize: "var(--tine-text-caption)",
      },
      ".cm-search input, .cm-search button": {
        backgroundColor: "var(--tine-input-bg)",
        color: "var(--tine-text)",
        border: "1px solid var(--tine-input-border)",
        borderRadius: "4px",
        padding: "2px 6px",
        fontSize: "var(--tine-text-caption)",
      },
      ".cm-search button": {
        cursor: "pointer",
      },
      ".cm-search button:hover": {
        backgroundColor: "var(--tine-control-hover)",
      },
      ".cm-search label": {
        color: "var(--tine-text-muted)",
        fontSize: "var(--tine-text-caption)",
      },
      ".cm-panels": {
        backgroundColor: "var(--tine-editor-panel-bg)",
        color: "var(--tine-text)",
      },
      ".cm-tooltip": {
        backgroundColor: "var(--tine-editor-tooltip-bg)",
        border: "1px solid var(--tine-editor-tooltip-border)",
        color: "var(--tine-text)",
      },
      ".cm-conflict-block": {
        backgroundColor: "var(--tine-editor-conflict-block)",
      },
      ".cm-conflict-unresolved": {
        backgroundColor: "var(--tine-editor-conflict-unresolved)",
      },
      ".cm-conflict-resolved": {
        backgroundColor: "var(--tine-editor-conflict-resolved)",
      },
      ".cm-conflict-active": {
        backgroundColor: "var(--tine-editor-conflict-active-bg)",
        boxShadow: "inset 0 0 0 1px var(--tine-editor-conflict-active-ring)",
      },
      ".cm-pane-highlight": {
        backgroundColor: "var(--tine-editor-pane-highlight-bg)",
        boxShadow: "inset 2px 0 0 var(--tine-editor-pane-highlight-stripe)",
      },
      ".cm-pane-highlight-base": {
        backgroundColor: "var(--tine-editor-pane-base-bg)",
        boxShadow: "inset 2px 0 0 var(--tine-editor-pane-base-stripe)",
      },
    },
    { dark: resolvedTheme === "dark" },
  );
}

export function createTineHighlighting(resolvedTheme: ResolvedTheme): Extension {
  return syntaxHighlighting(
    resolvedTheme === "dark" ? darkHighlightStyle : lightHighlightStyle,
  );
}

export function createTineEditorAppearance(
  resolvedTheme: ResolvedTheme,
  typography: TineEditorTypography,
): Extension[] {
  return [
    createTineEditorTheme(resolvedTheme, typography),
    createTineHighlighting(resolvedTheme),
  ];
}
