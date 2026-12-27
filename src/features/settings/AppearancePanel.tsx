import {
  Check,
  GitBranch,
  Minus,
  Monitor,
  Moon,
  Plus,
  Sun,
  Tag,
} from "lucide-react";
import { useI18n, type SettingsTranslationKey } from "@/i18n";
import {
  DEFAULT_UI_FONT_SIZE,
  isUiFontPreset,
  MAX_UI_FONT_SIZE,
  MIN_UI_FONT_SIZE,
  resolveUiFontStack,
  UI_FONT_PRESETS,
} from "@/lib/settingsModel";
import { SEMANTIC_THEME_PALETTES } from "@/lib/theme";
import type { ResolvedTheme, ThemeMode } from "@/lib/types";
import { useSettingsStore } from "@/stores/settingsStore";

interface AppearancePanelProps {
  disabled: boolean;
}

const THEME_OPTIONS: readonly {
  mode: ThemeMode;
  labelKey: SettingsTranslationKey;
  descKey: SettingsTranslationKey;
}[] = [
  {
    mode: "system",
    labelKey: "settings.appearance.theme.system",
    descKey: "settings.appearance.theme.systemDesc",
  },
  {
    mode: "light",
    labelKey: "settings.appearance.theme.light",
    descKey: "settings.appearance.theme.lightDesc",
  },
  {
    mode: "dark",
    labelKey: "settings.appearance.theme.dark",
    descKey: "settings.appearance.theme.darkDesc",
  },
];

const UI_PRESET_KEYS: Record<
  string,
  { label: SettingsTranslationKey; desc: SettingsTranslationKey }
> = {
  system: {
    label: "settings.appearance.uiFontPreset.system.label",
    desc: "settings.appearance.uiFontPreset.system.desc",
  },
  inter: {
    label: "settings.appearance.uiFontPreset.inter.label",
    desc: "settings.appearance.uiFontPreset.inter.desc",
  },
  "noto-sans": {
    label: "settings.appearance.uiFontPreset.noto-sans.label",
    desc: "settings.appearance.uiFontPreset.noto-sans.desc",
  },
  "segoe-ui": {
    label: "settings.appearance.uiFontPreset.segoe-ui.label",
    desc: "settings.appearance.uiFontPreset.segoe-ui.desc",
  },
  ubuntu: {
    label: "settings.appearance.uiFontPreset.ubuntu.label",
    desc: "settings.appearance.uiFontPreset.ubuntu.desc",
  },
};

function ThemePreviewSwatch({
  mode,
  systemTheme,
}: {
  mode: ThemeMode;
  systemTheme: ResolvedTheme;
}) {
  const { t } = useI18n();
  const light = SEMANTIC_THEME_PALETTES.light;
  const dark = SEMANTIC_THEME_PALETTES.dark;

  if (mode === "system") {
    const osLabel =
      systemTheme === "dark"
        ? t("settings.appearance.theme.dark")
        : t("settings.appearance.theme.light");
    return (
      <div
        aria-hidden="true"
        className="relative flex h-12 w-full overflow-hidden rounded-md border border-border"
      >
        <div
          className="flex w-1/2 flex-col p-1.5"
          style={{ backgroundColor: light.bg }}
        >
          <div className="flex items-center gap-1">
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: light.accentIcon }}
            />
            <span
              className="h-1.5 w-8 rounded"
              style={{ backgroundColor: light.border }}
            />
          </div>
          <div className="mt-1.5 space-y-1">
            <div
              className="h-1.5 w-10 rounded opacity-70"
              style={{ backgroundColor: light.textStrong }}
            />
            <div
              className="h-1.5 w-7 rounded opacity-50"
              style={{ backgroundColor: light.textMuted }}
            />
          </div>
        </div>
        <div
          className="flex w-1/2 flex-col border-l border-border p-1.5"
          style={{ backgroundColor: dark.bg }}
        >
          <div className="flex items-center gap-1">
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: dark.accentIcon }}
            />
            <span
              className="h-1.5 w-8 rounded"
              style={{ backgroundColor: dark.borderStrong }}
            />
          </div>
          <div className="mt-1.5 space-y-1">
            <div
              className="h-1.5 w-10 rounded opacity-80"
              style={{ backgroundColor: dark.text }}
            />
            <div
              className="h-1.5 w-7 rounded opacity-50"
              style={{ backgroundColor: dark.textMuted }}
            />
          </div>
        </div>
        <span className="absolute right-1 bottom-1 rounded bg-popover/90 px-1 py-0.2 text-[9px] font-medium text-text-muted shadow-xs">
          {t("settings.appearance.osBadge", { theme: osLabel })}
        </span>
      </div>
    );
  }

  const palette = mode === "dark" ? dark : light;
  return (
    <div
      aria-hidden="true"
      className="flex h-12 w-full overflow-hidden rounded-md border border-border"
      style={{ backgroundColor: palette.bg }}
    >
      <div
        className="w-6 shrink-0 border-r p-1"
        style={{
          backgroundColor: palette.panel,
          borderColor: palette.border,
        }}
      >
        <div
          className="h-1.5 w-full rounded"
          style={{ backgroundColor: palette.accent }}
        />
        <div
          className="mt-1.5 h-1.5 w-3 rounded"
          style={{ backgroundColor: palette.borderStrong }}
        />
        <div
          className="mt-1 h-1.5 w-4 rounded"
          style={{ backgroundColor: palette.borderStrong }}
        />
      </div>
      <div className="flex flex-1 flex-col justify-between p-1.5">
        <div className="flex items-center gap-1.5">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: palette.infoIcon }}
          />
          <span
            className="h-1.5 w-12 rounded"
            style={{ backgroundColor: palette.text }}
          />
          <span
            className="ml-auto h-1.5 w-5 rounded"
            style={{ backgroundColor: palette.textDisabled }}
          />
        </div>
        <div className="flex items-center gap-1.5">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: palette.accentIcon }}
          />
          <span
            className="h-1.5 w-14 rounded"
            style={{ backgroundColor: palette.textMuted }}
          />
        </div>
        <div className="flex items-center gap-1">
          <span
            className="h-1.5 w-8 rounded opacity-40"
            style={{ backgroundColor: palette.accent }}
          />
          <span
            className="h-1.5 w-6 rounded opacity-40"
            style={{ backgroundColor: palette.dangerSolid }}
          />
        </div>
      </div>
    </div>
  );
}

export function AppearancePanel({ disabled }: AppearancePanelProps) {
  const { t } = useI18n();
  const appearance = useSettingsStore((s) => s.appearance);
  const systemTheme = useSettingsStore((s) => s.systemTheme);
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const updateAppearance = useSettingsStore((s) => s.updateAppearance);

  const uiFontStack = resolveUiFontStack(appearance.uiFontFamily);
  const activeThemeLabel =
    resolvedTheme === "dark"
      ? t("settings.appearance.theme.dark")
      : t("settings.appearance.theme.light");
  const currentPresetKeys = UI_PRESET_KEYS[appearance.uiFontFamily];

  return (
    <fieldset disabled={disabled} className="space-y-6">
      <div>
        <h3 className="text-sm font-semibold text-text-strong">
          {t("settings.appearance.title")}
        </h3>
        <p className="mt-0.5 text-caption text-text-muted">
          {t("settings.appearance.description")}
        </p>
      </div>

      {/* Theme Mode Selection */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold text-text-strong">
              {t("settings.appearance.colorThemeTitle")}
            </h4>
            <p className="text-caption text-text-muted">
              {t("settings.appearance.colorThemeDesc")}
            </p>
          </div>
          <span className="shrink-0 rounded-md border border-border bg-surface px-2 py-0.5 text-micro font-medium text-text-secondary">
            {t("settings.appearance.activeBadge", { theme: activeThemeLabel })}
          </span>
        </div>

        <div
          role="radiogroup"
          aria-label={t("settings.appearance.colorThemeAria")}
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
                    {t(option.labelKey)}
                  </span>
                  {active && (
                    <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-accent text-accent-fg">
                      <Check className="h-2.5 w-2.5" />
                    </span>
                  )}
                </div>
                <p className="text-micro leading-relaxed text-text-muted">
                  {t(option.descKey)}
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
            {t("settings.appearance.uiTypographyTitle")}
          </h4>
          <p className="text-caption text-text-muted">
            {t("settings.appearance.uiTypographyDesc")}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="settings-ui-font-family"
              className="block text-caption font-medium text-text-secondary"
            >
              {t("settings.appearance.uiFontFamily")}
            </label>
            <select
              id="settings-ui-font-family"
              value={appearance.uiFontFamily}
              onChange={(event) =>
                updateAppearance({ uiFontFamily: event.target.value })
              }
              className="w-full rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 text-xs text-text outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
            >
              {UI_FONT_PRESETS.map((preset) => {
                const keys = UI_PRESET_KEYS[preset.id];
                return (
                  <option key={preset.id} value={preset.id}>
                    {keys ? t(keys.label) : preset.label}
                  </option>
                );
              })}
              {!isUiFontPreset(appearance.uiFontFamily) && (
                <option value={appearance.uiFontFamily}>
                  {t("settings.appearance.uiFontCustom", {
                    font: appearance.uiFontFamily,
                  })}
                </option>
              )}
            </select>
            <p className="text-micro text-text-faint">
              {currentPresetKeys
                ? t(currentPresetKeys.desc)
                : t("settings.appearance.uiFontCustomDesc")}
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="settings-ui-font-size"
                className="text-caption font-medium text-text-secondary"
              >
                {t("settings.appearance.uiFontSize")}
              </label>
              <div className="flex items-center gap-2">
                {appearance.uiFontSize !== DEFAULT_UI_FONT_SIZE && (
                  <button
                    type="button"
                    onClick={() =>
                      updateAppearance({ uiFontSize: DEFAULT_UI_FONT_SIZE })
                    }
                    className="text-micro text-accent-text hover:underline"
                  >
                    {t("settings.appearance.resetSize", {
                      size: DEFAULT_UI_FONT_SIZE,
                    })}
                  </button>
                )}
                <span className="min-w-[3.2rem] rounded border border-border bg-surface px-1.5 py-0.5 text-center font-mono text-caption font-semibold text-text-strong">
                  {t("settings.appearance.pxValue", {
                    size: appearance.uiFontSize,
                  })}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label={t("settings.appearance.decreaseUiSizeAria")}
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
                aria-label={t("settings.appearance.increaseUiSizeAria")}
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
              <span>
                {t("settings.appearance.pxValue", { size: MIN_UI_FONT_SIZE })}
              </span>
              <span>
                {t("settings.appearance.defaultPx", {
                  size: DEFAULT_UI_FONT_SIZE,
                })}
              </span>
              <span>
                {t("settings.appearance.pxValue", { size: MAX_UI_FONT_SIZE })}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Live Interface Preview */}
      <section className="space-y-2 border-t border-border pt-5">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold text-text-strong">
            {t("settings.appearance.previewTitle")}
          </h4>
          <span className="text-micro text-text-faint">
            {t("settings.appearance.previewSubtitle")}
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
                {t("settings.appearance.previewSampleMeta")}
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
    </fieldset>
  );
}
