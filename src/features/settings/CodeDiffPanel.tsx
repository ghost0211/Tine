import { Minus, Plus } from "lucide-react";
import { EDITOR_SYNTAX_PALETTES } from "@/features/conflict/editorTheme";
import { useI18n, type SettingsTranslationKey } from "@/i18n";
import {
  CODE_FONT_PRESETS,
  DEFAULT_CODE_FONT_SIZE,
  isCodeFontPreset,
  MAX_CODE_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  resolveCodeFontStack,
} from "@/lib/settingsModel";
import { useSettingsStore } from "@/stores/settingsStore";

interface CodeDiffPanelProps {
  disabled: boolean;
}

const CODE_PRESET_KEYS: Record<
  string,
  { label: SettingsTranslationKey; desc: SettingsTranslationKey }
> = {
  default: {
    label: "settings.code.fontPreset.default.label",
    desc: "settings.code.fontPreset.default.desc",
  },
  "jetbrains-mono": {
    label: "settings.code.fontPreset.jetbrains-mono.label",
    desc: "settings.code.fontPreset.jetbrains-mono.desc",
  },
  "fira-code": {
    label: "settings.code.fontPreset.fira-code.label",
    desc: "settings.code.fontPreset.fira-code.desc",
  },
  "cascadia-mono": {
    label: "settings.code.fontPreset.cascadia-mono.label",
    desc: "settings.code.fontPreset.cascadia-mono.desc",
  },
  "source-code-pro": {
    label: "settings.code.fontPreset.source-code-pro.label",
    desc: "settings.code.fontPreset.source-code-pro.desc",
  },
  "ibm-plex-mono": {
    label: "settings.code.fontPreset.ibm-plex-mono.label",
    desc: "settings.code.fontPreset.ibm-plex-mono.desc",
  },
};

export function CodeDiffPanel({ disabled }: CodeDiffPanelProps) {
  const { t } = useI18n();
  const appearance = useSettingsStore((s) => s.appearance);
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const updateAppearance = useSettingsStore((s) => s.updateAppearance);

  const syntaxPalette = EDITOR_SYNTAX_PALETTES[resolvedTheme];
  const codeFontStack = resolveCodeFontStack(appearance.codeFontFamily);
  const currentPresetKeys = CODE_PRESET_KEYS[appearance.codeFontFamily];

  return (
    <fieldset disabled={disabled} className="space-y-6">
      <div>
        <h3 className="text-sm font-semibold text-text-strong">
          {t("settings.code.title")}
        </h3>
        <p className="mt-0.5 text-caption text-text-muted">
          {t("settings.code.description")}
        </p>
      </div>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label
            htmlFor="settings-code-font-family"
            className="block text-caption font-medium text-text-secondary"
          >
            {t("settings.code.fontFamily")}
          </label>
          <select
            id="settings-code-font-family"
            value={appearance.codeFontFamily}
            onChange={(event) =>
              updateAppearance({ codeFontFamily: event.target.value })
            }
            className="w-full rounded-md border border-input-border bg-input-bg px-2.5 py-1.5 text-xs text-text outline-none focus:border-focus-ring focus:ring-1 focus:ring-focus-ring"
          >
            {CODE_FONT_PRESETS.map((preset) => {
              const keys = CODE_PRESET_KEYS[preset.id];
              return (
                <option key={preset.id} value={preset.id}>
                  {keys ? t(keys.label) : preset.label}
                </option>
              );
            })}
            {!isCodeFontPreset(appearance.codeFontFamily) && (
              <option value={appearance.codeFontFamily}>
                {t("settings.code.fontCustom", {
                  font: appearance.codeFontFamily,
                })}
              </option>
            )}
          </select>
          <p className="text-micro text-text-faint">
            {currentPresetKeys
              ? t(currentPresetKeys.desc)
              : t("settings.code.fontCustomDesc")}
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="settings-code-font-size"
              className="text-caption font-medium text-text-secondary"
            >
              {t("settings.code.fontSize")}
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
                  {t("settings.appearance.resetSize", {
                    size: DEFAULT_CODE_FONT_SIZE,
                  })}
                </button>
              )}
              <span className="min-w-[3.2rem] rounded border border-border bg-surface px-1.5 py-0.5 text-center font-mono text-caption font-semibold text-text-strong">
                {t("settings.appearance.pxValue", {
                  size: appearance.codeFontSize,
                })}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label={t("settings.code.decreaseSizeAria")}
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
              aria-label={t("settings.code.increaseSizeAria")}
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
            <span>
              {t("settings.appearance.pxValue", { size: MIN_CODE_FONT_SIZE })}
            </span>
            <span>
              {t("settings.appearance.defaultPx", {
                size: DEFAULT_CODE_FONT_SIZE,
              })}
            </span>
            <span>
              {t("settings.appearance.pxValue", { size: MAX_CODE_FONT_SIZE })}
            </span>
          </div>
        </div>
      </section>

      {/* Live Code & Diff Preview */}
      <section className="space-y-2 border-t border-border pt-5">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold text-text-strong">
            {t("settings.code.previewTitle")}
          </h4>
          <span className="text-micro text-text-faint">
            {t("settings.code.previewSubtitle")}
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
            @@ -12,4 +12,5 @@ pub fn resolve_theme(mode: ThemeMode) -&gt;
            ResolvedTheme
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
                <span style={{ color: syntaxPalette.keyword }}>
                  return
                </span>{" "}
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
                {
                  " }; // Long horizontal preview line verifying smooth scrolling without layout breakage"
                }
              </span>
            </div>
          </div>
        </div>
      </section>
    </fieldset>
  );
}
