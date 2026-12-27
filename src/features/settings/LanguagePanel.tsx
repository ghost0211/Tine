import { Check, Globe, Info, Languages, Monitor } from "lucide-react";
import { useMemo } from "react";
import {
  detectSystemLocale,
  formatLocalizedBytes,
  formatLocalizedDateTime,
  formatLocalizedNumber,
  formatLocalizedRelativeTime,
  useI18n,
} from "@/i18n";
import type { AppLocale } from "@/lib/types";
import { useSettingsStore } from "@/stores/settingsStore";

interface LanguagePanelProps {
  disabled: boolean;
}

const SAMPLE_EPOCH_MS = Date.UTC(2026, 11, 27, 14, 30, 0);

export function LanguagePanel({ disabled }: LanguagePanelProps) {
  const { t, locale } = useI18n();
  const language = useSettingsStore((s) => s.language);
  const setLocale = useSettingsStore((s) => s.setLocale);

  const detectedSystemLocale = useMemo(() => detectSystemLocale(), []);
  const detectedLabel =
    detectedSystemLocale === "zh-CN"
      ? t("settings.language.option.zhCN")
      : t("settings.language.option.en");
  const activeLabel =
    locale === "zh-CN"
      ? t("settings.language.option.zhCN")
      : t("settings.language.option.en");

  const options: readonly {
    value: AppLocale;
    title: string;
    description: string;
    icon: "system" | "en" | "zh-CN";
  }[] = [
    {
      value: "system",
      title: t("settings.language.option.system"),
      description: t("settings.language.option.systemDesc", {
        detected: detectedLabel,
      }),
      icon: "system",
    },
    {
      value: "en",
      title: t("settings.language.option.en"),
      description: t("settings.language.option.enDesc"),
      icon: "en",
    },
    {
      value: "zh-CN",
      title: t("settings.language.option.zhCN"),
      description: t("settings.language.option.zhCNDesc"),
      icon: "zh-CN",
    },
  ];

  const sampleRelative = useMemo(
    () =>
      formatLocalizedRelativeTime(
        SAMPLE_EPOCH_MS - 15 * 60 * 1000,
        locale,
        SAMPLE_EPOCH_MS,
      ),
    [locale],
  );
  const sampleDateTime = useMemo(
    () => formatLocalizedDateTime(SAMPLE_EPOCH_MS, locale),
    [locale],
  );
  const sampleNumberBytes = useMemo(
    () =>
      `${formatLocalizedNumber(12480, locale)} · ${formatLocalizedBytes(
        2.5 * 1024 * 1024,
        locale,
      )}`,
    [locale],
  );

  return (
    <fieldset disabled={disabled} className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-text-strong">
            {t("settings.language.title")}
          </h3>
          <p className="mt-0.5 text-caption text-text-muted">
            {t("settings.language.description")}
          </p>
        </div>
        <span className="shrink-0 rounded-md border border-border bg-surface px-2 py-0.5 text-micro font-medium text-text-secondary">
          {t("settings.language.activeBadge", { language: activeLabel })}
        </span>
      </div>

      <section
        role="radiogroup"
        aria-label={t("settings.language.selectorAria")}
        className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
      >
        {options.map((option) => {
          const active = language.locale === option.value;
          const Icon =
            option.icon === "system"
              ? Monitor
              : option.icon === "zh-CN"
                ? Languages
                : Globe;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={active}
              data-language-option={option.value}
              onClick={() => setLocale(option.value)}
              className={`flex flex-col gap-2 rounded-lg border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50 ${
                active
                  ? "border-accent bg-selected shadow-xs"
                  : "border-border bg-surface hover:border-border-strong hover:bg-control-hover"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-strong">
                  <Icon className="h-3.5 w-3.5 text-accent-icon" />
                  {option.title}
                </span>
                {active && (
                  <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg">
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
      </section>

      {/* Bilingual search tip */}
      <div className="flex items-start gap-2.5 rounded-lg border border-info-border bg-info-soft p-3 text-caption text-info-text">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-info-icon" />
        <p className="leading-relaxed">
          {t("settings.language.bilingualSearchNote")}
        </p>
      </div>

      {/* Live Locale Formatting Preview */}
      <section className="space-y-2.5 border-t border-border pt-5">
        <h4 className="text-xs font-semibold text-text-strong">
          {t("settings.language.formatPreviewTitle")}
        </h4>
        <dl className="grid grid-cols-1 gap-2.5 rounded-lg border border-border bg-surface p-3 sm:grid-cols-3">
          <div className="space-y-0.5">
            <dt className="text-micro text-text-faint">
              {t("settings.language.formatPreviewDate")}
            </dt>
            <dd className="font-mono text-caption text-text-strong">
              {sampleDateTime}
            </dd>
          </div>
          <div className="space-y-0.5">
            <dt className="text-micro text-text-faint">
              {t("settings.language.formatPreviewRelative")}
            </dt>
            <dd className="text-caption font-medium text-text-strong">
              {sampleRelative}
            </dd>
          </div>
          <div className="space-y-0.5">
            <dt className="text-micro text-text-faint">
              {t("settings.language.formatPreviewNumber")}
            </dt>
            <dd className="font-mono text-caption text-text-strong">
              {sampleNumberBytes}
            </dd>
          </div>
        </dl>
      </section>
    </fieldset>
  );
}
