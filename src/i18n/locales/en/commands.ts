export const enCommands = {
  // Command Palette UI
  "palette.ariaLabel": "Command Palette",
  "palette.placeholder": "Type a command, category, or shortcut…",
  "palette.searchAria": "Search commands",
  "palette.clear": "Clear",
  "palette.clearAria": "Clear search",
  "palette.closeAria": "Close command palette",
  "palette.listAria": "Commands",
  "palette.unavailablePrefix": "Unavailable: {reason}",
  "palette.defaultUnavailable": "This command is currently unavailable.",
  "palette.emptyTitle": "No matching commands",
  "palette.emptyHint": "Try searching by action name, category, or key binding.",
  "palette.recentBadge": "Recent",
  "palette.footerHint": "↑↓ Navigate · Enter Run · Esc Close",
  "palette.commandCount": "{count} command(s)",

  // Command Categories (7)
  "command.category.application": "Application",
  "command.category.repository": "Repository",
  "command.category.graph": "Commit Graph",
  "command.category.changes": "Local Changes",
  "command.category.diff": "Diff",
  "command.category.conflict": "Conflict",
  "command.category.repoManagement": "Repository Management",

  // Command Contexts (16)
  "command.context.global": "Global",
  "command.context.welcome": "Welcome",
  "command.context.repository": "Repository",
  "command.context.repoTabs": "Repository Tabs",
  "command.context.commitGraph": "Commit History",
  "command.context.graphSearch": "Commit Search",
  "command.context.localChanges": "Local Changes",
  "command.context.changesFileList": "Changes File List",
  "command.context.stagedList": "Staged Files",
  "command.context.unstagedList": "Unstaged Files",
  "command.context.commitMessage": "Commit Message",
  "command.context.diff": "Diff Viewer",
  "command.context.diffLineSelection": "Diff Line Selection",
  "command.context.fileHistory": "File History",
  "command.context.blame": "Blame",
  "command.context.conflictEditor": "Conflict Editor",

  // Common availability & shortcut validation messages
  "command.reason.unavailableInContext": "Unavailable in the current context.",
  "command.reason.desktopOnly": "Available in the Tauri desktop app.",
  "command.reason.settingsReadOnly": "Settings are read-only.",
  "command.reason.openRepoFirst": "Open a repository first.",
  "command.reason.noRepoToClose": "No open repository tab to close.",
  "command.reason.needTwoRepos": "Open at least two repositories to switch tabs.",
  "command.reason.tabNotOpen": "Repository tab #{num} is not open.",
  "command.reason.snapshotStale":
    "Repository state changed since the Command Palette opened. Please reopen and try again.",
  "command.reason.unknownCommand": "Unknown command.",
  "command.reason.unknownCommandWithId": "Unknown command: {id}",
  "command.reason.closeActiveDialog":
    "Close the active dialog before running this command.",
  "command.reason.activeRepoChanged":
    "The active repository changed before this command could run.",
  "command.reason.targetRepoClosed": "The target repository is no longer open.",
  "command.reason.conflictFileChanged":
    "The active conflict file changed before this command could run.",
  "command.reason.repoStatusChanged":
    "Repository status changed. Review the changes and reopen the command palette.",
  "command.reason.diffChanged":
    "The diff changed since the command was opened. Re-select lines and try again.",
  "command.reason.notAvailableRightNow":
    "This command is not available right now.",
  "command.validation.unsupported": "Unsupported or incomplete key combination.",
  "command.validation.escapeReserved":
    "Escape alone is reserved for closing dialogs and cancelling input.",
  "command.validation.tabReserved":
    "Tab and Shift+Tab are reserved for keyboard focus navigation.",
  "command.validation.altF4Reserved":
    "Alt+F4 is reserved by the operating system to close windows.",
  "command.validation.macReserved":
    "⌘{key} is reserved by macOS for system window management.",
  "command.validation.printableNeedsMod":
    "Single printable characters cannot be used without Ctrl, Alt, or Cmd modifiers.",
  "command.validation.editableNeedsMod":
    "Commands active inside text or conflict editors require a modifier key (Ctrl/Alt/Cmd) or a Function key (F1–F12).",
  "command.validation.standardEditingError":
    "Standard editing shortcut ({shortcut}) cannot be overridden inside editors.",
  "command.validation.standardEditingWarning":
    "{shortcut} is a standard text editing shortcut; it will remain disabled while typing in inputs or editors.",
  "command.validation.broadScopeWarning":
    "Binding {key} at a broad scope will not override focused inputs, buttons, or checkboxes.",
  "command.validation.unmodifiedNavWarning":
    "Unmodified {key} may overlap with list navigation in some views.",

  // ── All 59 Commands ─────────────────────────────────────────────────────
  // Application (10)
  "command.item.app.openCommandPalette.title": "Command Palette",
  "command.item.app.openCommandPalette.description":
    "Search and run any available Tine command",
  "command.item.app.openCommandPalette.keywords":
    "palette, commands, actions, search, run",

  "command.item.app.openSettings.title": "Open Settings",
  "command.item.app.openSettings.description": "Open global application preferences",
  "command.item.app.openSettings.keywords":
    "preferences, config, options, appearance, theme, language, settings",

  "command.item.app.openKeyboardShortcuts.title": "Open Keyboard Shortcuts",
  "command.item.app.openKeyboardShortcuts.description":
    "View, search, and customize keyboard shortcuts",
  "command.item.app.openKeyboardShortcuts.keywords":
    "keybindings, hotkeys, keys, bindings, shortcuts, settings",

  "command.item.repository.open.title": "Open Repository…",
  "command.item.repository.open.description":
    "Browse and open a local Git repository in a new tab",
  "command.item.repository.open.keywords":
    "browse, folder, add repo, open local",

  "command.item.app.manageRepositories.title": "Manage Repositories…",
  "command.item.app.manageRepositories.description":
    "Manage recent repositories, favorites, and groups",
  "command.item.app.manageRepositories.keywords":
    "repos, favorites, groups, recent, manager",

  "command.item.repository.quickSwitch.title": "Quick Switch Repository",
  "command.item.repository.quickSwitch.description":
    "Jump between open, favorite, and recent repositories",
  "command.item.repository.quickSwitch.keywords":
    "switcher, jump, repo, tab, recent",

  "command.item.view.commandLog.title": "Toggle Command Log",
  "command.item.view.commandLog.description":
    "Show or hide the Git Command Log drawer",
  "command.item.view.commandLog.keywords":
    "console, output, git log, diagnostics, drawer, show command log",

  "command.item.app.themeLight.title": "Switch to Light Theme",
  "command.item.app.themeLight.description": "Use the light color palette immediately",
  "command.item.app.themeLight.keywords":
    "appearance, color, bright, day, light mode",

  "command.item.app.themeDark.title": "Switch to Dark Theme",
  "command.item.app.themeDark.description":
    "Use the dark slate-blue color palette immediately",
  "command.item.app.themeDark.keywords": "appearance, color, night, dark mode",

  "command.item.app.themeSystem.title": "Follow System Theme",
  "command.item.app.themeSystem.description":
    "Match the operating system light or dark preference automatically",
  "command.item.app.themeSystem.keywords": "appearance, auto, os, system theme",

  "command.item.app.openLanguageSettings.title": "Open Language Settings",
  "command.item.app.openLanguageSettings.description":
    "Choose display language and regional formatting preferences",
  "command.item.app.openLanguageSettings.keywords":
    "language, locale, i18n, chinese, english, settings",

  "command.item.app.languageSystem.title": "Follow System Language",
  "command.item.app.languageSystem.description":
    "Match the operating system display language automatically",
  "command.item.app.languageSystem.keywords":
    "language, locale, auto, os, system language",

  "command.item.app.languageEnglish.title": "Switch Language to English",
  "command.item.app.languageEnglish.description":
    "Display Tine's interface in English immediately",
  "command.item.app.languageEnglish.keywords": "language, locale, en, english",

  "command.item.app.languageZhCn.title": "Switch Language to 简体中文",
  "command.item.app.languageZhCn.description":
    "Display Tine's interface in Simplified Chinese immediately",
  "command.item.app.languageZhCn.keywords":
    "language, locale, zh, zh-cn, chinese, simplified chinese",

  "command.item.app.openGitSettings.title": "Open Git Settings",
  "command.item.app.openGitSettings.description":
    "Configure custom Git executable path and global Git identity",
  "command.item.app.openGitSettings.keywords":
    "git, executable, path, identity, user.name, user.email, settings",

  "command.item.app.openDiagnostics.title": "Open Diagnostics & Logs",
  "command.item.app.openDiagnostics.description":
    "Inspect runtime environment, local logs, and export diagnostic bundle",
  "command.item.app.openDiagnostics.keywords":
    "diagnostics, logs, export, bundle, support, debug, settings",

  "command.item.app.checkForUpdates.title": "Check for Updates…",
  "command.item.app.checkForUpdates.description":
    "Open Updates settings to check release channel and new versions",
  "command.item.app.checkForUpdates.keywords":
    "update, upgrade, version, release, channel, check",

  // Repository (16)
  "command.item.repository.refresh.title": "Refresh Repository",
  "command.item.repository.refresh.description":
    "Reload repository status, branches, commits, and diffs",
  "command.item.repository.refresh.keywords": "reload, sync status, update, f5",
  "command.item.repository.refresh.unavailable": "Open a repository first.",

  "command.item.repository.close.title": "Close Current Repository",
  "command.item.repository.close.description": "Close the active repository tab",
  "command.item.repository.close.keywords": "close tab, exit repo",
  "command.item.repository.close.unavailable": "No open repository tab to close.",

  "command.item.repository.nextTab.title": "Next Repository Tab",
  "command.item.repository.nextTab.description":
    "Activate the next open repository tab",
  "command.item.repository.nextTab.keywords": "tab, cycle, forward, switch",
  "command.item.repository.nextTab.unavailable":
    "Open at least two repositories to switch tabs.",

  "command.item.repository.previousTab.title": "Previous Repository Tab",
  "command.item.repository.previousTab.description":
    "Activate the previous open repository tab",
  "command.item.repository.previousTab.keywords": "tab, cycle, back, switch",
  "command.item.repository.previousTab.unavailable":
    "Open at least two repositories to switch tabs.",

  "command.item.repository.activateTab1.title": "Activate Repository Tab 1",
  "command.item.repository.activateTab1.description":
    "Switch directly to open repository tab #1",
  "command.item.repository.activateTab1.keywords": "tab, switch, repository, 1",
  "command.item.repository.activateTab1.unavailable":
    "Repository tab #1 is not open.",

  "command.item.repository.activateTab2.title": "Activate Repository Tab 2",
  "command.item.repository.activateTab2.description":
    "Switch directly to open repository tab #2",
  "command.item.repository.activateTab2.keywords": "tab, switch, repository, 2",
  "command.item.repository.activateTab2.unavailable":
    "Repository tab #2 is not open.",

  "command.item.repository.activateTab3.title": "Activate Repository Tab 3",
  "command.item.repository.activateTab3.description":
    "Switch directly to open repository tab #3",
  "command.item.repository.activateTab3.keywords": "tab, switch, repository, 3",
  "command.item.repository.activateTab3.unavailable":
    "Repository tab #3 is not open.",

  "command.item.repository.activateTab4.title": "Activate Repository Tab 4",
  "command.item.repository.activateTab4.description":
    "Switch directly to open repository tab #4",
  "command.item.repository.activateTab4.keywords": "tab, switch, repository, 4",
  "command.item.repository.activateTab4.unavailable":
    "Repository tab #4 is not open.",

  "command.item.repository.activateTab5.title": "Activate Repository Tab 5",
  "command.item.repository.activateTab5.description":
    "Switch directly to open repository tab #5",
  "command.item.repository.activateTab5.keywords": "tab, switch, repository, 5",
  "command.item.repository.activateTab5.unavailable":
    "Repository tab #5 is not open.",

  "command.item.repository.activateTab6.title": "Activate Repository Tab 6",
  "command.item.repository.activateTab6.description":
    "Switch directly to open repository tab #6",
  "command.item.repository.activateTab6.keywords": "tab, switch, repository, 6",
  "command.item.repository.activateTab6.unavailable":
    "Repository tab #6 is not open.",

  "command.item.repository.activateTab7.title": "Activate Repository Tab 7",
  "command.item.repository.activateTab7.description":
    "Switch directly to open repository tab #7",
  "command.item.repository.activateTab7.keywords": "tab, switch, repository, 7",
  "command.item.repository.activateTab7.unavailable":
    "Repository tab #7 is not open.",

  "command.item.repository.activateTab8.title": "Activate Repository Tab 8",
  "command.item.repository.activateTab8.description":
    "Switch directly to open repository tab #8",
  "command.item.repository.activateTab8.keywords": "tab, switch, repository, 8",
  "command.item.repository.activateTab8.unavailable":
    "Repository tab #8 is not open.",

  "command.item.repository.activateTab9.title": "Activate Repository Tab 9",
  "command.item.repository.activateTab9.description":
    "Switch directly to open repository tab #9",
  "command.item.repository.activateTab9.keywords": "tab, switch, repository, 9",
  "command.item.repository.activateTab9.unavailable":
    "Repository tab #9 is not open.",

  "command.item.view.localChanges.title": "Show Local Changes",
  "command.item.view.localChanges.description":
    "Switch to the working tree changes and commit view",
  "command.item.view.localChanges.keywords":
    "status, working tree, stage, unstaged, changes",
  "command.item.view.localChanges.unavailable": "Open a repository first.",

  "command.item.view.commitHistory.title": "Show Commit History",
  "command.item.view.commitHistory.description":
    "Switch to the commit graph and history view",
  "command.item.view.commitHistory.keywords": "graph, log, commits, history",
  "command.item.view.commitHistory.unavailable": "Open a repository first.",

  "command.item.repository.openNetworkSettings.title":
    "Open Repository Network Settings",
  "command.item.repository.openNetworkSettings.description":
    "Configure HTTP/HTTPS proxy rules for the active repository",
  "command.item.repository.openNetworkSettings.keywords":
    "proxy, network, http, https, remote",
  "command.item.repository.openNetworkSettings.unavailable":
    "Open a repository first.",

  // Commit Graph (7)
  "command.item.graph.focusSearch.title": "Focus Commit Search",
  "command.item.graph.focusSearch.description": "Focus the commit graph filter box",
  "command.item.graph.focusSearch.keywords":
    "find, filter, search commits, sha, author",
  "command.item.graph.focusSearch.unavailable":
    "Switch to Commit History to search commits.",

  "command.item.graph.clearSearch.title": "Clear Commit Search",
  "command.item.graph.clearSearch.description":
    "Clear the active commit graph search filter",
  "command.item.graph.clearSearch.keywords":
    "reset filter, clear filter, search",
  "command.item.graph.clearSearch.unavailable":
    "No active commit search filter to clear.",

  "command.item.graph.copyCommitOid.title": "Copy Selected Commit SHA",
  "command.item.graph.copyCommitOid.description":
    "Copy the full commit hash of the selected commit to the clipboard",
  "command.item.graph.copyCommitOid.keywords":
    "hash, oid, sha, clipboard, copy",
  "command.item.graph.copyCommitOid.unavailable":
    "Select a commit in Commit History first.",

  "command.item.graph.openCommitDetails.title": "Open Selected Commit Details",
  "command.item.graph.openCommitDetails.description":
    "Focus the commit details and changed files pane for the selected commit",
  "command.item.graph.openCommitDetails.keywords":
    "inspect, commit detail, files, diff",
  "command.item.graph.openCommitDetails.unavailable":
    "Select a commit in Commit History first.",

  "command.item.graph.cherryPickSelected.title": "Cherry-pick Selected Commit…",
  "command.item.graph.cherryPickSelected.description":
    "Preview and cherry-pick the selected commit onto the current branch",
  "command.item.graph.cherryPickSelected.keywords":
    "cherry pick, cherry-pick, apply commit",
  "command.item.graph.cherryPickSelected.unavailable":
    "Select a commit in Commit History first.",

  "command.item.graph.revertSelected.title": "Revert Selected Commit…",
  "command.item.graph.revertSelected.description":
    "Preview and create a revert commit for the selected commit",
  "command.item.graph.revertSelected.keywords":
    "revert, undo commit, reverse commit",
  "command.item.graph.revertSelected.unavailable":
    "Select a commit in Commit History first.",

  "command.item.graph.startInteractiveRebase.title": "Start Interactive Rebase…",
  "command.item.graph.startInteractiveRebase.description":
    "Rebase commits after the selected base commit interactively",
  "command.item.graph.startInteractiveRebase.keywords":
    "rebase, squash, reword, fixup, rewrite",
  "command.item.graph.startInteractiveRebase.unavailable":
    "Select a base commit in Commit History first.",

  // Local Changes (8)
  "command.item.changes.focusCommitMessage.title": "Focus Commit Message",
  "command.item.changes.focusCommitMessage.description":
    "Move keyboard focus to the commit message box",
  "command.item.changes.focusCommitMessage.keywords":
    "message, summary, write commit",
  "command.item.changes.focusCommitMessage.unavailable":
    "Switch to Local Changes first.",

  "command.item.changes.stageSelected.title": "Stage Selected File",
  "command.item.changes.stageSelected.description":
    "Stage the currently selected unstaged or untracked file",
  "command.item.changes.stageSelected.keywords":
    "add, index, stage file, git add",
  "command.item.changes.stageSelected.unavailable":
    "Select an unstaged or untracked file in Local Changes.",

  "command.item.changes.unstageSelected.title": "Unstage Selected File",
  "command.item.changes.unstageSelected.description":
    "Unstage the currently selected staged file",
  "command.item.changes.unstageSelected.keywords":
    "reset, unstage file, restore staged",
  "command.item.changes.unstageSelected.unavailable":
    "Select a staged file in Local Changes.",

  "command.item.changes.stageAll.title": "Stage All Changes",
  "command.item.changes.stageAll.description":
    "Stage all unstaged and untracked files (skips unresolved conflicts)",
  "command.item.changes.stageAll.keywords":
    "add all, git add -A, stage everything",
  "command.item.changes.stageAll.unavailable": "No unstaged changes to stage.",

  "command.item.changes.unstageAll.title": "Unstage All Changes",
  "command.item.changes.unstageAll.description":
    "Unstage all staged files (skips unresolved conflicts)",
  "command.item.changes.unstageAll.keywords": "reset all, unstage everything",
  "command.item.changes.unstageAll.unavailable": "No staged changes to unstage.",

  "command.item.changes.commit.title": "Commit Staged Changes",
  "command.item.changes.commit.description":
    "Create a commit (or amend) using the current commit message",
  "command.item.changes.commit.keywords": "git commit, amend, submit",
  "command.item.changes.commit.unavailable":
    "Switch to Local Changes with staged changes and a commit message.",

  "command.item.history.openFileHistory.title": "Open Selected File History",
  "command.item.history.openFileHistory.description":
    "Trace commit history and renames for the selected file",
  "command.item.history.openFileHistory.keywords":
    "file log, follow, history, renames",
  "command.item.history.openFileHistory.unavailable":
    "Select a tracked file in Local Changes or Commit Details first.",

  "command.item.history.openBlame.title": "Open Selected File Blame",
  "command.item.history.openBlame.description":
    "Inspect line-by-line commit attribution for the selected file",
  "command.item.history.openBlame.keywords": "annotate, blame, author, lines",
  "command.item.history.openBlame.unavailable":
    "Select a tracked text file in Local Changes or Commit Details first.",

  // Diff (5)
  "command.item.diff.viewUnified.title": "Switch to Unified Diff",
  "command.item.diff.viewUnified.description":
    "Display file diffs in single-column unified layout",
  "command.item.diff.viewUnified.keywords": "inline diff, unified, diff mode",
  "command.item.diff.viewUnified.unavailable":
    "Open a repository with a Diff view first.",

  "command.item.diff.viewSplit.title": "Switch to Side-by-Side Diff",
  "command.item.diff.viewSplit.description":
    "Display file diffs in two-column split layout",
  "command.item.diff.viewSplit.keywords":
    "split diff, side by side, two column, diff mode",
  "command.item.diff.viewSplit.unavailable":
    "Open a repository with a Diff view first.",

  "command.item.diff.toggleViewMode.title": "Toggle Diff Mode",
  "command.item.diff.toggleViewMode.description":
    "Toggle between Unified and Side-by-Side diff layouts",
  "command.item.diff.toggleViewMode.keywords":
    "unified, split, side by side, switch diff",
  "command.item.diff.toggleViewMode.unavailable":
    "Open a repository with a Diff view first.",

  "command.item.diff.stageSelectedLines.title": "Stage Selected Lines",
  "command.item.diff.stageSelectedLines.description":
    "Stage only the selected lines in the current working-tree diff",
  "command.item.diff.stageSelectedLines.keywords":
    "partial stage, hunk, line stage, patch",
  "command.item.diff.stageSelectedLines.unavailable":
    "Select one or more changed lines in an unstaged text diff first.",

  "command.item.diff.unstageSelectedLines.title": "Unstage Selected Lines",
  "command.item.diff.unstageSelectedLines.description":
    "Unstage only the selected lines in the current staged diff",
  "command.item.diff.unstageSelectedLines.keywords":
    "partial unstage, hunk, line unstage, patch",
  "command.item.diff.unstageSelectedLines.unavailable":
    "Select one or more changed lines in a staged text diff first.",

  // Conflict (5)
  "command.item.conflict.next.title": "Next Unresolved Conflict",
  "command.item.conflict.next.description":
    "Jump to the next unresolved conflict block in the merge editor",
  "command.item.conflict.next.keywords": "merge, conflict block, f7, navigate",
  "command.item.conflict.next.unavailable":
    "Open a text file in the three-way Conflict Editor first.",

  "command.item.conflict.previous.title": "Previous Unresolved Conflict",
  "command.item.conflict.previous.description":
    "Jump to the previous unresolved conflict block in the merge editor",
  "command.item.conflict.previous.keywords":
    "merge, conflict block, shift+f7, navigate",
  "command.item.conflict.previous.unavailable":
    "Open a text file in the three-way Conflict Editor first.",

  "command.item.conflict.find.title": "Find in Conflict Result",
  "command.item.conflict.find.description":
    "Open the search and replace panel inside the Conflict Result editor",
  "command.item.conflict.find.keywords":
    "search, replace, codemirror, conflict",
  "command.item.conflict.find.unavailable":
    "Open a text file in the three-way Conflict Editor first.",

  "command.item.conflict.save.title": "Save Conflict Result",
  "command.item.conflict.save.description":
    "Write the merge result to the working tree without marking resolved",
  "command.item.conflict.save.keywords":
    "save merge, write worktree, conflict",
  "command.item.conflict.save.unavailable":
    "Open a text file in the three-way Conflict Editor first.",

  "command.item.conflict.saveAndResolve.title": "Save and Mark Resolved",
  "command.item.conflict.saveAndResolve.description":
    "Write the merge result and stage the file to mark the conflict resolved",
  "command.item.conflict.saveAndResolve.keywords":
    "resolve conflict, stage resolved, save resolve",
  "command.item.conflict.saveAndResolve.unavailable":
    "Open a text file in the three-way Conflict Editor first.",

  // Repository Management (8)
  "command.item.repo.openWorktrees.title": "Open Worktree Management",
  "command.item.repo.openWorktrees.description":
    "Expand and focus the Worktrees section in the sidebar",
  "command.item.repo.openWorktrees.keywords":
    "worktree, linked worktree, sidebar",
  "command.item.repo.openWorktrees.unavailable": "Open a repository first.",

  "command.item.repo.openSubmodules.title": "Open Submodule Management",
  "command.item.repo.openSubmodules.description":
    "Expand and focus the Submodules section in the sidebar",
  "command.item.repo.openSubmodules.keywords": "submodule, gitlink, sidebar",
  "command.item.repo.openSubmodules.unavailable":
    "Open a non-bare repository first.",

  "command.item.repo.openLfsManagement.title": "Open Git LFS Management",
  "command.item.repo.openLfsManagement.description":
    "Open the Git LFS Manager dialog for the active repository",
  "command.item.repo.openLfsManagement.keywords":
    "lfs, large file, git-lfs, pointer",
  "command.item.repo.openLfsManagement.unavailable": "Open a repository first.",

  "command.item.repo.createBranch.title": "Create Branch…",
  "command.item.repo.createBranch.description":
    "Open the branch creation dialog from HEAD or the selected commit",
  "command.item.repo.createBranch.keywords":
    "new branch, checkout -b, branch dialog",
  "command.item.repo.createBranch.unavailable":
    "Open a repository with at least one commit first.",

  "command.item.repo.saveStash.title": "Save Stash…",
  "command.item.repo.saveStash.description":
    "Open the Save Stash dialog for the active working tree",
  "command.item.repo.saveStash.keywords": "stash, shelve, save changes",
  "command.item.repo.saveStash.unavailable":
    "Open a non-bare repository with at least one commit first.",

  "command.item.repo.openFetchDialog.title": "Fetch from Remote…",
  "command.item.repo.openFetchDialog.description":
    "Open the Fetch dialog to update remote references",
  "command.item.repo.openFetchDialog.keywords":
    "remote, sync, download, fetch",
  "command.item.repo.openFetchDialog.unavailable":
    "Add a remote to the active repository first.",

  "command.item.repo.openPullDialog.title": "Pull from Remote…",
  "command.item.repo.openPullDialog.description":
    "Open the fast-forward Pull dialog for the current local branch",
  "command.item.repo.openPullDialog.keywords":
    "remote, sync, pull, update branch",
  "command.item.repo.openPullDialog.unavailable":
    "Switch to a local branch with a configured remote first.",

  "command.item.repo.openPushDialog.title": "Push to Remote…",
  "command.item.repo.openPushDialog.description":
    "Open the Push dialog to publish commits on the current branch",
  "command.item.repo.openPushDialog.keywords": "remote, sync, push, publish",
  "command.item.repo.openPushDialog.unavailable":
    "Switch to a local branch with a configured remote first.",
} as const;

export type CommandsTranslationKey = keyof typeof enCommands;
