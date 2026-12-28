import { create } from "zustand";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ALL_COMMAND_IDS,
  COMMAND_DEFINITION_MAP,
  isKnownCommandId,
} from "@/commands/commandDefinitions";
import { validateShortcutForCommand } from "@/commands/commandContext";
import type { CommandId } from "@/commands/commandTypes";
import { setLocalePreference } from "@/i18n";
import { ipc, normalizeAppError } from "@/lib/ipc";
import {
  appearanceEqual,
  computeEffectiveShortcuts,
  defaultAppearanceSettings,
  defaultDiffSettings,
  defaultGeneralSettings,
  defaultGitSettings,
  defaultLanguageSettings,
  defaultShortcutSettings,
  defaultUpdateSettings,
  diffEqual,
  generalEqual,
  gitEqual,
  languageEqual,
  normalizeAppearanceSettings,
  normalizeDiffSettings,
  normalizeGeneralSettings,
  normalizeGitSettings,
  normalizeLanguageSettings,
  normalizeShortcutSettings,
  normalizeUpdateSettings,
  shortcutsEqual,
  updatesEqual,
  validateAppearanceSettings,
  validateCustomGitPath,
  validateDiffSettings,
  validateGeneralSettings,
  validateGitSettings,
  validateLanguageSettings,
  validateShortcutBindings,
  validateSkippedVersion,
  validateUpdateSettings,
} from "@/lib/settingsModel";
import { isMacShortcutPlatform } from "@/lib/shortcutModel";
import { formatShortcut, normalizeShortcutString } from "@/lib/shortcutParser";
import {
  applyAppearanceToDocument,
  detectMediaSystemTheme,
  resolveEffectiveTheme,
  subscribeSystemTheme,
} from "@/lib/theme";
import type {
  AppLocale,
  AppSettings,
  AppSettingsState,
  AppearanceSettings,
  DiffSettings,
  GeneralSettings,
  GitSettings,
  LanguageSettings,
  ResolvedTheme,
  ShortcutSettings,
  ThemeMode,
  UpdateSettings,
} from "@/lib/types";

export type SettingsCategoryId =
  | "appearance"
  | "code"
  | "general"
  | "shortcuts"
  | "language"
  | "git"
  | "diff"
  | "updates"
  | "diagnostics";

export type SettingsSaveStatus = "idle" | "saving" | "saved" | "error";

type SettingsPartition =
  | "appearance"
  | "shortcuts"
  | "language"
  | "general"
  | "git"
  | "diff"
  | "updates";

const ALL_PARTITIONS: readonly SettingsPartition[] = [
  "appearance",
  "shortcuts",
  "language",
  "general",
  "git",
  "diff",
  "updates",
];

interface PartitionTracker {
  editSeq: number;
  persistedSeq: number;
  pending: "update" | "reset" | null;
  timer: ReturnType<typeof setTimeout> | null;
}

function createTracker(): PartitionTracker {
  return { editSeq: 0, persistedSeq: 0, pending: null, timer: null };
}

export interface SettingsPersistenceAdapter {
  isDesktop: () => boolean;
  getAppSettings: (reload?: boolean) => Promise<AppSettingsState>;
  updateAppearanceSettings: (
    appearance: AppearanceSettings,
    clientSeq?: number,
  ) => Promise<AppSettingsState>;
  resetAppearanceSettings: (clientSeq?: number) => Promise<AppSettingsState>;
  updateShortcutSettings?: (
    shortcuts: Pick<ShortcutSettings, "bindings">,
    clientSeq?: number,
  ) => Promise<AppSettingsState>;
  resetShortcutSettings?: (
    commandIds?: readonly string[],
    clientSeq?: number,
  ) => Promise<AppSettingsState>;
  updateLanguageSettings?: (
    language: Pick<LanguageSettings, "locale">,
    clientSeq?: number,
  ) => Promise<AppSettingsState>;
  resetLanguageSettings?: (clientSeq?: number) => Promise<AppSettingsState>;
  updateGeneralSettings?: (
    general: Pick<GeneralSettings, "confirmBeforeDiscard">,
    clientSeq?: number,
  ) => Promise<AppSettingsState>;
  resetGeneralSettings?: (clientSeq?: number) => Promise<AppSettingsState>;
  updateGitSettings?: (
    git: Pick<GitSettings, "customGitPath">,
    clientSeq?: number,
  ) => Promise<AppSettingsState>;
  resetGitSettings?: (clientSeq?: number) => Promise<AppSettingsState>;
  updateDiffSettings?: (
    diff: Pick<DiffSettings, "contextLines" | "ignoreWhitespace" | "wordWrap">,
    clientSeq?: number,
  ) => Promise<AppSettingsState>;
  resetDiffSettings?: (clientSeq?: number) => Promise<AppSettingsState>;
  updateUpdatesSettings?: (
    updates: Pick<UpdateSettings, "autoCheck" | "channel" | "skippedVersion">,
    clientSeq?: number,
  ) => Promise<AppSettingsState>;
  resetUpdatesSettings?: (clientSeq?: number) => Promise<AppSettingsState>;
  syncWindowTheme: (
    theme: ThemeMode,
  ) => Promise<{ systemTheme: ResolvedTheme | null }>;
}

const defaultAdapter: SettingsPersistenceAdapter = {
  isDesktop: () => ipc.isDesktop(),
  getAppSettings: (reload = false) => ipc.getAppSettings(reload),
  updateAppearanceSettings: (appearance, clientSeq) =>
    ipc.updateAppearanceSettings(appearance, clientSeq),
  resetAppearanceSettings: (clientSeq) =>
    ipc.resetAppearanceSettings(clientSeq),
  updateShortcutSettings: (shortcuts, clientSeq) =>
    ipc.updateShortcutSettings(shortcuts, clientSeq),
  resetShortcutSettings: (commandIds, clientSeq) =>
    ipc.resetShortcutSettings(commandIds, clientSeq),
  updateLanguageSettings: (language, clientSeq) =>
    ipc.updateLanguageSettings(language, clientSeq),
  resetLanguageSettings: (clientSeq) => ipc.resetLanguageSettings(clientSeq),
  updateGeneralSettings: (general, clientSeq) =>
    ipc.updateGeneralSettings(general, clientSeq),
  resetGeneralSettings: (clientSeq) => ipc.resetGeneralSettings(clientSeq),
  updateGitSettings: (git, clientSeq) => ipc.updateGitSettings(git, clientSeq),
  resetGitSettings: (clientSeq) => ipc.resetGitSettings(clientSeq),
  updateDiffSettings: (diff, clientSeq) =>
    ipc.updateDiffSettings(diff, clientSeq),
  resetDiffSettings: (clientSeq) => ipc.resetDiffSettings(clientSeq),
  updateUpdatesSettings: (updates, clientSeq) =>
    ipc.updateUpdatesSettings(updates, clientSeq),
  resetUpdatesSettings: (clientSeq) => ipc.resetUpdatesSettings(clientSeq),
  syncWindowTheme: (theme) => ipc.syncWindowTheme(theme),
};

interface PartitionStatusState {
  appearanceSaveStatus: SettingsSaveStatus;
  appearanceSaveError: string | null;
  shortcutsSaveStatus: SettingsSaveStatus;
  shortcutsSaveError: string | null;
  languageSaveStatus: SettingsSaveStatus;
  languageSaveError: string | null;
  generalSaveStatus: SettingsSaveStatus;
  generalSaveError: string | null;
  gitSaveStatus: SettingsSaveStatus;
  gitSaveError: string | null;
  diffSaveStatus: SettingsSaveStatus;
  diffSaveError: string | null;
  updatesSaveStatus: SettingsSaveStatus;
  updatesSaveError: string | null;
}

interface SettingsStoreState extends PartitionStatusState {
  persisted: AppearanceSettings;
  appearance: AppearanceSettings;
  persistedShortcuts: ShortcutSettings;
  shortcuts: ShortcutSettings;
  effectiveShortcuts: Record<CommandId, string | null>;
  persistedLanguage: LanguageSettings;
  language: LanguageSettings;
  persistedGeneral: GeneralSettings;
  general: GeneralSettings;
  persistedGit: GitSettings;
  git: GitSettings;
  persistedDiff: DiffSettings;
  diff: DiffSettings;
  persistedUpdates: UpdateSettings;
  updates: UpdateSettings;
  systemTheme: ResolvedTheme;
  resolvedTheme: ResolvedTheme;
  loaded: boolean;
  loading: boolean;
  revision: number;
  canSave: boolean;
  saveDisabledReason: string | null;
  loadNotice: string | null;
  saveStatus: SettingsSaveStatus;
  saveError: string | null;
  settingsOpen: boolean;
  activeCategory: SettingsCategoryId;
  autoCheckUpdatesOnOpen: boolean;

  loadSettings: (options?: { reload?: boolean }) => Promise<void>;
  updateAppearance: (
    patch: Partial<AppearanceSettings>,
    options?: { debounceMs?: number },
  ) => void;
  setTheme: (theme: ThemeMode) => void;
  resetAppearance: () => Promise<void>;
  setCommandShortcut: (
    commandId: CommandId,
    shortcut: string,
    options?: { unbindCommandIds?: readonly CommandId[] },
  ) => void;
  clearCommandShortcut: (commandId: CommandId) => void;
  resetCommandShortcut: (
    commandId: CommandId,
    options?: { unbindCommandIds?: readonly CommandId[] },
  ) => void;
  resetAllShortcuts: () => Promise<void>;
  updateLanguage: (patch: Partial<LanguageSettings>) => void;
  setLocale: (locale: AppLocale) => void;
  resetLanguage: () => Promise<void>;
  updateGeneral: (patch: Partial<GeneralSettings>) => void;
  resetGeneral: () => Promise<void>;
  updateGit: (patch: Partial<GitSettings>) => void;
  setCustomGitPath: (customGitPath: string | null) => Promise<void>;
  resetGit: () => Promise<void>;
  updateDiff: (
    patch: Partial<DiffSettings>,
    options?: { debounceMs?: number },
  ) => void;
  resetDiff: () => Promise<void>;
  updateUpdates: (patch: Partial<UpdateSettings>) => void;
  resetUpdates: () => Promise<void>;
  retrySave: () => Promise<void>;
  revertToPersisted: () => void;
  revertAppearanceToPersisted: () => void;
  revertShortcutsToPersisted: () => void;
  revertLanguageToPersisted: () => void;
  revertGeneralToPersisted: () => void;
  revertGitToPersisted: () => void;
  revertDiffToPersisted: () => void;
  revertUpdatesToPersisted: () => void;
  setSystemTheme: (next: ResolvedTheme) => void;
  openSettings: (category?: SettingsCategoryId) => void;
  openUpdatesAndCheck: () => void;
  consumeAutoCheckUpdatesOnOpen: () => boolean;
  closeSettings: () => void;
  setActiveCategory: (category: SettingsCategoryId) => void;
  clearLoadNotice: () => void;
  flushPendingSave: () => Promise<void>;
}

let adapter: SettingsPersistenceAdapter = defaultAdapter;

// Shared monotonic sequence sent to Rust across ALL settings partitions.
let dispatchSeq = 0;

// Independent per-partition edit trackers coordinated by a single save queue.
const trackers: Record<SettingsPartition, PartitionTracker> = {
  appearance: createTracker(),
  shortcuts: createTracker(),
  language: createTracker(),
  general: createTracker(),
  git: createTracker(),
  diff: createTracker(),
  updates: createTracker(),
};

let inFlightPromise: Promise<void> | null = null;
let windowSyncSeq = 0;
let syncingWindowOverride = false;
let systemThemeUnsubscribe: (() => void) | null = null;
let systemThemeSubscriberCount = 0;

function clearPartitionTimer(partition: SettingsPartition) {
  const tracker = trackers[partition];
  if (tracker.timer !== null) {
    clearTimeout(tracker.timer);
    tracker.timer = null;
  }
}

function clearAllTimers() {
  for (const partition of ALL_PARTITIONS) {
    clearPartitionTimer(partition);
  }
}

function getPartitionStatus(
  state: PartitionStatusState,
  partition: SettingsPartition,
): SettingsSaveStatus {
  switch (partition) {
    case "appearance":
      return state.appearanceSaveStatus;
    case "shortcuts":
      return state.shortcutsSaveStatus;
    case "language":
      return state.languageSaveStatus;
    case "general":
      return state.generalSaveStatus;
    case "git":
      return state.gitSaveStatus;
    case "diff":
      return state.diffSaveStatus;
    case "updates":
      return state.updatesSaveStatus;
  }
}

function getPartitionError(
  state: PartitionStatusState,
  partition: SettingsPartition,
): string | null {
  switch (partition) {
    case "appearance":
      return state.appearanceSaveError;
    case "shortcuts":
      return state.shortcutsSaveError;
    case "language":
      return state.languageSaveError;
    case "general":
      return state.generalSaveError;
    case "git":
      return state.gitSaveError;
    case "diff":
      return state.diffSaveError;
    case "updates":
      return state.updatesSaveError;
  }
}

function partitionStatusPatch(
  partition: SettingsPartition,
  status: SettingsSaveStatus,
  error: string | null,
): Partial<PartitionStatusState> {
  switch (partition) {
    case "appearance":
      return { appearanceSaveStatus: status, appearanceSaveError: error };
    case "shortcuts":
      return { shortcutsSaveStatus: status, shortcutsSaveError: error };
    case "language":
      return { languageSaveStatus: status, languageSaveError: error };
    case "general":
      return { generalSaveStatus: status, generalSaveError: error };
    case "git":
      return { gitSaveStatus: status, gitSaveError: error };
    case "diff":
      return { diffSaveStatus: status, diffSaveError: error };
    case "updates":
      return { updatesSaveStatus: status, updatesSaveError: error };
  }
}

function deriveAggregateSaveState(
  statuses: PartitionStatusState,
): { saveStatus: SettingsSaveStatus; saveError: string | null } {
  // Never allow one partition's success to mask another partition's failure.
  const errorMessages: string[] = [];
  let hasError = false;
  let hasSaving = false;
  let hasSaved = false;

  for (const partition of ALL_PARTITIONS) {
    const status = getPartitionStatus(statuses, partition);
    if (status === "error") {
      hasError = true;
      const msg = getPartitionError(statuses, partition);
      if (msg) errorMessages.push(msg);
    } else if (status === "saving") {
      hasSaving = true;
    } else if (status === "saved") {
      hasSaved = true;
    }
  }

  if (hasError) {
    const unique = [...new Set(errorMessages)];
    return {
      saveStatus: "error",
      saveError:
        unique.length > 0 ? unique.join(" ") : "Failed to save settings.",
    };
  }
  if (hasSaving) {
    return { saveStatus: "saving", saveError: null };
  }
  if (hasSaved) {
    return { saveStatus: "saved", saveError: null };
  }
  return { saveStatus: "idle", saveError: null };
}

function setPartitionSaveState(
  partition: SettingsPartition,
  status: SettingsSaveStatus,
  error: string | null,
) {
  useSettingsStore.setState((state) => {
    const nextStatuses: PartitionStatusState = {
      appearanceSaveStatus: state.appearanceSaveStatus,
      appearanceSaveError: state.appearanceSaveError,
      shortcutsSaveStatus: state.shortcutsSaveStatus,
      shortcutsSaveError: state.shortcutsSaveError,
      languageSaveStatus: state.languageSaveStatus,
      languageSaveError: state.languageSaveError,
      generalSaveStatus: state.generalSaveStatus,
      generalSaveError: state.generalSaveError,
      gitSaveStatus: state.gitSaveStatus,
      gitSaveError: state.gitSaveError,
      diffSaveStatus: state.diffSaveStatus,
      diffSaveError: state.diffSaveError,
      updatesSaveStatus: state.updatesSaveStatus,
      updatesSaveError: state.updatesSaveError,
      ...partitionStatusPatch(partition, status, error),
    };
    return {
      ...nextStatuses,
      ...deriveAggregateSaveState(nextStatuses),
    };
  });
}

function isPartitionIdle(
  state: PartitionStatusState,
  partition: SettingsPartition,
): boolean {
  const tracker = trackers[partition];
  const status = getPartitionStatus(state, partition);
  return (
    tracker.pending === null &&
    tracker.timer === null &&
    status !== "saving" &&
    status !== "error"
  );
}

/**
 * Sync persisted snapshots of unrelated idle partitions from a backend save
 * response without ever overwriting an active, debounced, or failed preview.
 */
function syncIdleOtherPersisted(
  state: SettingsStoreState,
  settings: AppSettings,
  ownPartition: SettingsPartition,
): Partial<SettingsStoreState> {
  const patch: Partial<SettingsStoreState> = {};
  if (ownPartition !== "appearance" && isPartitionIdle(state, "appearance")) {
    patch.persisted = normalizeAppearanceSettings(settings.appearance);
  }
  if (ownPartition !== "shortcuts" && isPartitionIdle(state, "shortcuts")) {
    patch.persistedShortcuts = normalizeShortcutSettings(settings.shortcuts);
  }
  if (ownPartition !== "language" && isPartitionIdle(state, "language")) {
    patch.persistedLanguage = normalizeLanguageSettings(settings.language);
  }
  if (ownPartition !== "general" && isPartitionIdle(state, "general")) {
    patch.persistedGeneral = normalizeGeneralSettings(settings.general);
  }
  if (ownPartition !== "git" && isPartitionIdle(state, "git")) {
    patch.persistedGit = normalizeGitSettings(settings.git);
  }
  if (ownPartition !== "diff" && isPartitionIdle(state, "diff")) {
    patch.persistedDiff = normalizeDiffSettings(settings.diff);
  }
  if (ownPartition !== "updates" && isPartitionIdle(state, "updates")) {
    patch.persistedUpdates = normalizeUpdateSettings(settings.updates);
  }
  return patch;
}

function idleAllPartitionStatuses(): PartitionStatusState {
  return {
    appearanceSaveStatus: "idle",
    appearanceSaveError: null,
    shortcutsSaveStatus: "idle",
    shortcutsSaveError: null,
    languageSaveStatus: "idle",
    languageSaveError: null,
    generalSaveStatus: "idle",
    generalSaveError: null,
    gitSaveStatus: "idle",
    gitSaveError: null,
    diffSaveStatus: "idle",
    diffSaveError: null,
    updatesSaveStatus: "idle",
    updatesSaveError: null,
  };
}

function readOnlyErrorReason(state: Pick<SettingsStoreState, "saveDisabledReason">): string {
  return state.saveDisabledReason ?? "Saving settings is currently disabled.";
}

async function syncNativeWindowTheme(
  mode: ThemeMode,
  previousMode: ThemeMode | null,
): Promise<void> {
  if (!adapter.isDesktop()) return;
  if (previousMode === null && mode === "system") return;
  const seq = ++windowSyncSeq;
  const isFixedOverride = mode !== "system";
  syncingWindowOverride = isFixedOverride;
  try {
    const result = await adapter.syncWindowTheme(mode);
    if (seq !== windowSyncSeq) return;
    if (mode === "system") {
      await new Promise<void>((resolve) => {
        if (
          typeof window !== "undefined" &&
          typeof window.requestAnimationFrame === "function"
        ) {
          window.requestAnimationFrame(() => resolve());
        } else {
          setTimeout(resolve, 0);
        }
      });
      if (seq !== windowSyncSeq) return;
      const currentMode = useSettingsStore.getState().appearance.theme;
      if (currentMode === "system") {
        const mediaTheme = detectMediaSystemTheme();
        const nextSystem =
          typeof window !== "undefined" && typeof window.matchMedia === "function"
            ? mediaTheme
            : (result.systemTheme ?? mediaTheme);
        useSettingsStore.getState().setSystemTheme(nextSystem);
      }
    }
  } catch {
    // Native titlebar sync is best-effort; CSS theme remains fully functional.
  } finally {
    if (seq === windowSyncSeq && isFixedOverride) {
      syncingWindowOverride = false;
    }
  }
}

function isPartitionReady(partition: SettingsPartition): boolean {
  const tracker = trackers[partition];
  return tracker.pending !== null && tracker.timer === null;
}

function hasReadyPendingWork(): boolean {
  return ALL_PARTITIONS.some(isPartitionReady);
}

function applyPartitionSuccessState(
  state: SettingsStoreState,
  partition: SettingsPartition,
  status: SettingsSaveStatus,
  extraPatch: Partial<SettingsStoreState>,
): Partial<SettingsStoreState> {
  const nextStatuses: PartitionStatusState = {
    appearanceSaveStatus: state.appearanceSaveStatus,
    appearanceSaveError: state.appearanceSaveError,
    shortcutsSaveStatus: state.shortcutsSaveStatus,
    shortcutsSaveError: state.shortcutsSaveError,
    languageSaveStatus: state.languageSaveStatus,
    languageSaveError: state.languageSaveError,
    generalSaveStatus: state.generalSaveStatus,
    generalSaveError: state.generalSaveError,
    gitSaveStatus: state.gitSaveStatus,
    gitSaveError: state.gitSaveError,
    diffSaveStatus: state.diffSaveStatus,
    diffSaveError: state.diffSaveError,
    updatesSaveStatus: state.updatesSaveStatus,
    updatesSaveError: state.updatesSaveError,
    ...partitionStatusPatch(partition, status, null),
  };
  return {
    ...extraPatch,
    ...nextStatuses,
    ...deriveAggregateSaveState(nextStatuses),
  };
}

async function processAppearanceSave(): Promise<void> {
  const tracker = trackers.appearance;
  const mode = tracker.pending;
  tracker.pending = null;
  if (!mode) return;

  const capturedEditSeq = tracker.editSeq;
  const targetAppearance = { ...useSettingsStore.getState().appearance };

  const validationError = validateAppearanceSettings(targetAppearance);
  if (validationError) {
    setPartitionSaveState("appearance", "error", validationError);
    return;
  }

  if (!useSettingsStore.getState().canSave) {
    setPartitionSaveState(
      "appearance",
      "error",
      readOnlyErrorReason(useSettingsStore.getState()),
    );
    return;
  }

  setPartitionSaveState("appearance", "saving", null);

  if (!adapter.isDesktop()) {
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);
    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;
    useSettingsStore.setState((state) =>
      applyPartitionSuccessState(state, "appearance", isLatest ? "saved" : "saving", {
        persisted: targetAppearance,
        revision: state.revision + 1,
      }),
    );
    return;
  }

  const clientSeq = ++dispatchSeq;
  try {
    const response =
      mode === "reset"
        ? await adapter.resetAppearanceSettings(clientSeq)
        : await adapter.updateAppearanceSettings(targetAppearance, clientSeq);
    const savedAppearance = normalizeAppearanceSettings(
      response.settings.appearance,
    );
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);

    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;

    useSettingsStore.setState((state) => {
      const nextAppearance = isLatest ? savedAppearance : state.appearance;
      const nextResolved = resolveEffectiveTheme(
        nextAppearance.theme,
        state.systemTheme,
      );
      if (isLatest) {
        applyAppearanceToDocument(nextAppearance, nextResolved);
      }
      return applyPartitionSuccessState(
        state,
        "appearance",
        isLatest ? "saved" : "saving",
        {
          persisted: savedAppearance,
          appearance: nextAppearance,
          resolvedTheme: nextResolved,
          ...syncIdleOtherPersisted(state, response.settings, "appearance"),
          revision: response.revision,
          canSave: response.canSave,
          saveDisabledReason: response.saveDisabledReason,
        },
      );
    });
  } catch (err) {
    const appErr = normalizeAppError(err);
    if (tracker.editSeq === capturedEditSeq) {
      setPartitionSaveState("appearance", "error", appErr.message);
    }
  }
}

async function processShortcutsSave(): Promise<void> {
  const tracker = trackers.shortcuts;
  const mode = tracker.pending;
  tracker.pending = null;
  if (!mode) return;

  const capturedEditSeq = tracker.editSeq;
  const targetBindings = { ...useSettingsStore.getState().shortcuts.bindings };

  const validationError = validateShortcutBindings(targetBindings);
  if (validationError) {
    setPartitionSaveState("shortcuts", "error", validationError);
    return;
  }

  if (!useSettingsStore.getState().canSave) {
    setPartitionSaveState(
      "shortcuts",
      "error",
      readOnlyErrorReason(useSettingsStore.getState()),
    );
    return;
  }

  setPartitionSaveState("shortcuts", "saving", null);

  if (!adapter.isDesktop() || !adapter.updateShortcutSettings) {
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);
    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;
    useSettingsStore.setState((state) =>
      applyPartitionSuccessState(state, "shortcuts", isLatest ? "saved" : "saving", {
        persistedShortcuts: { bindings: targetBindings },
        revision: state.revision + 1,
      }),
    );
    return;
  }

  const clientSeq = ++dispatchSeq;
  try {
    const response =
      mode === "reset" && adapter.resetShortcutSettings
        ? await adapter.resetShortcutSettings(ALL_COMMAND_IDS, clientSeq)
        : await adapter.updateShortcutSettings(
            { bindings: targetBindings },
            clientSeq,
          );
    const savedShortcuts = normalizeShortcutSettings(
      response.settings.shortcuts,
    );
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);

    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;

    useSettingsStore.setState((state) => {
      const nextShortcuts = isLatest ? savedShortcuts : state.shortcuts;
      return applyPartitionSuccessState(
        state,
        "shortcuts",
        isLatest ? "saved" : "saving",
        {
          persistedShortcuts: savedShortcuts,
          shortcuts: nextShortcuts,
          effectiveShortcuts: computeEffectiveShortcuts(nextShortcuts),
          ...syncIdleOtherPersisted(state, response.settings, "shortcuts"),
          revision: response.revision,
          canSave: response.canSave,
          saveDisabledReason: response.saveDisabledReason,
        },
      );
    });
  } catch (err) {
    const appErr = normalizeAppError(err);
    if (tracker.editSeq === capturedEditSeq) {
      setPartitionSaveState("shortcuts", "error", appErr.message);
    }
  }
}

async function processLanguageSave(): Promise<void> {
  const tracker = trackers.language;
  const mode = tracker.pending;
  tracker.pending = null;
  if (!mode) return;

  const capturedEditSeq = tracker.editSeq;
  const targetLanguage = { ...useSettingsStore.getState().language };

  const validationError = validateLanguageSettings(targetLanguage);
  if (validationError) {
    setPartitionSaveState("language", "error", validationError);
    return;
  }

  if (!useSettingsStore.getState().canSave) {
    setPartitionSaveState(
      "language",
      "error",
      readOnlyErrorReason(useSettingsStore.getState()),
    );
    return;
  }

  setPartitionSaveState("language", "saving", null);

  if (!adapter.isDesktop() || !adapter.updateLanguageSettings) {
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);
    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;
    useSettingsStore.setState((state) =>
      applyPartitionSuccessState(state, "language", isLatest ? "saved" : "saving", {
        persistedLanguage: targetLanguage,
        revision: state.revision + 1,
      }),
    );
    return;
  }

  const clientSeq = ++dispatchSeq;
  try {
    const response =
      mode === "reset" && adapter.resetLanguageSettings
        ? await adapter.resetLanguageSettings(clientSeq)
        : await adapter.updateLanguageSettings(
            { locale: targetLanguage.locale },
            clientSeq,
          );
    const savedLanguage = normalizeLanguageSettings(response.settings.language);
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);

    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;

    if (isLatest) {
      setLocalePreference(savedLanguage.locale);
    }

    useSettingsStore.setState((state) =>
      applyPartitionSuccessState(
        state,
        "language",
        isLatest ? "saved" : "saving",
        {
          persistedLanguage: savedLanguage,
          language: isLatest ? savedLanguage : state.language,
          ...syncIdleOtherPersisted(state, response.settings, "language"),
          revision: response.revision,
          canSave: response.canSave,
          saveDisabledReason: response.saveDisabledReason,
        },
      ),
    );
  } catch (err) {
    const appErr = normalizeAppError(err);
    if (tracker.editSeq === capturedEditSeq) {
      setPartitionSaveState("language", "error", appErr.message);
    }
  }
}

async function processGeneralSave(): Promise<void> {
  const tracker = trackers.general;
  const mode = tracker.pending;
  tracker.pending = null;
  if (!mode) return;

  const capturedEditSeq = tracker.editSeq;
  const targetGeneral = { ...useSettingsStore.getState().general };

  const validationError = validateGeneralSettings(targetGeneral);
  if (validationError) {
    setPartitionSaveState("general", "error", validationError);
    return;
  }

  if (!useSettingsStore.getState().canSave) {
    setPartitionSaveState(
      "general",
      "error",
      readOnlyErrorReason(useSettingsStore.getState()),
    );
    return;
  }

  setPartitionSaveState("general", "saving", null);

  if (!adapter.isDesktop() || !adapter.updateGeneralSettings) {
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);
    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;
    useSettingsStore.setState((state) =>
      applyPartitionSuccessState(state, "general", isLatest ? "saved" : "saving", {
        persistedGeneral: targetGeneral,
        revision: state.revision + 1,
      }),
    );
    return;
  }

  const clientSeq = ++dispatchSeq;
  try {
    const response =
      mode === "reset" && adapter.resetGeneralSettings
        ? await adapter.resetGeneralSettings(clientSeq)
        : await adapter.updateGeneralSettings(
            { confirmBeforeDiscard: targetGeneral.confirmBeforeDiscard },
            clientSeq,
          );
    const savedGeneral = normalizeGeneralSettings(response.settings.general);
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);

    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;

    useSettingsStore.setState((state) =>
      applyPartitionSuccessState(
        state,
        "general",
        isLatest ? "saved" : "saving",
        {
          persistedGeneral: savedGeneral,
          general: isLatest ? savedGeneral : state.general,
          ...syncIdleOtherPersisted(state, response.settings, "general"),
          revision: response.revision,
          canSave: response.canSave,
          saveDisabledReason: response.saveDisabledReason,
        },
      ),
    );
  } catch (err) {
    const appErr = normalizeAppError(err);
    if (tracker.editSeq === capturedEditSeq) {
      setPartitionSaveState("general", "error", appErr.message);
    }
  }
}

async function processGitSave(): Promise<void> {
  const tracker = trackers.git;
  const mode = tracker.pending;
  tracker.pending = null;
  if (!mode) return;

  const capturedEditSeq = tracker.editSeq;
  const targetGit = { ...useSettingsStore.getState().git };

  const validationError = validateGitSettings(targetGit);
  if (validationError) {
    setPartitionSaveState("git", "error", validationError);
    return;
  }

  if (!useSettingsStore.getState().canSave) {
    setPartitionSaveState(
      "git",
      "error",
      readOnlyErrorReason(useSettingsStore.getState()),
    );
    return;
  }

  setPartitionSaveState("git", "saving", null);

  if (!adapter.isDesktop() || !adapter.updateGitSettings) {
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);
    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;
    useSettingsStore.setState((state) =>
      applyPartitionSuccessState(state, "git", isLatest ? "saved" : "saving", {
        persistedGit: targetGit,
        revision: state.revision + 1,
      }),
    );
    return;
  }

  const clientSeq = ++dispatchSeq;
  try {
    const response =
      mode === "reset" && adapter.resetGitSettings
        ? await adapter.resetGitSettings(clientSeq)
        : await adapter.updateGitSettings(
            { customGitPath: targetGit.customGitPath },
            clientSeq,
          );
    const savedGit = normalizeGitSettings(response.settings.git);
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);

    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;

    useSettingsStore.setState((state) =>
      applyPartitionSuccessState(
        state,
        "git",
        isLatest ? "saved" : "saving",
        {
          persistedGit: savedGit,
          git: isLatest ? savedGit : state.git,
          ...syncIdleOtherPersisted(state, response.settings, "git"),
          revision: response.revision,
          canSave: response.canSave,
          saveDisabledReason: response.saveDisabledReason,
        },
      ),
    );
  } catch (err) {
    const appErr = normalizeAppError(err);
    if (tracker.editSeq === capturedEditSeq) {
      setPartitionSaveState("git", "error", appErr.message);
    }
  }
}

async function processDiffSave(): Promise<void> {
  const tracker = trackers.diff;
  const mode = tracker.pending;
  tracker.pending = null;
  if (!mode) return;

  const capturedEditSeq = tracker.editSeq;
  const targetDiff = { ...useSettingsStore.getState().diff };

  const validationError = validateDiffSettings(targetDiff);
  if (validationError) {
    setPartitionSaveState("diff", "error", validationError);
    return;
  }

  if (!useSettingsStore.getState().canSave) {
    setPartitionSaveState(
      "diff",
      "error",
      readOnlyErrorReason(useSettingsStore.getState()),
    );
    return;
  }

  setPartitionSaveState("diff", "saving", null);

  if (!adapter.isDesktop() || !adapter.updateDiffSettings) {
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);
    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;
    useSettingsStore.setState((state) =>
      applyPartitionSuccessState(state, "diff", isLatest ? "saved" : "saving", {
        persistedDiff: targetDiff,
        revision: state.revision + 1,
      }),
    );
    return;
  }

  const clientSeq = ++dispatchSeq;
  try {
    const response =
      mode === "reset" && adapter.resetDiffSettings
        ? await adapter.resetDiffSettings(clientSeq)
        : await adapter.updateDiffSettings(
            {
              contextLines: targetDiff.contextLines,
              ignoreWhitespace: targetDiff.ignoreWhitespace,
              wordWrap: targetDiff.wordWrap,
            },
            clientSeq,
          );
    const savedDiff = normalizeDiffSettings(response.settings.diff);
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);

    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;

    useSettingsStore.setState((state) =>
      applyPartitionSuccessState(
        state,
        "diff",
        isLatest ? "saved" : "saving",
        {
          persistedDiff: savedDiff,
          diff: isLatest ? savedDiff : state.diff,
          ...syncIdleOtherPersisted(state, response.settings, "diff"),
          revision: response.revision,
          canSave: response.canSave,
          saveDisabledReason: response.saveDisabledReason,
        },
      ),
    );
  } catch (err) {
    const appErr = normalizeAppError(err);
    if (tracker.editSeq === capturedEditSeq) {
      setPartitionSaveState("diff", "error", appErr.message);
    }
  }
}

async function processUpdatesSave(): Promise<void> {
  const tracker = trackers.updates;
  const mode = tracker.pending;
  tracker.pending = null;
  if (!mode) return;

  const capturedEditSeq = tracker.editSeq;
  const targetUpdates = { ...useSettingsStore.getState().updates };

  const validationError = validateUpdateSettings(targetUpdates);
  if (validationError) {
    setPartitionSaveState("updates", "error", validationError);
    return;
  }

  if (!useSettingsStore.getState().canSave) {
    setPartitionSaveState(
      "updates",
      "error",
      readOnlyErrorReason(useSettingsStore.getState()),
    );
    return;
  }

  setPartitionSaveState("updates", "saving", null);

  if (!adapter.isDesktop() || !adapter.updateUpdatesSettings) {
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);
    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;
    useSettingsStore.setState((state) =>
      applyPartitionSuccessState(state, "updates", isLatest ? "saved" : "saving", {
        persistedUpdates: targetUpdates,
        revision: state.revision + 1,
      }),
    );
    return;
  }

  const clientSeq = ++dispatchSeq;
  try {
    const response =
      mode === "reset" && adapter.resetUpdatesSettings
        ? await adapter.resetUpdatesSettings(clientSeq)
        : await adapter.updateUpdatesSettings(
            {
              autoCheck: targetUpdates.autoCheck,
              channel: targetUpdates.channel,
              skippedVersion: targetUpdates.skippedVersion,
            },
            clientSeq,
          );
    const savedUpdates = normalizeUpdateSettings(response.settings.updates);
    tracker.persistedSeq = Math.max(tracker.persistedSeq, capturedEditSeq);

    const isLatest =
      tracker.editSeq === capturedEditSeq && tracker.pending === null;

    useSettingsStore.setState((state) =>
      applyPartitionSuccessState(
        state,
        "updates",
        isLatest ? "saved" : "saving",
        {
          persistedUpdates: savedUpdates,
          updates: isLatest ? savedUpdates : state.updates,
          ...syncIdleOtherPersisted(state, response.settings, "updates"),
          revision: response.revision,
          canSave: response.canSave,
          saveDisabledReason: response.saveDisabledReason,
        },
      ),
    );
  } catch (err) {
    const appErr = normalizeAppError(err);
    if (tracker.editSeq === capturedEditSeq) {
      setPartitionSaveState("updates", "error", appErr.message);
    }
  }
}

async function drainSaveQueue(): Promise<void> {
  if (inFlightPromise) {
    await inFlightPromise;
    if (hasReadyPendingWork()) {
      await drainSaveQueue();
    }
    return;
  }

  const run = async () => {
    while (hasReadyPendingWork()) {
      if (isPartitionReady("appearance")) await processAppearanceSave();
      if (isPartitionReady("shortcuts")) await processShortcutsSave();
      if (isPartitionReady("language")) await processLanguageSave();
      if (isPartitionReady("general")) await processGeneralSave();
      if (isPartitionReady("git")) await processGitSave();
      if (isPartitionReady("diff")) await processDiffSave();
      if (isPartitionReady("updates")) await processUpdatesSave();
    }
  };

  inFlightPromise = run().finally(() => {
    inFlightPromise = null;
    if (hasReadyPendingWork()) {
      void drainSaveQueue();
    }
  });
  await inFlightPromise;
}

function enqueuePartitionSave(
  partition: SettingsPartition,
  mode: "update" | "reset",
  debounceMs = 0,
): void {
  const tracker = trackers[partition];
  tracker.pending = mode;
  clearPartitionTimer(partition);
  if (debounceMs > 0) {
    setPartitionSaveState(partition, "saving", null);
    tracker.timer = setTimeout(() => {
      tracker.timer = null;
      void drainSaveQueue();
    }, debounceMs);
  } else {
    void drainSaveQueue();
  }
}

function cloneBindings(
  bindings: Readonly<Record<string, string | null>>,
): Record<string, string | null> {
  return { ...bindings };
}

const initialSystemTheme = detectMediaSystemTheme();
const initialAppearance = defaultAppearanceSettings();
const initialShortcuts = defaultShortcutSettings();
const initialLanguage = defaultLanguageSettings();
const initialGeneral = defaultGeneralSettings();
const initialGit = defaultGitSettings();
const initialDiff = defaultDiffSettings();
const initialUpdates = defaultUpdateSettings();

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  persisted: initialAppearance,
  appearance: initialAppearance,
  persistedShortcuts: initialShortcuts,
  shortcuts: initialShortcuts,
  effectiveShortcuts: computeEffectiveShortcuts(initialShortcuts),
  persistedLanguage: initialLanguage,
  language: initialLanguage,
  persistedGeneral: initialGeneral,
  general: initialGeneral,
  persistedGit: initialGit,
  git: initialGit,
  persistedDiff: initialDiff,
  diff: initialDiff,
  persistedUpdates: initialUpdates,
  updates: initialUpdates,
  systemTheme: initialSystemTheme,
  resolvedTheme: resolveEffectiveTheme(
    initialAppearance.theme,
    initialSystemTheme,
  ),
  loaded: false,
  loading: false,
  revision: 0,
  canSave: true,
  saveDisabledReason: null,
  loadNotice: null,
  ...idleAllPartitionStatuses(),
  saveStatus: "idle",
  saveError: null,
  settingsOpen: false,
  activeCategory: "appearance",
  autoCheckUpdatesOnOpen: false,

  loadSettings: async (options) => {
    const reload = options?.reload ?? false;
    if (get().loading && !reload) return;
    set({ loading: true });

    const currentSystem = detectMediaSystemTheme();
    if (!adapter.isDesktop()) {
      const current = get();
      const appearance = current.loaded
        ? current.appearance
        : defaultAppearanceSettings();
      const shortcuts = current.loaded
        ? current.shortcuts
        : defaultShortcutSettings();
      const language = current.loaded
        ? current.language
        : defaultLanguageSettings();
      const general = current.loaded
        ? current.general
        : defaultGeneralSettings();
      const git = current.loaded ? current.git : defaultGitSettings();
      const diff = current.loaded ? current.diff : defaultDiffSettings();
      const updates = current.loaded
        ? current.updates
        : defaultUpdateSettings();
      const resolvedTheme = resolveEffectiveTheme(
        appearance.theme,
        currentSystem,
      );
      applyAppearanceToDocument(appearance, resolvedTheme);
      setLocalePreference(language.locale);
      set({
        persisted: appearance,
        appearance,
        persistedShortcuts: shortcuts,
        shortcuts,
        effectiveShortcuts: computeEffectiveShortcuts(shortcuts),
        persistedLanguage: language,
        language,
        persistedGeneral: general,
        general,
        persistedGit: git,
        git,
        persistedDiff: diff,
        diff,
        persistedUpdates: updates,
        updates,
        systemTheme: currentSystem,
        resolvedTheme,
        loaded: true,
        loading: false,
        canSave: true,
        saveDisabledReason: null,
        loadNotice: null,
      });
      return;
    }

    try {
      const state = await adapter.getAppSettings(reload);
      // WebView reloads reset JS globals while the Rust store stays alive.
      dispatchSeq = Math.max(dispatchSeq, state.lastClientSeq);
      const appearance = normalizeAppearanceSettings(state.settings.appearance);
      const shortcuts = normalizeShortcutSettings(state.settings.shortcuts);
      const language = normalizeLanguageSettings(state.settings.language);
      const general = normalizeGeneralSettings(state.settings.general);
      const git = normalizeGitSettings(state.settings.git);
      const diff = normalizeDiffSettings(state.settings.diff);
      const updates = normalizeUpdateSettings(state.settings.updates);
      const effectiveShortcuts = computeEffectiveShortcuts(shortcuts);
      const ignored = Object.entries(shortcuts.bindings)
        .filter(
          ([id, value]) => isKnownCommandId(id) && effectiveShortcuts[id] !== value,
        )
        .map(([id]) => id);
      const nativeOsTheme =
        state.systemTheme === "dark" || state.systemTheme === "light"
          ? state.systemTheme
          : null;
      const effectiveSystemTheme: ResolvedTheme =
        appearance.theme !== "system" && nativeOsTheme
          ? nativeOsTheme
          : currentSystem;
      const resolvedTheme = resolveEffectiveTheme(
        appearance.theme,
        effectiveSystemTheme,
      );
      applyAppearanceToDocument(appearance, resolvedTheme);
      setLocalePreference(language.locale);
      set({
        persisted: appearance,
        appearance,
        persistedShortcuts: shortcuts,
        shortcuts,
        effectiveShortcuts,
        persistedLanguage: language,
        language,
        persistedGeneral: general,
        general,
        persistedGit: git,
        git,
        persistedDiff: diff,
        diff,
        persistedUpdates: updates,
        updates,
        systemTheme: effectiveSystemTheme,
        resolvedTheme,
        loaded: true,
        loading: false,
        revision: state.revision,
        canSave: state.canSave,
        saveDisabledReason: state.saveDisabledReason,
        loadNotice: ignored.length
          ? [
              state.notice,
              `Unsupported shortcuts reverted to defaults: ${ignored.join(", ")}.`,
            ]
              .filter(Boolean)
              .join(" ")
          : state.notice,
        ...idleAllPartitionStatuses(),
        saveStatus: "idle",
        saveError: null,
      });
      if (appearance.theme !== "system") {
        void syncNativeWindowTheme(appearance.theme, null);
      }
    } catch (err) {
      const appErr = normalizeAppError(err);
      const fallback = defaultAppearanceSettings();
      const fallbackShortcuts = defaultShortcutSettings();
      const fallbackLanguage = defaultLanguageSettings();
      const fallbackGeneral = defaultGeneralSettings();
      const fallbackGit = defaultGitSettings();
      const fallbackDiff = defaultDiffSettings();
      const fallbackUpdates = defaultUpdateSettings();
      const resolvedTheme = resolveEffectiveTheme(
        fallback.theme,
        currentSystem,
      );
      applyAppearanceToDocument(fallback, resolvedTheme);
      setLocalePreference(fallbackLanguage.locale);
      set({
        persisted: fallback,
        appearance: fallback,
        persistedShortcuts: fallbackShortcuts,
        shortcuts: fallbackShortcuts,
        effectiveShortcuts: computeEffectiveShortcuts(fallbackShortcuts),
        persistedLanguage: fallbackLanguage,
        language: fallbackLanguage,
        persistedGeneral: fallbackGeneral,
        general: fallbackGeneral,
        persistedGit: fallbackGit,
        git: fallbackGit,
        persistedDiff: fallbackDiff,
        diff: fallbackDiff,
        persistedUpdates: fallbackUpdates,
        updates: fallbackUpdates,
        systemTheme: currentSystem,
        resolvedTheme,
        loaded: true,
        loading: false,
        canSave: false,
        saveDisabledReason: appErr.message,
        loadNotice: `Failed to load application settings: ${appErr.message}. Using defaults.`,
        ...idleAllPartitionStatuses(),
        saveStatus: "idle",
        saveError: null,
      });
    }
  },

  updateAppearance: (patch, options) => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("appearance", "error", readOnlyErrorReason(state));
      return;
    }
    const previousMode = state.appearance.theme;
    const next: AppearanceSettings = {
      ...state.appearance,
      ...patch,
    };
    const validationError = validateAppearanceSettings(next);
    if (validationError) {
      setPartitionSaveState("appearance", "error", validationError);
      return;
    }
    if (
      appearanceEqual(state.appearance, next) &&
      state.appearanceSaveStatus !== "error"
    ) {
      return;
    }

    trackers.appearance.editSeq += 1;
    const resolvedTheme = resolveEffectiveTheme(next.theme, state.systemTheme);
    applyAppearanceToDocument(next, resolvedTheme);
    set((current) =>
      applyPartitionSuccessState(
        current,
        "appearance",
        current.appearanceSaveStatus === "error"
          ? "idle"
          : current.appearanceSaveStatus,
        {
          appearance: next,
          resolvedTheme,
        },
      ),
    );
    if (next.theme !== previousMode) {
      void syncNativeWindowTheme(next.theme, previousMode);
    }
    enqueuePartitionSave("appearance", "update", options?.debounceMs ?? 0);
  },

  setTheme: (theme) => {
    get().updateAppearance({ theme }, { debounceMs: 0 });
  },

  resetAppearance: async () => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("appearance", "error", readOnlyErrorReason(state));
      return;
    }
    const previousMode = state.appearance.theme;
    const defaults = defaultAppearanceSettings();
    trackers.appearance.editSeq += 1;
    const resolvedTheme = resolveEffectiveTheme(
      defaults.theme,
      state.systemTheme,
    );
    applyAppearanceToDocument(defaults, resolvedTheme);
    set({
      appearance: defaults,
      resolvedTheme,
    });
    if (defaults.theme !== previousMode) {
      void syncNativeWindowTheme(defaults.theme, previousMode);
    }
    enqueuePartitionSave("appearance", "reset", 0);
    await drainSaveQueue();
  },

  setCommandShortcut: (commandId, shortcut, options) => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("shortcuts", "error", readOnlyErrorReason(state));
      return;
    }
    const def = COMMAND_DEFINITION_MAP.get(commandId);
    if (!def || !def.allowCustomShortcut) return;
    const canonical = normalizeShortcutString(shortcut);
    if (
      !canonical ||
      validateShortcutForCommand(canonical, def).status === "error"
    ) {
      setPartitionSaveState(
        "shortcuts",
        "error",
        `Invalid shortcut '${shortcut}'.`,
      );
      return;
    }

    const nextBindings = cloneBindings(state.shortcuts.bindings);
    if (canonical === def.defaultShortcut) {
      delete nextBindings[commandId];
    } else {
      nextBindings[commandId] = canonical;
    }

    // Atomically unbind conflicting commands in the same persistence update.
    for (const otherId of options?.unbindCommandIds ?? []) {
      if (otherId === commandId) continue;
      const otherDef = COMMAND_DEFINITION_MAP.get(otherId);
      if (!otherDef) continue;
      if (otherDef.defaultShortcut === null) {
        delete nextBindings[otherId];
      } else {
        nextBindings[otherId] = null;
      }
    }

    const nextShortcuts: ShortcutSettings = { bindings: nextBindings };
    if (
      shortcutsEqual(state.shortcuts, nextShortcuts) &&
      state.shortcutsSaveStatus !== "error"
    ) {
      return;
    }

    trackers.shortcuts.editSeq += 1;
    set({
      shortcuts: nextShortcuts,
      effectiveShortcuts: computeEffectiveShortcuts(nextShortcuts),
    });
    enqueuePartitionSave("shortcuts", "update", 0);
  },

  clearCommandShortcut: (commandId) => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("shortcuts", "error", readOnlyErrorReason(state));
      return;
    }
    const def = COMMAND_DEFINITION_MAP.get(commandId);
    if (!def || !def.allowCustomShortcut) return;

    const nextBindings = cloneBindings(state.shortcuts.bindings);
    if (def.defaultShortcut === null) {
      delete nextBindings[commandId];
    } else {
      nextBindings[commandId] = null;
    }

    const nextShortcuts: ShortcutSettings = { bindings: nextBindings };
    if (
      shortcutsEqual(state.shortcuts, nextShortcuts) &&
      state.shortcutsSaveStatus !== "error"
    ) {
      return;
    }

    trackers.shortcuts.editSeq += 1;
    set({
      shortcuts: nextShortcuts,
      effectiveShortcuts: computeEffectiveShortcuts(nextShortcuts),
    });
    enqueuePartitionSave("shortcuts", "update", 0);
  },

  resetCommandShortcut: (commandId, options) => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("shortcuts", "error", readOnlyErrorReason(state));
      return;
    }
    const def = COMMAND_DEFINITION_MAP.get(commandId);
    if (!def) return;

    const nextBindings = cloneBindings(state.shortcuts.bindings);
    delete nextBindings[commandId];

    for (const otherId of options?.unbindCommandIds ?? []) {
      if (otherId === commandId) continue;
      const otherDef = COMMAND_DEFINITION_MAP.get(otherId);
      if (!otherDef) continue;
      if (otherDef.defaultShortcut === null) {
        delete nextBindings[otherId];
      } else {
        nextBindings[otherId] = null;
      }
    }

    const nextShortcuts: ShortcutSettings = { bindings: nextBindings };
    if (
      shortcutsEqual(state.shortcuts, nextShortcuts) &&
      state.shortcutsSaveStatus !== "error"
    ) {
      return;
    }

    trackers.shortcuts.editSeq += 1;
    set({
      shortcuts: nextShortcuts,
      effectiveShortcuts: computeEffectiveShortcuts(nextShortcuts),
    });
    enqueuePartitionSave("shortcuts", "update", 0);
  },

  resetAllShortcuts: async () => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("shortcuts", "error", readOnlyErrorReason(state));
      return;
    }
    // Preserve unrecognized future command IDs while restoring all known commands to defaults.
    const nextBindings: Record<string, string | null> = {};
    for (const [id, value] of Object.entries(state.shortcuts.bindings)) {
      if (!isKnownCommandId(id)) {
        nextBindings[id] = value;
      }
    }
    const nextShortcuts: ShortcutSettings = { bindings: nextBindings };
    trackers.shortcuts.editSeq += 1;
    set({
      shortcuts: nextShortcuts,
      effectiveShortcuts: computeEffectiveShortcuts(nextShortcuts),
    });
    enqueuePartitionSave("shortcuts", "reset", 0);
    await drainSaveQueue();
  },

  updateLanguage: (patch) => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("language", "error", readOnlyErrorReason(state));
      return;
    }
    const next: LanguageSettings = {
      ...state.language,
      ...patch,
    };
    const validationError = validateLanguageSettings(next);
    if (validationError) {
      setPartitionSaveState("language", "error", validationError);
      return;
    }
    if (
      languageEqual(state.language, next) &&
      state.languageSaveStatus !== "error"
    ) {
      return;
    }

    trackers.language.editSeq += 1;
    setLocalePreference(next.locale);
    set((current) =>
      applyPartitionSuccessState(
        current,
        "language",
        current.languageSaveStatus === "error"
          ? "idle"
          : current.languageSaveStatus,
        { language: next },
      ),
    );
    enqueuePartitionSave("language", "update", 0);
  },

  setLocale: (locale) => {
    get().updateLanguage({ locale });
  },

  resetLanguage: async () => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("language", "error", readOnlyErrorReason(state));
      return;
    }
    const defaults = defaultLanguageSettings();
    trackers.language.editSeq += 1;
    setLocalePreference(defaults.locale);
    set({ language: defaults });
    enqueuePartitionSave("language", "reset", 0);
    await drainSaveQueue();
  },

  updateGeneral: (patch) => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("general", "error", readOnlyErrorReason(state));
      return;
    }
    const next: GeneralSettings = {
      ...state.general,
      ...patch,
    };
    const validationError = validateGeneralSettings(next);
    if (validationError) {
      setPartitionSaveState("general", "error", validationError);
      return;
    }
    if (
      generalEqual(state.general, next) &&
      state.generalSaveStatus !== "error"
    ) {
      return;
    }

    trackers.general.editSeq += 1;
    set((current) =>
      applyPartitionSuccessState(
        current,
        "general",
        current.generalSaveStatus === "error"
          ? "idle"
          : current.generalSaveStatus,
        { general: next },
      ),
    );
    enqueuePartitionSave("general", "update", 0);
  },

  resetGeneral: async () => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("general", "error", readOnlyErrorReason(state));
      return;
    }
    const defaults = defaultGeneralSettings();
    trackers.general.editSeq += 1;
    set({ general: defaults });
    enqueuePartitionSave("general", "reset", 0);
    await drainSaveQueue();
  },

  updateGit: (patch) => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("git", "error", readOnlyErrorReason(state));
      return;
    }
    const rawPath =
      patch.customGitPath !== undefined
        ? patch.customGitPath
        : state.git.customGitPath;
    const checked = validateCustomGitPath(rawPath);
    if (!checked.valid) {
      setPartitionSaveState(
        "git",
        "error",
        checked.error ?? "Invalid custom Git path.",
      );
      return;
    }
    const next: GitSettings = {
      customGitPath: checked.value,
    };
    if (gitEqual(state.git, next) && state.gitSaveStatus !== "error") {
      return;
    }

    trackers.git.editSeq += 1;
    set((current) =>
      applyPartitionSuccessState(
        current,
        "git",
        current.gitSaveStatus === "error" ? "idle" : current.gitSaveStatus,
        { git: next },
      ),
    );
    enqueuePartitionSave("git", "update", 0);
  },

  setCustomGitPath: async (customGitPath) => {
    get().updateGit({ customGitPath });
    await drainSaveQueue();
  },

  resetGit: async () => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("git", "error", readOnlyErrorReason(state));
      return;
    }
    const defaults = defaultGitSettings();
    trackers.git.editSeq += 1;
    set({ git: defaults });
    enqueuePartitionSave("git", "reset", 0);
    await drainSaveQueue();
  },

  updateDiff: (patch, options) => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("diff", "error", readOnlyErrorReason(state));
      return;
    }
    const next: DiffSettings = {
      ...state.diff,
      ...patch,
    };
    const validationError = validateDiffSettings(next);
    if (validationError) {
      setPartitionSaveState("diff", "error", validationError);
      return;
    }
    if (diffEqual(state.diff, next) && state.diffSaveStatus !== "error") {
      return;
    }

    trackers.diff.editSeq += 1;
    set((current) =>
      applyPartitionSuccessState(
        current,
        "diff",
        current.diffSaveStatus === "error" ? "idle" : current.diffSaveStatus,
        { diff: next },
      ),
    );
    enqueuePartitionSave("diff", "update", options?.debounceMs ?? 0);
  },

  resetDiff: async () => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("diff", "error", readOnlyErrorReason(state));
      return;
    }
    const defaults = defaultDiffSettings();
    trackers.diff.editSeq += 1;
    set({ diff: defaults });
    enqueuePartitionSave("diff", "reset", 0);
    await drainSaveQueue();
  },

  updateUpdates: (patch) => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("updates", "error", readOnlyErrorReason(state));
      return;
    }
    const rawSkipped =
      patch.skippedVersion !== undefined
        ? patch.skippedVersion
        : state.updates.skippedVersion;
    const skippedCheck = validateSkippedVersion(rawSkipped);
    if (!skippedCheck.valid) {
      setPartitionSaveState(
        "updates",
        "error",
        skippedCheck.error ?? "Invalid skipped version.",
      );
      return;
    }
    const next: UpdateSettings = {
      autoCheck: patch.autoCheck ?? state.updates.autoCheck,
      channel: patch.channel ?? state.updates.channel,
      skippedVersion: skippedCheck.value,
    };
    const validationError = validateUpdateSettings(next);
    if (validationError) {
      setPartitionSaveState("updates", "error", validationError);
      return;
    }
    if (
      updatesEqual(state.updates, next) &&
      state.updatesSaveStatus !== "error"
    ) {
      return;
    }

    trackers.updates.editSeq += 1;
    set((current) =>
      applyPartitionSuccessState(
        current,
        "updates",
        current.updatesSaveStatus === "error"
          ? "idle"
          : current.updatesSaveStatus,
        { updates: next },
      ),
    );
    enqueuePartitionSave("updates", "update", 0);
  },

  resetUpdates: async () => {
    const state = get();
    if (!state.canSave) {
      setPartitionSaveState("updates", "error", readOnlyErrorReason(state));
      return;
    }
    const defaults = defaultUpdateSettings();
    trackers.updates.editSeq += 1;
    set({ updates: defaults });
    enqueuePartitionSave("updates", "reset", 0);
    await drainSaveQueue();
  },

  retrySave: async () => {
    clearAllTimers();
    const state = get();
    const dirtyChecks: Record<SettingsPartition, boolean> = {
      appearance:
        state.appearanceSaveStatus === "error" ||
        !appearanceEqual(state.appearance, state.persisted),
      shortcuts:
        state.shortcutsSaveStatus === "error" ||
        !shortcutsEqual(state.shortcuts, state.persistedShortcuts),
      language:
        state.languageSaveStatus === "error" ||
        !languageEqual(state.language, state.persistedLanguage),
      general:
        state.generalSaveStatus === "error" ||
        !generalEqual(state.general, state.persistedGeneral),
      git:
        state.gitSaveStatus === "error" ||
        !gitEqual(state.git, state.persistedGit),
      diff:
        state.diffSaveStatus === "error" ||
        !diffEqual(state.diff, state.persistedDiff),
      updates:
        state.updatesSaveStatus === "error" ||
        !updatesEqual(state.updates, state.persistedUpdates),
    };

    let anyQueued = false;
    for (const partition of ALL_PARTITIONS) {
      if (dirtyChecks[partition]) {
        trackers[partition].editSeq += 1;
        trackers[partition].pending = "update";
        anyQueued = true;
      }
    }
    if (!anyQueued) {
      trackers.appearance.editSeq += 1;
      trackers.appearance.pending = "update";
    }
    await drainSaveQueue();
  },

  revertAppearanceToPersisted: () => {
    clearPartitionTimer("appearance");
    trackers.appearance.pending = null;
    const state = get();
    const previousMode = state.appearance.theme;
    const restored = { ...state.persisted };
    trackers.appearance.editSeq += 1;
    trackers.appearance.persistedSeq = trackers.appearance.editSeq;
    const resolvedTheme = resolveEffectiveTheme(
      restored.theme,
      state.systemTheme,
    );
    applyAppearanceToDocument(restored, resolvedTheme);
    set((current) =>
      applyPartitionSuccessState(current, "appearance", "idle", {
        appearance: restored,
        resolvedTheme,
      }),
    );
    if (restored.theme !== previousMode) {
      void syncNativeWindowTheme(restored.theme, previousMode);
    }
  },

  revertShortcutsToPersisted: () => {
    clearPartitionTimer("shortcuts");
    trackers.shortcuts.pending = null;
    const state = get();
    const restored: ShortcutSettings = {
      bindings: cloneBindings(state.persistedShortcuts.bindings),
    };
    trackers.shortcuts.editSeq += 1;
    trackers.shortcuts.persistedSeq = trackers.shortcuts.editSeq;
    set((current) =>
      applyPartitionSuccessState(current, "shortcuts", "idle", {
        shortcuts: restored,
        effectiveShortcuts: computeEffectiveShortcuts(restored),
      }),
    );
  },

  revertLanguageToPersisted: () => {
    clearPartitionTimer("language");
    trackers.language.pending = null;
    const state = get();
    const restored: LanguageSettings = { ...state.persistedLanguage };
    trackers.language.editSeq += 1;
    trackers.language.persistedSeq = trackers.language.editSeq;
    setLocalePreference(restored.locale);
    set((current) =>
      applyPartitionSuccessState(current, "language", "idle", {
        language: restored,
      }),
    );
  },

  revertGeneralToPersisted: () => {
    clearPartitionTimer("general");
    trackers.general.pending = null;
    const state = get();
    const restored: GeneralSettings = { ...state.persistedGeneral };
    trackers.general.editSeq += 1;
    trackers.general.persistedSeq = trackers.general.editSeq;
    set((current) =>
      applyPartitionSuccessState(current, "general", "idle", {
        general: restored,
      }),
    );
  },

  revertGitToPersisted: () => {
    clearPartitionTimer("git");
    trackers.git.pending = null;
    const state = get();
    const restored: GitSettings = { ...state.persistedGit };
    trackers.git.editSeq += 1;
    trackers.git.persistedSeq = trackers.git.editSeq;
    set((current) =>
      applyPartitionSuccessState(current, "git", "idle", {
        git: restored,
      }),
    );
  },

  revertDiffToPersisted: () => {
    clearPartitionTimer("diff");
    trackers.diff.pending = null;
    const state = get();
    const restored: DiffSettings = { ...state.persistedDiff };
    trackers.diff.editSeq += 1;
    trackers.diff.persistedSeq = trackers.diff.editSeq;
    set((current) =>
      applyPartitionSuccessState(current, "diff", "idle", {
        diff: restored,
      }),
    );
  },

  revertUpdatesToPersisted: () => {
    clearPartitionTimer("updates");
    trackers.updates.pending = null;
    const state = get();
    const restored: UpdateSettings = { ...state.persistedUpdates };
    trackers.updates.editSeq += 1;
    trackers.updates.persistedSeq = trackers.updates.editSeq;
    set((current) =>
      applyPartitionSuccessState(current, "updates", "idle", {
        updates: restored,
      }),
    );
  },

  revertToPersisted: () => {
    get().revertAppearanceToPersisted();
    get().revertShortcutsToPersisted();
    get().revertLanguageToPersisted();
    get().revertGeneralToPersisted();
    get().revertGitToPersisted();
    get().revertDiffToPersisted();
    get().revertUpdatesToPersisted();
  },

  setSystemTheme: (next) => {
    const state = get();
    const nextResolved = resolveEffectiveTheme(state.appearance.theme, next);
    if (state.systemTheme === next && state.resolvedTheme === nextResolved) {
      return;
    }
    if (state.appearance.theme === "system") {
      applyAppearanceToDocument(state.appearance, nextResolved);
    }
    set({
      systemTheme: next,
      resolvedTheme: nextResolved,
    });
  },

  openSettings: (category) =>
    set((state) => ({
      settingsOpen: true,
      activeCategory: category ?? state.activeCategory,
    })),

  openUpdatesAndCheck: () =>
    set({
      settingsOpen: true,
      activeCategory: "updates",
      autoCheckUpdatesOnOpen: true,
    }),

  consumeAutoCheckUpdatesOnOpen: () => {
    const pending = get().autoCheckUpdatesOnOpen;
    if (pending) {
      set({ autoCheckUpdatesOnOpen: false });
    }
    return pending;
  },

  closeSettings: () =>
    set({ settingsOpen: false, autoCheckUpdatesOnOpen: false }),

  setActiveCategory: (category) => set({ activeCategory: category }),

  clearLoadNotice: () => set({ loadNotice: null }),

  flushPendingSave: async () => {
    const hadTimers = ALL_PARTITIONS.some((p) => trackers[p].timer !== null);
    clearAllTimers();
    if (hadTimers || hasReadyPendingWork()) {
      await drainSaveQueue();
    } else if (inFlightPromise) {
      await inFlightPromise;
      if (hasReadyPendingWork()) {
        await drainSaveQueue();
      }
    }
  },
}));

/**
 * Subscribe to the live formatted shortcut label for a command (e.g. `Ctrl+R` or `⌘R`).
 * Returns `null` when the command is unbound.
 */
export function useCommandShortcutLabel(
  commandId: CommandId,
  mac = isMacShortcutPlatform(),
): string | null {
  const canonical = useSettingsStore((s) => s.effectiveShortcuts[commandId]);
  return formatShortcut(canonical, mac);
}

/**
 * Imperatively read the current formatted shortcut label for a command
 * (used in non-React contexts such as watcher warnings).
 */
export function getFormattedCommandShortcut(
  commandId: CommandId,
  mac = isMacShortcutPlatform(),
): string | null {
  const canonical = useSettingsStore.getState().effectiveShortcuts[commandId];
  return formatShortcut(canonical, mac);
}

/**
 * Format a tooltip combining a base label with the live shortcut when bound.
 * Example: `formatWithShortcut("Refresh", "Ctrl+R")` -> `"Refresh (Ctrl+R)"` or `"Refresh"`.
 */
export function formatWithShortcut(
  label: string,
  shortcutLabel: string | null,
): string {
  return shortcutLabel ? `${label} (${shortcutLabel})` : label;
}

/**
 * Ref-counted OS theme subscription safe for React StrictMode double mounts.
 */
export function attachSystemThemeListener(): () => void {
  systemThemeSubscriberCount += 1;
  if (systemThemeSubscriberCount === 1 && !systemThemeUnsubscribe) {
    const subscribeDesktopTheme = adapter.isDesktop()
      ? async (callback: (theme: ResolvedTheme) => void) => {
          const appWindow = getCurrentWindow();
          return appWindow.onThemeChanged(({ payload }) => {
            callback(payload === "dark" ? "dark" : "light");
          });
        }
      : undefined;

    systemThemeUnsubscribe = subscribeSystemTheme({
      getMode: () => useSettingsStore.getState().appearance.theme,
      isSyncingOverride: () => syncingWindowOverride,
      onSystemThemeChange: (next) => {
        useSettingsStore.getState().setSystemTheme(next);
      },
      subscribeDesktopTheme,
    });
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    systemThemeSubscriberCount = Math.max(0, systemThemeSubscriberCount - 1);
    if (systemThemeSubscriberCount === 0 && systemThemeUnsubscribe) {
      systemThemeUnsubscribe();
      systemThemeUnsubscribe = null;
    }
  };
}

/** Test-only helpers to inject deterministic IPC adapters and reset internal queues. */
export function __setSettingsAdapterForTests(
  next: SettingsPersistenceAdapter | null,
): void {
  adapter = next ?? defaultAdapter;
}

export function __resetSettingsStoreForTests(
  systemTheme: ResolvedTheme = "dark",
): void {
  clearAllTimers();
  for (const partition of ALL_PARTITIONS) {
    trackers[partition] = createTracker();
  }
  inFlightPromise = null;
  dispatchSeq = 0;
  windowSyncSeq = 0;
  syncingWindowOverride = false;
  if (systemThemeUnsubscribe) {
    systemThemeUnsubscribe();
    systemThemeUnsubscribe = null;
  }
  systemThemeSubscriberCount = 0;
  const defaults = defaultAppearanceSettings();
  const defaultShortcuts = defaultShortcutSettings();
  const defaultLanguage = defaultLanguageSettings();
  const defaultGeneral = defaultGeneralSettings();
  const defaultGit = defaultGitSettings();
  const defaultDiff = defaultDiffSettings();
  const defaultUpdates = defaultUpdateSettings();
  setLocalePreference(defaultLanguage.locale);
  useSettingsStore.setState({
    persisted: defaults,
    appearance: defaults,
    persistedShortcuts: defaultShortcuts,
    shortcuts: defaultShortcuts,
    effectiveShortcuts: computeEffectiveShortcuts(defaultShortcuts),
    persistedLanguage: defaultLanguage,
    language: defaultLanguage,
    persistedGeneral: defaultGeneral,
    general: defaultGeneral,
    persistedGit: defaultGit,
    git: defaultGit,
    persistedDiff: defaultDiff,
    diff: defaultDiff,
    persistedUpdates: defaultUpdates,
    updates: defaultUpdates,
    systemTheme,
    resolvedTheme: resolveEffectiveTheme(defaults.theme, systemTheme),
    loaded: false,
    loading: false,
    revision: 0,
    canSave: true,
    saveDisabledReason: null,
    loadNotice: null,
    ...idleAllPartitionStatuses(),
    saveStatus: "idle",
    saveError: null,
    settingsOpen: false,
    activeCategory: "appearance",
    autoCheckUpdatesOnOpen: false,
  });
}
