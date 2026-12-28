import { useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Check,
  Code2,
  Download,
  FileDiff as FileDiffIcon,
  GitBranch,
  Keyboard,
  Languages,
  Loader2,
  Palette,
  RotateCcw,
  Settings,
  SlidersHorizontal,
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
import {
  isShortcutRecorderActive,
  trapCommandDialogTab,
} from "@/commands/commandContext";
import { useI18n } from "@/i18n";
import {
  appearanceEqual,
  defaultAppearanceSettings,
  defaultDiffSettings,
  defaultGeneralSettings,
  defaultGitSettings,
  defaultLanguageSettings,
  defaultUpdateSettings,
  diffEqual,
  generalEqual,
  gitEqual,
  hasCustomShortcutOverrides,
  languageEqual,
  shortcutsEqual,
  updatesEqual,
} from "@/lib/settingsModel";
import { useRepoConfigStore } from "@/stores/repoConfigStore";
import {
  useCommandShortcutLabel,
  useSettingsStore,
  type SettingsCategoryId,
} from "@/stores/settingsStore";
import { AppearancePanel } from "./AppearancePanel";
import { CodeDiffPanel } from "./CodeDiffPanel";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { DiffPanel } from "./DiffPanel";
import { GeneralPanel } from "./GeneralPanel";
import { GitPanel } from "./GitPanel";
import { KeyboardShortcutsPanel } from "./KeyboardShortcutsPanel";
import { LanguagePanel } from "./LanguagePanel";
import { ACTIVE_SETTINGS_CATEGORIES } from "./settingsRegistry";
import { UpdatesPanel } from "./UpdatesPanel";

interface SettingsDialogProps {
  prepareInstall: () => Promise<void>;
  onClose: () => void;
}

export function SettingsDialog({ onClose, prepareInstall }: SettingsDialogProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient();

  const appearance = useSettingsStore((s) => s.appearance);
  const persisted = useSettingsStore((s) => s.persisted);
  const shortcuts = useSettingsStore((s) => s.shortcuts);
  const persistedShortcuts = useSettingsStore((s) => s.persistedShortcuts);
  const language = useSettingsStore((s) => s.language);
  const persistedLanguage = useSettingsStore((s) => s.persistedLanguage);
  const general = useSettingsStore((s) => s.general);
  const persistedGeneral = useSettingsStore((s) => s.persistedGeneral);
  const git = useSettingsStore((s) => s.git);
  const persistedGit = useSettingsStore((s) => s.persistedGit);
  const diff = useSettingsStore((s) => s.diff);
  const persistedDiff = useSettingsStore((s) => s.persistedDiff);
  const updates = useSettingsStore((s) => s.updates);
  const persistedUpdates = useSettingsStore((s) => s.persistedUpdates);

  const restoreWorkspace = useRepoConfigStore((s) => s.config.restoreWorkspace);
  const setRestoreWorkspace = useRepoConfigStore((s) => s.setRestoreWorkspace);

  const activeCategory = useSettingsStore((s) => s.activeCategory);
  const canSave = useSettingsStore((s) => s.loaded && !s.loading && s.canSave);
  const saveDisabledReason = useSettingsStore((s) => s.saveDisabledReason);
  const loadNotice = useSettingsStore((s) => s.loadNotice);
  const saveStatus = useSettingsStore((s) => s.saveStatus);
  const saveError = useSettingsStore((s) => s.saveError);
  const settingsShortcutLabel = useCommandShortcutLabel("app.openSettings");

  const setActiveCategory = useSettingsStore((s) => s.setActiveCategory);
  const resetAppearance = useSettingsStore((s) => s.resetAppearance);
  const resetAllShortcuts = useSettingsStore((s) => s.resetAllShortcuts);
  const resetGeneral = useSettingsStore((s) => s.resetGeneral);
  const resetLanguage = useSettingsStore((s) => s.resetLanguage);
  const resetGit = useSettingsStore((s) => s.resetGit);
  const resetDiff = useSettingsStore((s) => s.resetDiff);
  const resetUpdates = useSettingsStore((s) => s.resetUpdates);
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
    const activeTab =
      navRefs.current[useSettingsStore.getState().activeCategory];
    activeTab?.focus();
    return () => {
      if (active instanceof HTMLElement && active.isConnected) active.focus();
    };
  }, []);

  // Reset inline shortcut reset confirmation when leaving shortcuts category.
  useEffect(() => {
    if (activeCategory !== "shortcuts") {
      setConfirmResetShortcuts(false);
    }
  }, [activeCategory]);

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
      const nested = dialogRef.current?.querySelector<HTMLElement>(
        '[role="dialog"][aria-modal="true"]',
      );
      trapCommandDialogTab(event, nested ?? dialogRef.current);
      if (nested) return;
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

  const appearanceAtDefaults = useMemo(
    () => appearanceEqual(appearance, defaultAppearanceSettings()),
    [appearance],
  );
  const generalAtDefaults = useMemo(
    () =>
      generalEqual(general, defaultGeneralSettings()) &&
      restoreWorkspace === true,
    [general, restoreWorkspace],
  );
  const languageAtDefaults = useMemo(
    () => languageEqual(language, defaultLanguageSettings()),
    [language],
  );
  const gitAtDefaults = useMemo(
    () => gitEqual(git, defaultGitSettings()),
    [git],
  );
  const diffAtDefaults = useMemo(
    () => diffEqual(diff, defaultDiffSettings()),
    [diff],
  );
  const updatesAtDefaults = useMemo(
    () => updatesEqual(updates, defaultUpdateSettings()),
    [updates],
  );
  const hasCustomShortcuts = useMemo(
    () => hasCustomShortcutOverrides(shortcuts),
    [shortcuts],
  );

  const hasUnsavedDiff =
    !appearanceEqual(appearance, persisted) ||
    !shortcutsEqual(shortcuts, persistedShortcuts) ||
    !languageEqual(language, persistedLanguage) ||
    !generalEqual(general, persistedGeneral) ||
    !gitEqual(git, persistedGit) ||
    !diffEqual(diff, persistedDiff) ||
    !updatesEqual(updates, persistedUpdates);

  const categoryIcon = (id: SettingsCategoryId) => {
    switch (id) {
      case "code":
        return <Code2 className="h-4 w-4 shrink-0" />;
      case "general":
        return <SlidersHorizontal className="h-4 w-4 shrink-0" />;
      case "shortcuts":
        return <Keyboard className="h-4 w-4 shrink-0" />;
      case "language":
        return <Languages className="h-4 w-4 shrink-0" />;
      case "git":
        return <GitBranch className="h-4 w-4 shrink-0" />;
      case "diff":
        return <FileDiffIcon className="h-4 w-4 shrink-0" />;
      case "updates":
        return <Download className="h-4 w-4 shrink-0" />;
      case "diagnostics":
        return <Activity className="h-4 w-4 shrink-0" />;
      default:
        return <Palette className="h-4 w-4 shrink-0" />;
    }
  };

  const renderFooterResetControl = () => {
    const resetBtnClass =
      "inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-control-bg px-3 py-1.5 text-xs font-medium text-text-secondary transition hover:bg-control-hover hover:text-text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-45";

    switch (currentCategory.id) {
      case "appearance":
      case "code":
        return (
          <button
            type="button"
            disabled={appearanceAtDefaults || !canSave}
            onClick={() => void resetAppearance()}
            title={t("settings.appearance.resetDefaultsTooltip")}
            className={resetBtnClass}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t("settings.appearance.resetDefaults")}
          </button>
        );
      case "general":
        return (
          <button
            type="button"
            disabled={generalAtDefaults || !canSave}
            onClick={() => {
              setRestoreWorkspace(true);
              void resetGeneral();
            }}
            title={t("settings.general.resetDefaultsTooltip")}
            className={resetBtnClass}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t("settings.general.resetDefaults")}
          </button>
        );
      case "shortcuts":
        return confirmResetShortcuts ? (
          <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-warning-border bg-warning-soft px-2.5 py-1 text-caption text-warning-text">
            <span>{t("settings.shortcuts.resetAllConfirmPrompt")}</span>
            <button
              type="button"
              onClick={() => setConfirmResetShortcuts(false)}
              className="rounded border border-border-strong bg-surface px-2 py-0.5 text-micro font-medium text-text hover:bg-control-hover"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              data-testid="confirm-reset-shortcuts"
              onClick={() => {
                setConfirmResetShortcuts(false);
                void resetAllShortcuts();
              }}
              className="rounded bg-warning-solid px-2 py-0.5 text-micro font-semibold text-text-strong hover:opacity-90"
            >
              {t("settings.shortcuts.resetAllConfirmButton")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={!hasCustomShortcuts || !canSave}
            data-testid="reset-all-shortcuts"
            onClick={() => setConfirmResetShortcuts(true)}
            title={t("settings.shortcuts.resetAllTooltip")}
            className={resetBtnClass}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t("settings.shortcuts.resetAllLabel")}
          </button>
        );
      case "language":
        return (
          <button
            type="button"
            disabled={languageAtDefaults || !canSave}
            onClick={() => void resetLanguage()}
            title={t("settings.language.resetDefaultsTooltip")}
            className={resetBtnClass}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t("settings.language.resetDefaults")}
          </button>
        );
      case "git":
        return (
          <button
            type="button"
            disabled={gitAtDefaults || !canSave}
            onClick={() => {
              void resetGit().then(() => {
                void queryClient.invalidateQueries({ queryKey: ["gitEnv"] });
                void queryClient.invalidateQueries({
                  queryKey: ["diagnosticsInfo"],
                });
              });
            }}
            title={t("settings.git.resetDefaultsTooltip")}
            className={resetBtnClass}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t("settings.git.resetDefaults")}
          </button>
        );
      case "diff":
        return (
          <button
            type="button"
            disabled={diffAtDefaults || !canSave}
            onClick={() => void resetDiff()}
            title={t("settings.diff.resetDefaultsTooltip")}
            className={resetBtnClass}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t("settings.diff.resetDefaults")}
          </button>
        );
      case "updates":
        return (
          <button
            type="button"
            disabled={updatesAtDefaults || !canSave}
            onClick={() => void resetUpdates()}
            title={t("settings.updates.resetDefaultsTooltip")}
            className={resetBtnClass}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t("settings.updates.resetDefaults")}
          </button>
        );
      case "diagnostics":
        return null;
    }
  };

  const renderActivePanel = () => {
    switch (currentCategory.id) {
      case "appearance":
        return <AppearancePanel disabled={!canSave} />;
      case "code":
        return <CodeDiffPanel disabled={!canSave} />;
      case "general":
        return <GeneralPanel disabled={!canSave} />;
      case "language":
        return <LanguagePanel disabled={!canSave} />;
      case "git":
        return <GitPanel disabled={!canSave} />;
      case "diff":
        return <DiffPanel disabled={!canSave} />;
      case "updates":
        return <UpdatesPanel disabled={!canSave} prepareInstall={prepareInstall} />;
      case "diagnostics":
        return <DiagnosticsPanel />;
      default:
        return null;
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
        className="flex h-[min(86vh,700px)] w-full max-w-[980px] flex-col overflow-hidden rounded-xl border border-border-strong bg-panel text-xs text-text shadow-2xl"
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
                {t("settings.title")}
              </h2>
              <p className="truncate text-caption text-text-muted">
                {t("settings.subtitle")}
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
              aria-label={t("settings.closeAria")}
              title={t("settings.closeTitle")}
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
                    {t("common.dismiss")}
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
                      {t("settings.revert")}
                    </button>
                  )}
                  {canSave && (
                    <button
                      type="button"
                      onClick={() => void retrySave()}
                      className="rounded bg-danger-solid px-2 py-0.5 text-caption font-medium text-danger-fg hover:bg-danger-solid-hover"
                    >
                      {t("settings.retrySave")}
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
            aria-label={t("settings.categoriesAria")}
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
                      {t(category.labelKey)}
                    </span>
                    <span className="hidden truncate text-micro font-normal text-text-faint sm:block">
                      {t(category.subtitleKey)}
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
            <div
              id={`settings-panel-${currentCategory.id}`}
              role="tabpanel"
              aria-labelledby={`settings-tab-${currentCategory.id}`}
              className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 sm:p-5"
            >
              {renderActivePanel()}
            </div>
          )}
        </div>

        {/* Footer */}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border bg-chrome px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2 text-caption">
            {!canSave ? (
              <span
                className="inline-flex items-center gap-1.5 font-medium text-warning-text"
                title={saveDisabledReason ?? undefined}
              >
                <AlertTriangle className="h-3.5 w-3.5 text-warning-icon" />
                {t("settings.readOnly")}
              </span>
            ) : saveStatus === "saving" ? (
              <span className="inline-flex items-center gap-1.5 text-text-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-icon" />
                {t("settings.saving")}
              </span>
            ) : saveStatus === "error" ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-danger-text">
                <AlertCircle className="h-3.5 w-3.5 text-danger-icon" />
                {t("settings.saveFailed")}
              </span>
            ) : saveStatus === "saved" ? (
              <span className="inline-flex items-center gap-1.5 text-success-text">
                <Check className="h-3.5 w-3.5 text-success-icon" />
                {t("settings.saved")}
              </span>
            ) : (
              <span className="text-text-faint">
                {t("settings.autoSaveHint")}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {renderFooterResetControl()}
            <button
              type="button"
              onClick={requestClose}
              className="rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              {t("settings.done")}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
