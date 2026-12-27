import { AlertTriangle, Minus, Plus, WrapText } from "lucide-react";
import { useI18n } from "@/i18n";
import {
  DEFAULT_DIFF_CONTEXT_LINES,
  MAX_DIFF_CONTEXT_LINES,
  MIN_DIFF_CONTEXT_LINES,
} from "@/lib/settingsModel";
import { useSettingsStore } from "@/stores/settingsStore";

interface DiffPanelProps {
  disabled: boolean;
}

export function DiffPanel({ disabled }: DiffPanelProps) {
  const { t } = useI18n();
  const diff = useSettingsStore((s) => s.diff);
  const updateDiff = useSettingsStore((s) => s.updateDiff);

  return (
    <fieldset disabled={disabled} className="space-y-6">
      <div>
        <h3 className="text-sm font-semibold text-text-strong">
          {t("settings.diff.title")}
        </h3>
        <p className="mt-0.5 text-caption text-text-muted">
          {t("settings.diff.description")}
        </p>
      </div>

      {/* Context Lines */}
      <section className="space-y-2.5 rounded-lg border border-border bg-surface p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <label
              htmlFor="settings-diff-context-lines"
              className="block text-xs font-semibold text-text-strong"
            >
              {t("settings.diff.contextLinesLabel")}
            </label>
            <p className="mt-0.5 text-caption text-text-muted">
              {t("settings.diff.contextLinesDesc")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {diff.contextLines !== DEFAULT_DIFF_CONTEXT_LINES && (
              <button
                type="button"
                onClick={() =>
                  updateDiff({ contextLines: DEFAULT_DIFF_CONTEXT_LINES })
                }
                className="text-micro text-accent-text hover:underline"
              >
                {t("settings.diff.defaultContext", {
                  count: DEFAULT_DIFF_CONTEXT_LINES,
                })}
              </button>
            )}
            <span
              data-testid="settings-diff-context-value"
              className="min-w-[4.5rem] rounded border border-border bg-panel px-2 py-0.5 text-center font-mono text-caption font-semibold text-text-strong"
            >
              {t("settings.diff.contextLinesValue", {
                count: diff.contextLines,
              })}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            aria-label={t("settings.diff.decreaseContextAria")}
            disabled={diff.contextLines <= MIN_DIFF_CONTEXT_LINES}
            onClick={() =>
              updateDiff({
                contextLines: Math.max(
                  MIN_DIFF_CONTEXT_LINES,
                  diff.contextLines - 1,
                ),
              })
            }
            className="rounded-md border border-border-strong bg-control-bg p-1.5 text-text-secondary hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Minus className="h-3 w-3" />
          </button>
          <input
            id="settings-diff-context-lines"
            type="range"
            min={MIN_DIFF_CONTEXT_LINES}
            max={MAX_DIFF_CONTEXT_LINES}
            step={1}
            value={diff.contextLines}
            onChange={(event) =>
              updateDiff(
                { contextLines: Number(event.target.value) },
                { debounceMs: 120 },
              )
            }
            className="flex-1 cursor-pointer"
          />
          <button
            type="button"
            aria-label={t("settings.diff.increaseContextAria")}
            disabled={diff.contextLines >= MAX_DIFF_CONTEXT_LINES}
            onClick={() =>
              updateDiff({
                contextLines: Math.min(
                  MAX_DIFF_CONTEXT_LINES,
                  diff.contextLines + 1,
                ),
              })
            }
            className="rounded-md border border-border-strong bg-control-bg p-1.5 text-text-secondary hover:bg-control-hover hover:text-text-strong disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Plus className="h-3 w-3" />
          </button>
        </div>
        <div className="flex justify-between font-mono text-micro text-text-faint">
          <span>{MIN_DIFF_CONTEXT_LINES}</span>
          <span>
            {t("settings.diff.defaultContext", {
              count: DEFAULT_DIFF_CONTEXT_LINES,
            })}
          </span>
          <span>{MAX_DIFF_CONTEXT_LINES}</span>
        </div>
      </section>

      {/* Ignore Whitespace */}
      <section className="space-y-2.5 border-t border-border pt-5">
        <label
          className={`flex items-start justify-between gap-4 rounded-lg border border-border bg-surface p-3.5 transition ${
            disabled
              ? "cursor-not-allowed opacity-60"
              : "cursor-pointer hover:border-border-strong hover:bg-control-hover"
          }`}
        >
          <span className="min-w-0 space-y-0.5">
            <span className="block text-xs font-medium text-text-strong">
              {t("settings.diff.ignoreWhitespaceLabel")}
            </span>
            <span className="block text-caption leading-relaxed text-text-muted">
              {t("settings.diff.ignoreWhitespaceDesc")}
            </span>
          </span>
          <input
            type="checkbox"
            checked={diff.ignoreWhitespace}
            data-testid="settings-diff-ignore-whitespace-toggle"
            onChange={(event) =>
              updateDiff({ ignoreWhitespace: event.target.checked })
            }
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border-strong disabled:cursor-not-allowed"
          />
        </label>

        <div className="flex items-start gap-2 rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-caption text-warning-text">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-icon" />
          <p className="leading-relaxed">
            {t("settings.diff.ignoreWhitespaceSafetyNote")}
          </p>
        </div>
      </section>

      {/* Word Wrap */}
      <section className="border-t border-border pt-5">
        <label
          className={`flex items-start justify-between gap-4 rounded-lg border border-border bg-surface p-3.5 transition ${
            disabled
              ? "cursor-not-allowed opacity-60"
              : "cursor-pointer hover:border-border-strong hover:bg-control-hover"
          }`}
        >
          <span className="min-w-0 space-y-0.5">
            <span className="flex items-center gap-1.5 text-xs font-medium text-text-strong">
              <WrapText className="h-3.5 w-3.5 text-accent-icon" />
              {t("settings.diff.wordWrapLabel")}
            </span>
            <span className="block text-caption leading-relaxed text-text-muted">
              {t("settings.diff.wordWrapDesc")}
            </span>
          </span>
          <input
            type="checkbox"
            checked={diff.wordWrap}
            data-testid="settings-diff-word-wrap-toggle"
            onChange={(event) =>
              updateDiff({ wordWrap: event.target.checked })
            }
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border-strong disabled:cursor-not-allowed"
          />
        </label>
      </section>
    </fieldset>
  );
}
