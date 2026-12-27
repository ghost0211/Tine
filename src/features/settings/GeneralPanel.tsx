import { ShieldAlert, Sparkles } from "lucide-react";
import { useI18n } from "@/i18n";
import { useRepoConfigStore } from "@/stores/repoConfigStore";
import { useSettingsStore } from "@/stores/settingsStore";

interface GeneralPanelProps {
  disabled: boolean;
}

export function GeneralPanel({ disabled }: GeneralPanelProps) {
  const { t } = useI18n();
  const restoreWorkspace = useRepoConfigStore((s) => s.config.restoreWorkspace);
  const setRestoreWorkspace = useRepoConfigStore((s) => s.setRestoreWorkspace);
  const general = useSettingsStore((s) => s.general);
  const updateGeneral = useSettingsStore((s) => s.updateGeneral);

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-sm font-semibold text-text-strong">
          {t("settings.general.title")}
        </h3>
        <p className="mt-0.5 text-caption text-text-muted">
          {t("settings.general.description")}
        </p>
      </div>

      {/* Startup & Workspace */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-accent-icon" />
          <h4 className="text-xs font-semibold text-text-strong">
            {t("settings.general.startupSection")}
          </h4>
        </div>

        <label className="flex cursor-pointer items-start justify-between gap-4 rounded-lg border border-border bg-surface p-3.5 transition hover:border-border-strong hover:bg-control-hover">
          <span className="min-w-0 space-y-0.5">
            <span className="block text-xs font-medium text-text-strong">
              {t("settings.general.restoreWorkspaceLabel")}
            </span>
            <span className="block text-caption leading-relaxed text-text-muted">
              {t("settings.general.restoreWorkspaceDesc")}
            </span>
          </span>
          <input
            type="checkbox"
            checked={restoreWorkspace}
            data-testid="settings-restore-workspace-toggle"
            onChange={(event) => setRestoreWorkspace(event.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border-strong"
          />
        </label>
      </section>

      {/* Confirmations & Safety */}
      <fieldset
        disabled={disabled}
        className="space-y-3 border-t border-border pt-5"
      >
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-3.5 w-3.5 text-warning-icon" />
          <h4 className="text-xs font-semibold text-text-strong">
            {t("settings.general.safetySection")}
          </h4>
        </div>

        <label
          className={`flex items-start justify-between gap-4 rounded-lg border border-border bg-surface p-3.5 transition ${
            disabled
              ? "cursor-not-allowed opacity-60"
              : "cursor-pointer hover:border-border-strong hover:bg-control-hover"
          }`}
        >
          <span className="min-w-0 space-y-0.5">
            <span className="block text-xs font-medium text-text-strong">
              {t("settings.general.confirmDiscardLabel")}
            </span>
            <span className="block text-caption leading-relaxed text-text-muted">
              {t("settings.general.confirmDiscardDesc")}
            </span>
          </span>
          <input
            type="checkbox"
            checked={general.confirmBeforeDiscard}
            data-testid="settings-confirm-discard-toggle"
            onChange={(event) =>
              updateGeneral({ confirmBeforeDiscard: event.target.checked })
            }
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border-strong disabled:cursor-not-allowed"
          />
        </label>
      </fieldset>
    </div>
  );
}
