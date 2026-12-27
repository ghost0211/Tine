import type { MainViewMode } from "@/stores/uiStore";
import type { ChangesSelection } from "@/lib/workspaceModel";

export type CommandCategoryId =
  | "application"
  | "repository"
  | "graph"
  | "changes"
  | "diff"
  | "conflict"
  | "repoManagement";

export type CommandContextId =
  | "global"
  | "welcome"
  | "repository"
  | "repoTabs"
  | "commitGraph"
  | "graphSearch"
  | "localChanges"
  | "changesFileList"
  | "stagedList"
  | "unstagedList"
  | "commitMessage"
  | "diff"
  | "diffLineSelection"
  | "fileHistory"
  | "blame"
  | "conflictEditor";

export type EditableAllowance =
  | "none"
  | "commitMessage"
  | "graphSearch"
  | "conflictEditor";

export type CommandIconId =
  | "command"
  | "settings"
  | "keyboard"
  | "folderOpen"
  | "folderKanban"
  | "search"
  | "terminal"
  | "sun"
  | "moon"
  | "monitor"
  | "languages"
  | "globe"
  | "activity"
  | "download"
  | "refresh"
  | "close"
  | "tabNext"
  | "tabPrev"
  | "tab"
  | "changes"
  | "history"
  | "network"
  | "clear"
  | "copy"
  | "details"
  | "cherryPick"
  | "revert"
  | "rebase"
  | "commit"
  | "stage"
  | "unstage"
  | "blame"
  | "diffUnified"
  | "diffSplit"
  | "diffToggle"
  | "conflictNext"
  | "conflictPrev"
  | "save"
  | "resolve"
  | "worktree"
  | "submodule"
  | "lfs"
  | "branch"
  | "stash"
  | "fetch"
  | "pull"
  | "push";

export type CommandId =
  // Application
  | "app.openCommandPalette"
  | "app.openSettings"
  | "app.openKeyboardShortcuts"
  | "repository.open"
  | "app.manageRepositories"
  | "repository.quickSwitch"
  | "view.commandLog"
  | "app.themeLight"
  | "app.themeDark"
  | "app.themeSystem"
  | "app.openLanguageSettings"
  | "app.languageSystem"
  | "app.languageEnglish"
  | "app.languageZhCn"
  | "app.openGitSettings"
  | "app.openDiagnostics"
  | "app.checkForUpdates"
  // Repository
  | "repository.refresh"
  | "repository.close"
  | "repository.nextTab"
  | "repository.previousTab"
  | "repository.activateTab1"
  | "repository.activateTab2"
  | "repository.activateTab3"
  | "repository.activateTab4"
  | "repository.activateTab5"
  | "repository.activateTab6"
  | "repository.activateTab7"
  | "repository.activateTab8"
  | "repository.activateTab9"
  | "view.localChanges"
  | "view.commitHistory"
  | "repository.openNetworkSettings"
  // Commit Graph
  | "graph.focusSearch"
  | "graph.clearSearch"
  | "graph.copyCommitOid"
  | "graph.openCommitDetails"
  | "graph.cherryPickSelected"
  | "graph.revertSelected"
  | "graph.startInteractiveRebase"
  // Local Changes
  | "changes.focusCommitMessage"
  | "changes.stageSelected"
  | "changes.unstageSelected"
  | "changes.stageAll"
  | "changes.unstageAll"
  | "changes.commit"
  | "history.openFileHistory"
  | "history.openBlame"
  // Diff
  | "diff.viewUnified"
  | "diff.viewSplit"
  | "diff.toggleViewMode"
  | "diff.stageSelectedLines"
  | "diff.unstageSelectedLines"
  // Conflict
  | "conflict.next"
  | "conflict.previous"
  | "conflict.find"
  | "conflict.save"
  | "conflict.saveAndResolve"
  // Repository Management
  | "repo.openWorktrees"
  | "repo.openSubmodules"
  | "repo.openLfsManagement"
  | "repo.createBranch"
  | "repo.saveStash"
  | "repo.openFetchDialog"
  | "repo.openPullDialog"
  | "repo.openPushDialog";

/**
 * Static, language-independent command definition.
 * i18n keys (`titleKey`, `descriptionKey`) are reserved for M3 Part 8 localization
 * so configuration keys and command IDs never depend on English display strings.
 */
export interface CommandDefinition {
  readonly id: CommandId;
  readonly category: CommandCategoryId;
  readonly title: string;
  readonly description: string;
  readonly keywords: readonly string[];
  readonly icon: CommandIconId;
  /** Canonical portable default shortcut (e.g. `Mod+Shift+P`), or `null` when unbound by default. */
  readonly defaultShortcut: string | null;
  readonly contexts: readonly CommandContextId[];
  readonly allowCustomShortcut: boolean;
  readonly showInPalette: boolean;
  readonly affectsRepoState: boolean;
  /** Where this command is permitted to fire even while focus is inside an editable element. */
  readonly allowInEditable?: EditableAllowance;
  /** Whether executing this command intentionally moves focus (e.g. opens a dialog or focuses an input). */
  readonly managesFocus?: boolean;
  /** Fallback reason displayed when no runtime handler is mounted in the current view/state. */
  readonly unavailableReason?: string;
}

export interface CommandAvailability {
  enabled: boolean;
  reason: string | null;
}

export type FocusedSurface =
  | "none"
  | "commitMessage"
  | "graphSearch"
  | "changesFileList"
  | "commitGraphList"
  | "diffViewer"
  | "conflictEditor"
  | "editable"
  | "nativeControl";

export interface CommandExecutionSnapshot {
  readonly capturedAt: number;
  readonly repoId: string | null;
  readonly repoRootPath: string | null;
  readonly activeView: MainViewMode | null;
  readonly hasConflictEditor: boolean;
  readonly conflictPath: string | null;
  readonly hasFileHistory: boolean;
  readonly fileHistoryTab: string | null;
  readonly selectedCommitOid: string | null;
  readonly changesSelection: ChangesSelection | null;
  readonly diffTargetKey: string | null;
  readonly diffPatchId: string | null;
  readonly diffSelectedLineCount: number;
  readonly diffSelection: object | null;
  readonly statusStillCurrent?: () => boolean;
  readonly diffIsStaged: boolean;
  readonly focusedSurface: FocusedSurface;
  readonly previousActiveElement: HTMLElement | null;
}

export interface CommandRuntimeHandler {
  /** Repository ID if scoped to an open repo, or `null` for application-wide handlers. */
  readonly repoId: string | null;
  /** Inspect availability for live state (or for a captured palette snapshot). */
  getAvailability: (snapshot?: CommandExecutionSnapshot) => CommandAvailability;
  /** Validate that a captured Command Palette snapshot is still fresh before executing. */
  validateSnapshot?: (snapshot: CommandExecutionSnapshot) => string | null;
  /** Execute the command using real existing component/application logic. */
  execute: (snapshot?: CommandExecutionSnapshot) => void | Promise<void>;
}

export interface CommandExecutionResult {
  ok: boolean;
  commandId: CommandId;
  reason?: string;
}
