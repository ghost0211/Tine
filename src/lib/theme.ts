import type {
  AppearanceSettings,
  ResolvedTheme,
  ThemeMode,
} from "@/lib/types";
import {
  clampCodeFontSize,
  clampUiFontSize,
  resolveCodeFontStack,
  resolveUiFontStack,
} from "@/lib/settingsModel";

export const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

/**
 * Semantic hex palette table mirrored by `src/index.css` for automated
 * completeness and WCAG contrast verification across Light and Dark themes.
 */
export const SEMANTIC_THEME_PALETTES: Record<
  ResolvedTheme,
  {
    bg: string;
    surface: string;
    surfaceSubtle: string;
    panel: string;
    chrome: string;
    popover: string;
    border: string;
    borderSubtle: string;
    borderStrong: string;
    textStrong: string;
    text: string;
    textSecondary: string;
    textMuted: string;
    textFaint: string;
    textDisabled: string;
    accent: string;
    accentHover: string;
    accentFg: string;
    accentText: string;
    accentIcon: string;
    successText: string;
    successIcon: string;
    warningText: string;
    warningIcon: string;
    dangerSolid: string;
    dangerFg: string;
    dangerText: string;
    dangerIcon: string;
    infoText: string;
    infoIcon: string;
    purpleText: string;
    purpleIcon: string;
    indigoText: string;
    diffAddText: string;
    diffDelText: string;
    diffContextText: string;
    diffHunkBg: string;
    diffHunkText: string;
    editorBg: string;
    editorText: string;
    editorGutterBg: string;
    editorGutterText: string;
    lanes: readonly string[];
  }
> = {
  dark: {
    bg: "#0b0f17",
    surface: "#111827",
    surfaceSubtle: "#0e1420",
    panel: "#0f1522",
    chrome: "#090d14",
    popover: "#131c2e",
    border: "#233044",
    borderSubtle: "#192334",
    borderStrong: "#36465f",
    textStrong: "#f8fafc",
    text: "#e2e8f0",
    textSecondary: "#cbd5e1",
    textMuted: "#94a3b8",
    textFaint: "#7b8ea8",
    textDisabled: "#64748b",
    accent: "#10b981",
    accentHover: "#34d399",
    accentFg: "#041b13",
    accentText: "#6ee7b7",
    accentIcon: "#34d399",
    successText: "#6ee7b7",
    successIcon: "#34d399",
    warningText: "#fde68a",
    warningIcon: "#fbbf24",
    dangerSolid: "#e11d48",
    dangerFg: "#ffffff",
    dangerText: "#fecdd3",
    dangerIcon: "#fb7185",
    infoText: "#bae6fd",
    infoIcon: "#38bdf8",
    purpleText: "#ddd6fe",
    purpleIcon: "#a78bfa",
    indigoText: "#c7d2fe",
    diffAddText: "#d1fae5",
    diffDelText: "#ffe4e6",
    diffContextText: "#cbd5e1",
    diffHunkBg: "#10283a",
    diffHunkText: "#7dd3fc",
    editorBg: "#0b0f17",
    editorText: "#e2e8f0",
    editorGutterBg: "#0f1522",
    editorGutterText: "#7b8ea8",
    lanes: [
      "#34d399",
      "#38bdf8",
      "#a78bfa",
      "#fbbf24",
      "#fb7185",
      "#2dd4bf",
      "#818cf8",
      "#f97316",
    ],
  },
  light: {
    bg: "#f4f6f9",
    surface: "#ffffff",
    surfaceSubtle: "#eef2f6",
    panel: "#f8fafc",
    chrome: "#e9eef5",
    popover: "#ffffff",
    border: "#d0dae6",
    borderSubtle: "#e1e7f0",
    borderStrong: "#aebccb",
    textStrong: "#0f172a",
    text: "#1e293b",
    textSecondary: "#334155",
    textMuted: "#475569",
    textFaint: "#55667b",
    textDisabled: "#8494a7",
    accent: "#047857",
    accentHover: "#065f46",
    accentFg: "#ffffff",
    accentText: "#065f46",
    accentIcon: "#059669",
    successText: "#065f46",
    successIcon: "#059669",
    warningText: "#92400e",
    warningIcon: "#b45309",
    dangerSolid: "#be123c",
    dangerFg: "#ffffff",
    dangerText: "#9f1239",
    dangerIcon: "#be123c",
    infoText: "#075985",
    infoIcon: "#0284c7",
    purpleText: "#5b21b6",
    purpleIcon: "#7c3aed",
    indigoText: "#3730a3",
    diffAddText: "#064e3b",
    diffDelText: "#881337",
    diffContextText: "#1e293b",
    diffHunkBg: "#e6f2fb",
    diffHunkText: "#0369a1",
    editorBg: "#ffffff",
    editorText: "#1e293b",
    editorGutterBg: "#f5f7fa",
    editorGutterText: "#55667b",
    lanes: [
      "#059669",
      "#0284c7",
      "#7c3aed",
      "#b45309",
      "#e11d48",
      "#0d9488",
      "#4f46e5",
      "#c2410c",
    ],
  },
};

export function resolveEffectiveTheme(
  mode: ThemeMode,
  systemTheme: ResolvedTheme,
): ResolvedTheme {
  return mode === "system" ? systemTheme : mode;
}

export function detectMediaSystemTheme(
  win: Pick<Window, "matchMedia"> | undefined = typeof window !== "undefined"
    ? window
    : undefined,
): ResolvedTheme {
  if (!win || typeof win.matchMedia !== "function") return "dark";
  try {
    return win.matchMedia(DARK_MEDIA_QUERY).matches ? "dark" : "light";
  } catch {
    return "dark";
  }
}

export function applyAppearanceToDocument(
  appearance: AppearanceSettings,
  resolvedTheme: ResolvedTheme,
  doc: Document | undefined = typeof document !== "undefined"
    ? document
    : undefined,
): void {
  if (!doc) return;
  const root = doc.documentElement;
  root.dataset.theme = resolvedTheme;
  root.dataset.themeMode = appearance.theme;
  root.classList.toggle("dark", resolvedTheme === "dark");
  root.classList.toggle("light", resolvedTheme === "light");
  root.style.colorScheme = resolvedTheme;
  root.style.setProperty(
    "--tine-font-ui",
    resolveUiFontStack(appearance.uiFontFamily),
  );
  root.style.setProperty(
    "--tine-font-code",
    resolveCodeFontStack(appearance.codeFontFamily),
  );
  root.style.setProperty(
    "--tine-ui-font-size",
    `${clampUiFontSize(appearance.uiFontSize)}px`,
  );
  root.style.setProperty(
    "--tine-code-font-size",
    `${clampCodeFontSize(appearance.codeFontSize)}px`,
  );
}

export interface MediaQueryListLike {
  matches: boolean;
  addEventListener?: (
    type: "change",
    listener: (event: { matches: boolean }) => void,
  ) => void;
  removeEventListener?: (
    type: "change",
    listener: (event: { matches: boolean }) => void,
  ) => void;
  addListener?: (listener: (event: { matches: boolean }) => void) => void;
  removeListener?: (listener: (event: { matches: boolean }) => void) => void;
}

export interface SystemThemeSubscriptionOptions {
  getMode: () => ThemeMode;
  isSyncingOverride?: () => boolean;
  onSystemThemeChange: (next: ResolvedTheme) => void;
  matchMediaFn?: (query: string) => MediaQueryListLike;
  subscribeDesktopTheme?: (
    callback: (theme: ResolvedTheme) => void,
  ) => Promise<() => void>;
}

/**
 * Subscribes to OS theme changes (`prefers-color-scheme` + optional Tauri
 * window theme events) while ignoring self-triggered events emitted when the
 * application actively overrides the window theme to Light or Dark.
 * Safe under React StrictMode double mount/unmount.
 */
export function subscribeSystemTheme(
  options: SystemThemeSubscriptionOptions,
): () => void {
  let disposed = false;
  const cleanups: (() => void)[] = [];

  const emitIfFollowingSystem = (next: ResolvedTheme) => {
    if (disposed) return;
    if (options.getMode() !== "system") return;
    if (options.isSyncingOverride?.()) return;
    options.onSystemThemeChange(next);
  };

  const mediaFn =
    options.matchMediaFn ??
    (typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? (q: string) => window.matchMedia(q)
      : null);

  if (mediaFn) {
    try {
      const mql = mediaFn(DARK_MEDIA_QUERY);
      const onChange = (event: { matches: boolean }) => {
        emitIfFollowingSystem(event.matches ? "dark" : "light");
      };
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", onChange);
        cleanups.push(() => mql.removeEventListener?.("change", onChange));
      } else if (typeof mql.addListener === "function") {
        mql.addListener(onChange);
        cleanups.push(() => mql.removeListener?.(onChange));
      }
    } catch {
      // Ignore matchMedia errors in restricted environments.
    }
  }

  if (options.subscribeDesktopTheme) {
    let unlistenFn: (() => void) | null = null;
    void options
      .subscribeDesktopTheme((theme) => {
        emitIfFollowingSystem(theme);
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenFn = unlisten;
        }
      })
      .catch(() => {});
    cleanups.push(() => {
      if (unlistenFn) {
        unlistenFn();
        unlistenFn = null;
      }
    });
  }

  return () => {
    if (disposed) return;
    disposed = true;
    for (const cleanup of cleanups) {
      cleanup();
    }
    cleanups.length = 0;
  };
}

/** Parse `#rrggbb` into RGB [0..255] components. */
export function parseHexColor(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Expected 6-digit hex color, got '${hex}'`);
  }
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

/** WCAG 2.1 relative luminance for a 6-digit hex color. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexColor(hex).map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.1 contrast ratio between two 6-digit hex colors (1..21). */
export function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const l1 = relativeLuminance(foregroundHex);
  const l2 = relativeLuminance(backgroundHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}
