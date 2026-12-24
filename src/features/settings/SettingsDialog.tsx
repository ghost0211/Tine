import {
  AlertCircle,
  AlertTriangle,
  Check,
  Code2,
  GitBranch,
  Keyboard,
  Loader2,
  Minus,
  Monitor,
  Moon,
  Palette,
  Plus,
  RotateCcw,
  Settings,
  Sun,
  Tag,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { isShortcutRecorderActive } from "@/commands/commandContext";
import { EDITOR_SYNTAX_PALETTES } from "@/features/conflict/editorTheme";
import {
  appearanceEqual,
  CODE_FONT_PRESETS,
  DEFAULT_CODE_FONT_SIZE,
  DEFAULT_UI_FONT_SIZE,
  defaultAppearanceSettings,
  hasCustomShortcutOverrides,
  isCodeFontPreset,
  isUiFontPreset,
  MAX_CODE_FONT_SIZE,
  MAX_UI_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_UI_FONT_SIZE,
  resolveCodeFontStack,
  resolveUiFontStack,
  shortcutsEqual,
  UI_FONT_PRESETS,
} from "@/lib/settingsModel";
import type { ResolvedTheme, ThemeMode } from "@/lib/types";
import {
  useCommandShortcutLabel,
  useSettingsStore,
  type SettingsCategoryId,
} from "@/stores/settingsStore";
import { KeyboardShortcutsPanel } from "./KeyboardShortcutsPanel";
import {
  ACTIVE_SETTINGS_CATEGORIES,
  SETTINGS_COPY,
} from "./settingsRegistry";

interface SettingsDialogProps {
  onClose: () => void;
}

const THEME_OPTIONS: readonly {
  mode: ThemeMode;
  label: string;
  description: string;
}[] = [
  {
    mode: "system",
    label: "System",
    description: "Follows your OS light or dark setting automatically",
  },
  {
    mode: "light",
    label: "Light",
    description: "Soft neutral light surfaces with high-contrast text",
  },
  {
    mode: "dark",
    label: "Dark",
    description: "Signature deep slate-blue workspace for low-glare coding",
  },
];

function ThemePreviewSwatch({
  mode,
  systemTheme,
}: {
  mode: ThemeMode;
  systemTheme: ResolvedTheme;
}) {
  if (mode === "system") {
    return (
      <div
        aria-hidden="true"
        className="relative flex h-12 w-full overflow-hidden rounded-md border border-border"
      >
        <div className="flex w-1/2 flex-col bg-[#f4f6f9] p-1.5">
          <div className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-[#059669]" />
            <span className="h-1.5 w-8 rounded bg-[#cbd5e1]" />
          </div>
          <div className="mt-1.5 space-y-1">
            <div className="h-1.5 w-10 rounded bg-[#0f172a]/70" />
            <div className="h-1.5 w-7 rounded bg-[#475569]/50" />
          </div>
        </div>
        <div className="flex w-1/2 flex-col border-l border-border bg-[#0b0f17] p-1.5">
          <div className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-[#34d399]" />
            <span className="h-1.5 w-8 rounded bg-[#334155]" />
          </div>
          <div className="mt-1.5 space-y-1">
            <div className="h-1.5 w-10 rounded bg-[#e2e8f0]/80" />
            <div className="h-1.5 w-7 rounded bg-[#94a3b8]/50" />
          </div>
        </div>
        <span className="absolute right-1 bottom-1 rounded bg-popover/90 px-1 py-0.2 text-[9px] font-medium text-text-muted shadow-xs">
          OS: {systemTheme === "dark" ? "Dark" : "Light"}
        </span>
      </div>
    );
  }

  const isDark = mode === "dark";
  return (
    <div
      aria-hidden="true"
      className="flex h-12 w-full overflow-hidden rounded-md border border-border"
      style={{ backgroundColor: isDark ? "#0b0f17" : "#f4f6f9" }}
    >
      <div
        className="w-6 shrink-0 border-r p-1"
        style={{
          backgroundColor: isDark ? "#0f1522" : "#e9eef5",
          borderColor: isDark ? "#233044" : "#d0dae6",
        }}
      >
        <div
          className="h-1.5 w-full rounded"
          style={{ backgroundColor: isDark ? "#34d399" : "#047857" }}
        />
        <div
          className="mt-1.5 h-1.5 w-3 rounded"
          style={{ backgroundColor: isDark ? "#334155" : "#94a3b8" }}
        />
        <div
          className="mt-1 h-1.5 w-4 rounded"
          style={{ backgroundColor: isDark ? "#334155" : "#94a3b8" }}
        />
      </div>
      <div className="flex flex-1 flex-col justify-between p-1.5">
        <div className="flex items-center gap-1.5">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: isDark ? "#38bdf8" : "#0284c7" }}
          />
          <span
            className="h-1.5 w-12 rounded"
            style={{ backgroundColor: isDark ? "#e2e8f0" : "#1e293b" }}
          />
          <span
            className="ml-auto h-1.5 w-5 rounded"
            style={{ backgroundColor: isDark ? "#64748b" : "#64748b" }}
          />
        </div>
        <div className="flex items-center gap-1.5">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: isDark ? "#34d399" : "#059669" }}
          />
          <span
            className="h-1.5 w-14 rounded"
            style={{ backgroundColor: isDark ? "#94a3b8" : "#475569" }}
          />
        </div>
        <div className="flex items-center gap-1">
          <span
            className="h-1.5 w-8 rounded"
            style={{
              backgroundColor: isDark
                ? "rgba(16, 185, 129, 0.35)"
                : "rgba(4, 120, 87, 0.25)",
            }}
          />
          <span
            className="h-1.5 w-6 rounded"
            style={{
              backgroundColor: isDark
                ? "rgba(244, 63, 94, 0.35)"
                : "rgba(190, 18, 60, 0.22)",
            }}
          />
        </div>
      </div>
    </div>
  );
}

export function SettingsDialog({ onClose }: SettingsDialogProps) {
  const appearance = useSettingsStore((s) => s.appearance);
  const persisted = useSettingsStore((s) => s.persisted);
  const shortcuts = useSettingsStore((s) => s.shortcuts);
  const persistedShortcuts = useSettingsStore((s) => s.persistedShortcuts);
  const systemTheme = useSettingsStore((s) => s.systemTheme);
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const activeCategory = useSettingsStore((s) => s.activeCategory);
  const canSave = useSettingsStore((s) => s.loaded && !s.loading && s.canSave);
  const saveDisabledReason = useSettingsStore((s) => s.saveDisabledReason);
  const loadNotice = useSettingsStore((s) => s.loadNotice);
  const saveStatus = useSettingsStore((s) => s.saveStatus);
  const saveError = useSettingsStore((s) => s.saveError);
  const settingsShortcutLabel = useCommandShortcutLabel("app.openSettings");

  const setActiveCategory = useSettingsStore((s) => s.setActiveCategory);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const updateAppearance = useSettingsStore((s) => s.updateAppearance);
  const resetAppearance = useSettingsStore((s) => s.resetAppearance);
  const resetAllShortcuts = useSettingsStore((s) => s.resetAllShortcuts);
  const retrySave = useSettingsStore((s) => s.retrySave);
  const revertToPersisted = useSettingsStore((s) => s.revertToPersisted);
  const clearLoadNotice = useSettingsStore((s) => s.clearLoadNotice);
  const flushPendingSave = useSettingsStore((s) => s.flushPendingSave);

  const [confirmResetShortcuts, setConfirmResetShortcuts] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const navRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const requestClose = useCallback(() => {
    void flushPendingSave();
    onCloseRef.current();
  }, [flushPendingSave]);

  // Capture previously focused element and restore focus when dialog closes.
  useEffect(() => {
    const active = document.activeElement;
    const activeTab = navRefs.current[useSettingsStore.getState().activeCategory];
    activeTab?.focus();
    return () => {
      if (active instanceof HTMLElement && active.isConnected) active.focus();
    };
  }, []);

  // Ensure activeCategory points to an enabled category.
  const currentCategory = useMemo(
    () =>
      ACTIVE_SETTINGS_CATEGORIES.find((cat) => cat.id === activeCategory) ??
      ACTIVE_SETTINGS_CATEGORIES[0],
    [activeCategory],
  );

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (isShortcutRecorderActive()) return;
      if (event.key === "Tab" || event.key === "ISO_Left_Tab") {
        const controls = dialogRef.current?.querySelectorAll<HTMLElement>(
          "button:enabled:not([tabindex='-1']), select:enabled, input:enabled",
        );
        if (!controls?.length) return;
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (document.activeElement === (event.shiftKey ? first : last) ||
            !dialogRef.current?.contains(document.activeElement)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (confirmResetShortcuts) {
          setConfirmResetShortcuts(false);
          return;
        }
        requestClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [confirmResetShortcuts, requestClose]);

  const handleCategoryKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    const count = ACTIVE_SETTINGS_CATEGORIES.length;
    if (count <= 1) return;
    let next = -1;
    if (event.key === "ArrowDown") next = (index + 1) % count;
    else if (event.key === "ArrowUp") next = (index - 1 + count) % count;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = count - 1;
    if (next < 0) return;
    event.preventDefault();
    const target = ACTIVE_SETTINGS_CATEGORIES[next];
    if (target) {
      setActiveCategory(target.id);
      navRefs.current[target.id]?.focus();
    }
  };

  const defaults = useMemo(() => defaultAppearanceSettings(), []);
  const isAtDefaults = appearanceEqual(appearance, defaults);
  const hasCustomShortcuts = useMemo(
    () => hasCustomShortcutOverrides(shortcuts),
    [shortcuts],
  );
  const hasUnsavedDiff =
    !appearanceEqual(appearance, persisted) ||
    !shortcutsEqual(shortcuts, persistedShortcuts);
  const syntaxPalette = EDITOR_SYNTAX_PALETTES[resolvedTheme];
  const uiFontStack = resolveUiFontStack(appearance.uiFontFamily);
  const codeFontStack = resolveCodeFontStack(appearance.codeFontFamily);

  const categoryIcon = (id: SettingsCategoryId) => {
    switch (id) {
      case "code":
        return <Code2 className="h-4 w-4 shrink-0" />;
      case "shortcuts":
        return <Keyboard className="h-4 w-4 shrink-0" />;
      default:
        return <Palette className="h-4 w-4 shrink-0" />;
    }
  };

  const categorySubtitle = (id: SettingsCategoryId) => {
    switch (id) {
      case "code":
        return "Editor & Diff font";
      case "shortcuts":
        return "Key bindings & conflicts";
      default:
        return "Theme & UI font";
    }
  };

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center bg-overlay p-3 sm:p-5"
      role="presentation"
      data-tine-modal="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tine-settings-title"
        className="flex h-[min(86vh,680px)] w-full max-w-[960px] flex-col overflow-hidden rounded-xl border border-border-strong bg-panel text-xs text-text shadow-2xl"
      >
        {/* Header */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-chrome px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-accent-border bg-accent-soft text-accent-icon">
              <Settings className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2
                id="tine-settings-title"
                className="truncate text-sm font-semibold text-text-strong"
              >
                {SETTINGS_COPY.dialogTitle}
              </h2>
              <p className="truncate text-caption text-text-muted">
                {SETTINGS_COPY.dialogSubtitle}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {settingsShortcutLabel && (
              <kbd className="hidden rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-micro text-text-muted sm:inline">
                {settingsShortcutLabel}
              </kbd>
            )}
            <button
              type="button"
              onClick={requestClose}
              aria-label="Close settings"
              title="Close (Esc)"
              className="rounded-md p-1.5 text-text-muted transition hover:bg-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Diagnostic / error notices */}
        {(loadNotice || saveError) && (
          <div className="shrink-0 space-y-0 border-b border-border">
            {loadNotice && (
              <div
                role="status"
                className="flex items-start justify-between gap-3 bg-warning-soft px-4 py-2 text-caption text-warning-text"
              >
                <div className="flex min-w-0 items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
                  <p className="min-w-0 break-words">{loadNotice}</p>
                </div>
                {canSave && (
                  <button
                    type="button"
                    onClick={clearLoadNotice}
                    className="shrink-0 rounded px-1.5 py-0.5 text-caption font-medium hover:bg-hover"
                  >
                    Dismiss
                  </button>
                )}
              </div>
            )}
            {saveError && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 bg-danger-soft px-4 py-2 text-caption text-danger-text"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger-icon" />
                  <p className="min-w-0 break-words">{saveError}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {hasUnsavedDiff && (
                    <button
                      type="button"
                      onClick={revertToPersisted}
                      className="rounded border border-danger-border bg-surface px-2 py-0.5 text-caption font-medium text-text hover:bg-control-hover"
                    >
                      {SETTINGS_COPY.revertLabel}
                    </button>
                  )}
                  {canSave && (
                    <button
                      type="button"
                      onClick={() => void retrySave()}
                      className="rounded bg-danger-solid px-2 py-0.5 text-caption font-medium text-danger-fg hover:bg-danger-solid-hover"
                    >
                      {SETTINGS_COPY.retryLabel}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Body: Left navigation + Right content */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav
            role="tablist"
            aria-label="Settings categories"
            aria-orientation="vertical"
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-surface-subtle p-2 sm:w-60 sm:flex-col sm:overflow-y-auto sm:border-r sm:border-b-0"
          >
            {ACTIVE_SETTINGS_CATEGORIES.map((category, index) => {
              const selected = category.id === currentCategory.id;
              return (
                <button
                  key={category.id}
                  ref={(node) => {
                    navRefs.current[category.id] = node;
                  }}
                  id={`settings-tab-${category.id}`}
                  role="tab"
                  type="button"
                  aria-selected={selected}
                  aria-controls={`settings-panel-${category.id}`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActiveCategory(category.id)}
                  onKeyDown={(event) => handleCategoryKeyDown(event, index)}
                  className={`flex shrink-0 items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                    selected
                      ? "border-selected-border bg-selected font-medium text-text-strong"
                      : "border-transparent text-text-secondary hover:bg-hover hover:text-text-strong"
                  }`}
                >
                  <span
                    className={
                      selected ? "text-accent-icon" : "text-text-muted"
                    }
                  >
                    {categoryIcon(category.id)}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs">
                      {category.label}
                    </span>
                    <span className="hidden truncate text-micro font-normal text-text-faint sm:block">
                      {categorySubtitle(category.id)}
                    </span>
                  </span>
                </button>
              );
            })}
          </nav>

          {currentCategory.id === "shortcuts" ? (
            <div
              id={`settings-panel-${currentCategory.id}`}
              role="tabpanel"
              aria-labelledby={`settings-tab-${currentCategory.id}`}
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-4 sm:p-5"
            >
              <KeyboardShortcutsPanel disabled={!canSave} />
            </div>
          ) : (
          <fieldset
            disabled={!canSave}
            id={`settings-panel-${currentCategory.id}`}
            role="tabpanel"
            aria-labelledby={`settings-tab-${currentCategory.id}`}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 sm:p-5"
          >
            {currentCategory.id === "appearance" ? (
              <div className="space-y-6">
                <div>
                  <h3 className="text-sm font-semibold text-text-strong">
                    Appearance
                  </h3>
                  <p className="mt-0.5 text-caption text-text-muted">
                    Customize the application theme and interface typography. Changes apply immediately without interrupting open repositories.
                  </p>
                </div>

                {/* Theme Mode Selection */}
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h4 className="text-xs font-semibold text-text-strong">
                        Color Theme
                      </h4>
                      <p className="text-caption text-text-muted">
                        Choose between automatic OS synchronization or a fixed light/dark palette.
                      </p>
                    </div>
                    <span className="shrink-0 rounded-md border border-border bg-surface px-2 py-0.5 text-micro font-medium text-text-secondary">
                      Active: {resolvedTheme === "dark" ? "Dark" : "Light"}
                    </span>
                  </div>

                  <div
                    role="radiogroup"
                    aria-label="Color theme"
                    className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
                  >
                    {THEME_OPTIONS.map((option) => {
                      const active = appearance.theme === option.mode;
                      const Icon =
                        option.mode === "system"
                          ? Monitor
                          : option.mode === "light"
                            ? Sun
                            : Moon;
                      return (
                        <button
                          key={option.mode}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          data-theme-option={option.mode}
                          onClick={() => setTheme(option.mode)}
                          className={`flex flex-col gap-2 rounded-lg border p-2.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                            active
                              ? "border-accent bg-selected shadow-xs"
                              : "border-border bg-surface hover:border-border-strong hover:bg-control-hover"
                          }`}
                        >
                          <ThemePreviewSwatch
                            mode={option.mode}
                            systemTheme={systemTheme}
                          />
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-strong">
                              <Icon className="h-3.5 w-3.5 text-accent-icon" />
                              {option.label}
                            </span>
                            {active && (
                              <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-accent text-accent-fg">
                                <Check className="h-2.5 w-2.5" />
                              </span>
                            )}
                          </div>
                          <p className="text-micro leading-relaxed text-text-muted">
                            {option.description}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* UI Typography */}
                <section className="space-y-3 border-t border-border pt-5">
                  <div>
                    <h4 className="text-xs font-semibold text-text-strong">
                      Interface Typography
                    </h4>
                    <p className="text-caption text-text-muted">
                      Controls menus, toolbars, commit lists, dialogs, and status labels.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="settings-ui-font-family"
                        className="block text-caption font-medium text-text-secondary"
                      >
                        UI Font Family
                      </label>
                      <select
                        id="settings-ui-font-family"
                        value={appearance.uiFontFamily}
                        onChange={(event) =>
                          updateAppearance({ uiFontFamily: event.target.value })
                        }
                        className="w-full rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 text-xs text-text outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                      >
                        {UI_FONT_PRESETS.map((preset) => (
                          <option key={preset.id} value={preset.id}>
                            {preset.label}
                          </option>
                        ))}
                        {!isUiFontPreset(appearance.uiFontFamily) && (
                          <option value={appearance.uiFontFamily}>
                            Custom ({appearance.uiFontFamily})
                          </option>
                        )}
                      </select>
                      <p className="text-micro text-text-faint">
                        {UI_FONT_PRESETS.find(
                          (item) => item.id === appearance.uiFontFamily,
                        )?.description ??
                          "Custom font family with system & CJK fallback stack."}
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="settings-ui-font-size"
                          className="text-caption font-medium text-text-secondary"
                        >
                          UI Font Size
                        </label>
                        <div className="flex items-center gap-2">
                          {appearance.uiFontSize !== DEFAULT_UI_FONT_SIZE && (
                            <button
                              type="button"
                              onClick={() =>
                                updateAppearance({
                                  uiFontSize: DEFAULT_UI_FONT_SIZE,
                                })
                              }
                              className="text-micro text-accent-text hover:underline"
                            >
                              Reset ({DEFAULT_UI_FONT_SIZE}px)
                            </button>
                          )}
                          <span className="min-w-[3.2rem] rounded border border-border bg-surface px-1.5 py-0.5 text-center font-mono text-caption font-semibold text-text-strong">
                            {appearance.uiFontSize} px
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          aria-label="Decrease UI font size"
                          disabled={appearance.uiFontSize <= MIN_UI_FONT_SIZE}
                          onClick={() =>
                            updateAppearance({
                              uiFontSize: Math.max(
                                MIN_UI_FONT_SIZE,
                                appearance.uiFontSize - 1,
                              ),
                            })
                          }
                          className="rounded-md border border-border-strong bg-control-bg p-1.5 text-text-secondary hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <input
                          id="settings-ui-font-size"
                          type="range"
                          min={MIN_UI_FONT_SIZE}
                          max={MAX_UI_FONT_SIZE}
                          step={1}
                          value={appearance.uiFontSize}
                          onChange={(event) =>
                            updateAppearance(
                              { uiFontSize: Number(event.target.value) },
                              { debounceMs: 120 },
                            )
                          }
                          className="flex-1 cursor-pointer"
                        />
                        <button
                          type="button"
                          aria-label="Increase UI font size"
                          disabled={appearance.uiFontSize >= MAX_UI_FONT_SIZE}
                          onClick={() =>
                            updateAppearance({
                              uiFontSize: Math.min(
                                MAX_UI_FONT_SIZE,
                                appearance.uiFontSize + 1,
                              ),
                            })
                          }
                          className="rounded-md border border-border-strong bg-control-bg p-1.5 text-text-secondary hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                      <div className="flex justify-between font-mono text-micro text-text-faint">
                        <span>{MIN_UI_FONT_SIZE} px</span>
                        <span>Default {DEFAULT_UI_FONT_SIZE} px</span>
                        <span>{MAX_UI_FONT_SIZE} px</span>
                      </div>
                    </div>
                  </div>
                </section>

                {/* Live Interface Preview */}
                <section className="space-y-2 border-t border-border pt-5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-text-strong">
                      Live Interface Preview
                    </h4>
                    <span className="text-micro text-text-faint">
                      Mixed Latin &amp; CJK sample
                    </span>
                  </div>
                  <div
                    className="rounded-lg border border-border bg-bg p-3"
                    style={{ fontFamily: uiFontStack }}
                  >
                    <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle pb-2">
                      <span className="inline-flex items-center gap-1 rounded border border-accent-border bg-accent-soft px-1.5 py-0.5 text-caption font-semibold text-accent-text">
                        <GitBranch className="h-3 w-3" />
                        main
                      </span>
                      <span className="inline-flex items-center gap-1 rounded border border-info-border bg-info-soft px-1.5 py-0.5 text-caption font-medium text-info-text">
                        origin/main
                      </span>
                      <span className="inline-flex items-center gap-1 rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-caption font-medium text-warning-text">
                        <Tag className="h-3 w-3" />
                        v0.1.0
                      </span>
                      <span className="ml-auto font-mono text-caption text-text-faint">
                        c2d4fdf
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-text-strong">
                          feat(theme): support System, Light &amp; Dark modes · 主题与字体偏好设置
                        </p>
                        <p className="mt-0.5 text-caption text-text-muted">
                          Alice Chen · 2m ago · 4 files changed (+128 / -42)
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-git-added-border bg-git-added-bg font-mono text-micro font-bold text-git-added-text">
                          A
                        </span>
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-git-modified-border bg-git-modified-bg font-mono text-micro font-bold text-git-modified-text">
                          M
                        </span>
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-git-deleted-border bg-git-deleted-bg font-mono text-micro font-bold text-git-deleted-text">
                          D
                        </span>
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            ) : (
              <div className="space-y-6">
                <div>
                  <h3 className="text-sm font-semibold text-text-strong">
                    Code &amp; Diff Typography
                  </h3>
                  <p className="mt-0.5 text-caption text-text-muted">
                    Controls font family and sizing in Diff Viewer, Blame, Historical File Viewer, Conflict Merger, and Git Command Log.
                  </p>
                </div>

                <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="settings-code-font-family"
                      className="block text-caption font-medium text-text-secondary"
                    >
                      Code Font Family
                    </label>
                    <select
                      id="settings-code-font-family"
                      value={appearance.codeFontFamily}
                      onChange={(event) =>
                        updateAppearance({ codeFontFamily: event.target.value })
                      }
                      className="w-full rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 text-xs text-text outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
                    >
                      {CODE_FONT_PRESETS.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.label}
                        </option>
                      ))}
                      {!isCodeFontPreset(appearance.codeFontFamily) && (
                        <option value={appearance.codeFontFamily}>
                          Custom ({appearance.codeFontFamily})
                        </option>
                      )}
                    </select>
                    <p className="text-micro text-text-faint">
                      {CODE_FONT_PRESETS.find(
                        (item) => item.id === appearance.codeFontFamily,
                      )?.description ??
                        "Custom monospace font with platform & CJK fallback stack."}
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="settings-code-font-size"
                        className="text-caption font-medium text-text-secondary"
                      >
                        Code Font Size
                      </label>
                      <div className="flex items-center gap-2">
                        {appearance.codeFontSize !== DEFAULT_CODE_FONT_SIZE && (
                          <button
                            type="button"
                            onClick={() =>
                              updateAppearance({
                                codeFontSize: DEFAULT_CODE_FONT_SIZE,
                              })
                            }
                            className="text-micro text-accent-text hover:underline"
                          >
                            Reset ({DEFAULT_CODE_FONT_SIZE}px)
                          </button>
                        )}
                        <span className="min-w-[3.2rem] rounded border border-border bg-surface px-1.5 py-0.5 text-center font-mono text-caption font-semibold text-text-strong">
                          {appearance.codeFontSize} px
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-label="Decrease code font size"
                        disabled={appearance.codeFontSize <= MIN_CODE_FONT_SIZE}
                        onClick={() =>
                          updateAppearance({
                            codeFontSize: Math.max(
                              MIN_CODE_FONT_SIZE,
                              appearance.codeFontSize - 1,
                            ),
                          })
                        }
                        className="rounded-md border border-border-strong bg-control-bg p-1.5 text-text-secondary hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <input
                        id="settings-code-font-size"
                        type="range"
                        min={MIN_CODE_FONT_SIZE}
                        max={MAX_CODE_FONT_SIZE}
                        step={1}
                        value={appearance.codeFontSize}
                        onChange={(event) =>
                          updateAppearance(
                            { codeFontSize: Number(event.target.value) },
                            { debounceMs: 120 },
                          )
                        }
                        className="flex-1 cursor-pointer"
                      />
                      <button
                        type="button"
                        aria-label="Increase code font size"
                        disabled={appearance.codeFontSize >= MAX_CODE_FONT_SIZE}
                        onClick={() =>
                          updateAppearance({
                            codeFontSize: Math.min(
                              MAX_CODE_FONT_SIZE,
                              appearance.codeFontSize + 1,
                            ),
                          })
                        }
                        className="rounded-md border border-border-strong bg-control-bg p-1.5 text-text-secondary hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                    <div className="flex justify-between font-mono text-micro text-text-faint">
                      <span>{MIN_CODE_FONT_SIZE} px</span>
                      <span>Default {DEFAULT_CODE_FONT_SIZE} px</span>
                      <span>{MAX_CODE_FONT_SIZE} px</span>
                    </div>
                  </div>
                </section>

                {/* Live Code & Diff Preview */}
                <section className="space-y-2 border-t border-border pt-5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-text-strong">
                      Live Code &amp; Diff Preview
                    </h4>
                    <span className="text-micro text-text-faint">
                      Syntax, diff, CJK &amp; tab alignment
                    </span>
                  </div>
                  <div
                    className="overflow-x-auto rounded-lg border border-border bg-[var(--tine-editor-bg)]"
                    style={{
                      fontFamily: codeFontStack,
                      fontSize: `${appearance.codeFontSize}px`,
                      lineHeight: 1.55,
                    }}
                  >
                    <div className="border-b border-border bg-diff-hunk-bg px-3 py-1 text-diff-hunk-text">
                      @@ -12,4 +12,5 @@ pub fn resolve_theme(mode: ThemeMode) -&gt; ResolvedTheme
                    </div>
                    <div className="min-w-max py-1">
                      <div className="flex items-baseline px-2 text-diff-context-text">
                        <span className="w-8 shrink-0 pr-2 text-right text-diff-lineno select-none">
                          12
                        </span>
                        <span className="w-4 shrink-0 text-diff-lineno select-none">
                          {" "}
                        </span>
                        <span className="whitespace-pre">
                          <span style={{ color: syntaxPalette.comment }}>
                            {"// 保持等宽对齐与中文混排清晰度 (Tab & long line check)"}
                          </span>
                        </span>
                      </div>
                      <div className="flex items-baseline bg-diff-del-bg px-2 text-diff-del-text">
                        <span className="w-8 shrink-0 pr-2 text-right text-diff-lineno select-none">
                          13
                        </span>
                        <span className="w-4 shrink-0 text-diff-del-sign select-none">
                          -
                        </span>
                        <span className="whitespace-pre">
                          {"\t"}const theme = &quot;dark&quot;; // fixed legacy dark theme
                        </span>
                      </div>
                      <div className="flex items-baseline bg-diff-add-bg px-2 text-diff-add-text">
                        <span className="w-8 shrink-0 pr-2 text-right text-diff-lineno select-none">
                          13
                        </span>
                        <span className="w-4 shrink-0 text-diff-add-sign select-none">
                          +
                        </span>
                        <span className="whitespace-pre">
                          {"\t"}
                          <span style={{ color: syntaxPalette.keyword }}>const</span>{" "}
                          resolved ={" "}
                          <span style={{ color: syntaxPalette.function }}>
                            resolveEffectiveTheme
                          </span>
                          (mode, systemTheme);{" "}
                          <span style={{ color: syntaxPalette.string }}>
                            &quot;O0 Il1 0123456789&quot;
                          </span>
                        </span>
                      </div>
                      <div className="flex items-baseline px-2 text-diff-context-text">
                        <span className="w-8 shrink-0 pr-2 text-right text-diff-lineno select-none">
                          14
                        </span>
                        <span className="w-4 shrink-0 text-diff-lineno select-none">
                          {" "}
                        </span>
                        <span className="whitespace-pre">
                          {"\t"}
                          <span style={{ color: syntaxPalette.keyword }}>return</span>{" "}
                          <span style={{ color: syntaxPalette.type }}>
                            AppearanceConfig
                          </span>
                          {" { "}
                          <span style={{ color: syntaxPalette.property }}>
                            codeFontSize
                          </span>
                          :{" "}
                          <span style={{ color: syntaxPalette.number }}>
                            {appearance.codeFontSize}
                          </span>
                          {" }; // Long horizontal preview line verifying smooth scrolling without layout breakage"}
                        </span>
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            )}
          </fieldset>
          )}
        </div>

        {/* Footer */}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border bg-chrome px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2 text-caption">
            {!canSave ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-warning-text" title={saveDisabledReason ?? undefined}>
                <AlertTriangle className="h-3.5 w-3.5 text-warning-icon" />
                {SETTINGS_COPY.readOnlyLabel}
              </span>
            ) : saveStatus === "saving" ? (
              <span className="inline-flex items-center gap-1.5 text-text-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-icon" />
                {SETTINGS_COPY.savingLabel}
              </span>
            ) : saveStatus === "error" ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-danger-text">
                <AlertCircle className="h-3.5 w-3.5 text-danger-icon" />
                {SETTINGS_COPY.saveFailedLabel}
              </span>
            ) : saveStatus === "saved" ? (
              <span className="inline-flex items-center gap-1.5 text-success-text">
                <Check className="h-3.5 w-3.5 text-success-icon" />
                {SETTINGS_COPY.savedLabel}
              </span>
            ) : (
              <span className="text-text-faint">
                Changes save automatically to settings.json
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {currentCategory.id === "shortcuts" ? (
              confirmResetShortcuts ? (
                <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-warning-border bg-warning-soft px-2.5 py-1 text-caption text-warning-text">
                  <span>Reset all shortcuts to defaults?</span>
                  <button
                    type="button"
                    onClick={() => setConfirmResetShortcuts(false)}
                    className="rounded border border-border-strong bg-surface px-2 py-0.5 text-micro font-medium text-text hover:bg-control-hover"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    data-testid="confirm-reset-shortcuts"
                    onClick={() => {
                      setConfirmResetShortcuts(false);
                      void resetAllShortcuts();
                    }}
                    className="rounded bg-warning-solid px-2 py-0.5 text-micro font-semibold text-warning-fg hover:opacity-90"
                  >
                    Confirm Reset
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={!hasCustomShortcuts || !canSave}
                  data-testid="reset-all-shortcuts"
                  onClick={() => setConfirmResetShortcuts(true)}
                  title="Reset all keyboard shortcuts to defaults without changing appearance or other settings"
                  className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {SETTINGS_COPY.resetShortcutsLabel}
                </button>
              )
            ) : (
              <button
                type="button"
                disabled={isAtDefaults || !canSave}
                onClick={() => void resetAppearance()}
                title="Reset theme, UI font, and code font settings to defaults without touching other sections"
                className="inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-45"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {SETTINGS_COPY.resetAppearanceLabel}
              </button>
            )}
            <button
              type="button"
              onClick={requestClose}
              className="rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              {SETTINGS_COPY.closeLabel}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
