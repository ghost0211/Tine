/// <reference types="node" />
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { laneColor } from "./format";
import {
  blameColumnMetrics,
  blameRowHeight,
  commitGraphRowHeight,
  diffHunkRowHeight,
  diffLineNumberWidth,
  diffLineRowHeight,
  historyListRowHeight,
  lfsFileRowHeight,
} from "./layoutMetrics";
import {
  MAX_CODE_FONT_SIZE,
  MAX_UI_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_UI_FONT_SIZE,
  defaultAppearanceSettings,
} from "./settingsModel";
import {
  SEMANTIC_THEME_PALETTES,
  applyAppearanceToDocument,
  contrastRatio,
  resolveEffectiveTheme,
  subscribeSystemTheme,
  type MediaQueryListLike,
} from "./theme";
import type { ResolvedTheme, ThemeMode } from "./types";

function extractCssCustomProperties(block: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const rx = /(--tine-[a-z0-9-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = rx.exec(block)) !== null) {
    vars[match[1]] = match[2].trim();
  }
  return vars;
}

describe("theme resolution and OS listeners", () => {
  it("resolves effective theme for system, light, and dark modes", () => {
    expect(resolveEffectiveTheme("system", "dark")).toBe("dark");
    expect(resolveEffectiveTheme("system", "light")).toBe("light");
    expect(resolveEffectiveTheme("light", "dark")).toBe("light");
    expect(resolveEffectiveTheme("dark", "light")).toBe("dark");
  });

  it("applies data-theme, color-scheme, classes, and typography vars to document", () => {
    const classes = new Set<string>();
    const styleProps = new Map<string, string>();
    const styleObj = {
      colorScheme: "",
      setProperty: (key: string, value: string) => {
        styleProps.set(key, value);
      },
    };
    const root = {
      dataset: {} as Record<string, string>,
      classList: {
        toggle: (name: string, force?: boolean) => {
          if (force) classes.add(name);
          else classes.delete(name);
          return classes.has(name);
        },
      },
      style: styleObj,
    };
    const fakeDoc = { documentElement: root } as unknown as Document;

    applyAppearanceToDocument(
      {
        ...defaultAppearanceSettings(),
        theme: "light",
        uiFontFamily: "inter",
        uiFontSize: 15,
        codeFontFamily: "jetbrains-mono",
        codeFontSize: 14,
      },
      "light",
      fakeDoc,
    );

    expect(root.dataset.theme).toBe("light");
    expect(root.dataset.themeMode).toBe("light");
    expect(styleObj.colorScheme).toBe("light");
    expect(classes.has("light")).toBe(true);
    expect(classes.has("dark")).toBe(false);
    expect(styleProps.get("--tine-ui-font-size")).toBe("15px");
    expect(styleProps.get("--tine-code-font-size")).toBe("14px");
    expect(styleProps.get("--tine-font-ui")).toContain('"Inter"');
    expect(styleProps.get("--tine-font-code")).toContain('"JetBrains Mono"');
  });

  it("tracks OS theme changes only in System mode and cleans up listeners safely (StrictMode-safe)", async () => {
    let mode: ThemeMode = "system";
    let syncing = false;
    const changes: ResolvedTheme[] = [];
    const mediaListeners = new Set<(event: { matches: boolean }) => void>();
    const mql: MediaQueryListLike = {
      matches: true,
      addEventListener: (_type, listener) => {
        mediaListeners.add(listener);
      },
      removeEventListener: (_type, listener) => {
        mediaListeners.delete(listener);
      },
    };

    const desktopHook: { callback: ((theme: ResolvedTheme) => void) | null } = {
      callback: null,
    };
    const unlistenDesktop = vi.fn(() => {
      desktopHook.callback = null;
    });

    const unsubscribe = subscribeSystemTheme({
      getMode: () => mode,
      isSyncingOverride: () => syncing,
      onSystemThemeChange: (next) => changes.push(next),
      matchMediaFn: () => mql,
      subscribeDesktopTheme: async (cb) => {
        desktopHook.callback = cb;
        return unlistenDesktop;
      },
    });

    await Promise.resolve();
    expect(mediaListeners.size).toBe(1);
    expect(desktopHook.callback).not.toBeNull();

    // System mode receives OS dark -> light -> dark transitions
    for (const listener of mediaListeners) listener({ matches: false });
    expect(changes).toEqual(["light"]);

    // Fixed mode ignores both matchMedia and desktop theme events
    mode = "dark";
    for (const listener of mediaListeners) listener({ matches: true });
    desktopHook.callback?.("light");
    expect(changes).toEqual(["light"]);

    // Returning to System resumes receiving OS changes, except while syncing override
    mode = "system";
    syncing = true;
    for (const listener of mediaListeners) listener({ matches: true });
    expect(changes).toEqual(["light"]);

    syncing = false;
    desktopHook.callback?.("dark");
    expect(changes).toEqual(["light", "dark"]);

    // Cleanup removes all subscriptions cleanly (idempotent)
    unsubscribe();
    unsubscribe();
    expect(mediaListeners.size).toBe(0);
    expect(unlistenDesktop).toHaveBeenCalledTimes(1);
  });

  it("cleans up late-resolving desktop theme listener after StrictMode immediate unmount", async () => {
    let resolveUnlisten!: (fn: () => void) => void;
    const unlisten = vi.fn();
    const unsubscribe = subscribeSystemTheme({
      getMode: () => "system",
      onSystemThemeChange: () => {},
      matchMediaFn: () => ({ matches: true }),
      subscribeDesktopTheme: () =>
        new Promise((resolve) => {
          resolveUnlisten = resolve;
        }),
    });

    // Unmount immediately before async desktop subscription settles
    unsubscribe();
    resolveUnlisten(unlisten);
    await Promise.resolve();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});

describe("semantic CSS tokens and WCAG contrast", () => {
  const cssPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../index.css",
  );
  const css = fs.readFileSync(cssPath, "utf8");

  it("defines complete matching Light and Dark token sets in src/index.css", () => {
    const darkMatch = css.match(/:root,\s*:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/);
    const lightMatch = css.match(/:root\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/);
    const fallbackMatch = css.match(/@media \(prefers-color-scheme: light\)\s*\{[\s\S]*?:root:not\(\[data-theme="dark"\]\):not\(\[data-theme="light"\]\)\s*\{([\s\S]*?)\n  \}/);

    expect(darkMatch).not.toBeNull();
    expect(lightMatch).not.toBeNull();
    expect(fallbackMatch).not.toBeNull();

    const darkVars = extractCssCustomProperties(darkMatch![1]);
    const lightVars = extractCssCustomProperties(lightMatch![1]);
    const fallbackVars = extractCssCustomProperties(fallbackMatch![1]);

    // Shared typography vars live only in :root; every color/surface/theme token must exist in both themes.
    const sharedTypographyVars = new Set([
      "--tine-font-ui",
      "--tine-font-code",
      "--tine-ui-font-size",
      "--tine-code-font-size",
      "--tine-text-micro",
      "--tine-text-caption",
      "--tine-text-xs",
      "--tine-text-sm",
      "--tine-text-base",
      "--tine-text-lg",
      "--tine-text-xl",
    ]);

    const darkThemeTokens = Object.keys(darkVars).filter(
      (key) => !sharedTypographyVars.has(key),
    );
    const lightThemeTokens = Object.keys(lightVars);

    const missingInLight = darkThemeTokens.filter((key) => !(key in lightVars));
    const missingInDark = lightThemeTokens.filter((key) => !(key in darkVars));
    expect(missingInLight).toEqual([]);
    expect(missingInDark).toEqual([]);

    // First-paint light fallback covers core background and text tokens
    expect(fallbackVars["--tine-bg"]).toBe(lightVars["--tine-bg"]);
    expect(fallbackVars["--tine-text"]).toBe(lightVars["--tine-text"]);

    // Verify SEMANTIC_THEME_PALETTES stays in sync with src/index.css
    const cssVarMap: Array<[string, keyof (typeof SEMANTIC_THEME_PALETTES)["dark"]]> = [
      ["--tine-bg", "bg"],
      ["--tine-surface", "surface"],
      ["--tine-panel", "panel"],
      ["--tine-chrome", "chrome"],
      ["--tine-text-strong", "textStrong"],
      ["--tine-text", "text"],
      ["--tine-text-secondary", "textSecondary"],
      ["--tine-text-muted", "textMuted"],
      ["--tine-text-faint", "textFaint"],
      ["--tine-accent", "accent"],
      ["--tine-accent-fg", "accentFg"],
      ["--tine-danger-solid", "dangerSolid"],
      ["--tine-danger-fg", "dangerFg"],
      ["--tine-editor-bg", "editorBg"],
      ["--tine-editor-text", "editorText"],
      ["--tine-editor-gutter-bg", "editorGutterBg"],
      ["--tine-editor-gutter-text", "editorGutterText"],
    ];
    for (const [cssVar, key] of cssVarMap) {
      expect(darkVars[cssVar]).toBe(SEMANTIC_THEME_PALETTES.dark[key]);
      expect(lightVars[cssVar]).toBe(SEMANTIC_THEME_PALETTES.light[key]);
    }
    for (let i = 0; i < 8; i++) {
      expect(darkVars[`--tine-lane-${i}`]).toBe(SEMANTIC_THEME_PALETTES.dark.lanes[i]);
      expect(lightVars[`--tine-lane-${i}`]).toBe(SEMANTIC_THEME_PALETTES.light.lanes[i]);
    }
  });

  it("meets WCAG AA contrast for representative text, buttons, diff, editor, and commit graph lanes", () => {
    for (const theme of ["dark", "light"] as const) {
      const p = SEMANTIC_THEME_PALETTES[theme];

      // Core text hierarchy on bg, surface, and panel (>= 4.5:1)
      for (const surface of [p.bg, p.surface, p.panel]) {
        expect(contrastRatio(p.textStrong, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(p.text, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(p.textSecondary, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(p.textMuted, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(p.textFaint, surface)).toBeGreaterThanOrEqual(4.5);
      }

      // Primary & destructive buttons (>= 4.5:1)
      expect(contrastRatio(p.accentFg, p.accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.dangerFg, p.dangerSolid)).toBeGreaterThanOrEqual(4.5);

      // Status text tokens on primary background & surface (>= 4.5:1)
      for (const statusText of [
        p.accentText,
        p.successText,
        p.warningText,
        p.dangerText,
        p.infoText,
        p.purpleText,
        p.indigoText,
      ]) {
        expect(contrastRatio(statusText, p.bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(statusText, p.surface)).toBeGreaterThanOrEqual(4.5);
      }

      // Diff & CodeMirror surfaces (>= 4.5:1)
      expect(contrastRatio(p.diffContextText, p.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.diffHunkText, p.diffHunkBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.editorText, p.editorBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.editorGutterText, p.editorGutterBg)).toBeGreaterThanOrEqual(4.5);

      // All 8 commit graph lane strokes meet WCAG graphical contrast (>= 3.0:1 on bg)
      expect(p.lanes).toHaveLength(8);
      expect(new Set(p.lanes).size).toBe(8);
      for (const lane of p.lanes) {
        expect(contrastRatio(lane, p.bg)).toBeGreaterThanOrEqual(3.0);
      }
    }
  });
});

describe("commit graph colors and font-responsive virtual layout metrics", () => {
  it("maps commit graph lanes to 8 semantic CSS variables with safe wrapping", () => {
    const distinct = new Set(Array.from({ length: 8 }, (_, i) => laneColor(i)));
    expect(distinct.size).toBe(8);
    expect(laneColor(0)).toBe("var(--tine-lane-0)");
    expect(laneColor(7)).toBe("var(--tine-lane-7)");
    expect(laneColor(8)).toBe("var(--tine-lane-0)");
    expect(laneColor(-1)).toBe("var(--tine-lane-7)");
  });

  it("preserves exact compact defaults and scales monotonically without clipping", () => {
    // Exact existing pixel heights at defaults (13px UI / 12px Code)
    expect(commitGraphRowHeight(13)).toBe(32);
    expect(diffLineRowHeight(12)).toBe(21);
    expect(diffHunkRowHeight(12, 13)).toBe(28);
    expect(diffLineNumberWidth(12)).toBe(44);
    expect(blameRowHeight(12, 13)).toBe(22);
    expect(historyListRowHeight(13)).toBe(58);
    expect(lfsFileRowHeight(13)).toBe(40);

    // Monotonic scaling across UI font range (11..18px)
    let prevGraph = 0;
    let prevHistory = 0;
    let prevLfs = 0;
    for (let ui = MIN_UI_FONT_SIZE; ui <= MAX_UI_FONT_SIZE; ui++) {
      const graph = commitGraphRowHeight(ui);
      const history = historyListRowHeight(ui);
      const lfs = lfsFileRowHeight(ui);
      expect(graph).toBeGreaterThanOrEqual(prevGraph);
      expect(graph).toBeGreaterThanOrEqual(ui + 14);
      expect(history).toBeGreaterThanOrEqual(prevHistory);
      expect(history).toBeGreaterThanOrEqual(ui * 3 + 12);
      expect(lfs).toBeGreaterThanOrEqual(prevLfs);
      expect(lfs).toBeGreaterThanOrEqual(ui * 2 + 10);
      prevGraph = graph;
      prevHistory = history;
      prevLfs = lfs;
    }

    // Monotonic scaling across Code font range (10..24px)
    let prevDiff = 0;
    let prevHunk = 0;
    let prevLineW = 0;
    let prevBlame = 0;
    let prevBlameMeta = 0;
    for (let code = MIN_CODE_FONT_SIZE; code <= MAX_CODE_FONT_SIZE; code++) {
      const diff = diffLineRowHeight(code);
      const hunk = diffHunkRowHeight(code, 13);
      const lineW = diffLineNumberWidth(code);
      const blame = blameRowHeight(code, 13);
      const meta = blameColumnMetrics(13, code);
      expect(diff).toBeGreaterThanOrEqual(prevDiff);
      expect(diff).toBeGreaterThanOrEqual(code + 6);
      expect(hunk).toBeGreaterThanOrEqual(prevHunk);
      expect(lineW).toBeGreaterThanOrEqual(prevLineW);
      expect(blame).toBeGreaterThanOrEqual(prevBlame);
      expect(blame).toBeGreaterThanOrEqual(code + 6);
      expect(meta.totalMeta).toBe(meta.author + meta.date + meta.commit + meta.line);
      expect(meta.totalMeta).toBeGreaterThanOrEqual(prevBlameMeta);
      prevDiff = diff;
      prevHunk = hunk;
      prevLineW = lineW;
      prevBlame = blame;
      prevBlameMeta = meta.totalMeta;
    }
  });
});
