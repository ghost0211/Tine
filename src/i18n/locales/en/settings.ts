export const enSettings = {
  // Dialog shell & footer
  "settings.title": "Settings",
  "settings.subtitle": "Global application preferences saved in settings.json",
  "settings.closeAria": "Close settings",
  "settings.closeTitle": "Close (Esc)",
  "settings.categoriesAria": "Settings categories",
  "settings.done": "Done",
  "settings.saved": "Saved",
  "settings.saving": "Saving…",
  "settings.readOnly": "Read-only",
  "settings.saveFailed": "Save failed",
  "settings.retrySave": "Retry Save",
  "settings.revert": "Revert",
  "settings.autoSaveHint": "Changes save automatically to settings.json",

  // All 9 Settings Categories (label, sidebar subtitle, full description)
  "settings.category.appearance.label": "Appearance",
  "settings.category.appearance.subtitle": "Theme & UI font",
  "settings.category.appearance.description": "Theme mode and interface typography",

  "settings.category.code.label": "Code & Diff",
  "settings.category.code.subtitle": "Editor & Diff font",
  "settings.category.code.description":
    "Monospace font family and code size across diffs, blame, and editors",

  "settings.category.general.label": "General",
  "settings.category.general.subtitle": "Startup & safety",
  "settings.category.general.description":
    "Startup behavior and workspace safety preferences",

  "settings.category.shortcuts.label": "Keyboard Shortcuts",
  "settings.category.shortcuts.subtitle": "Key bindings & conflicts",
  "settings.category.shortcuts.description":
    "Global and view-specific key bindings",

  "settings.category.language.label": "Language",
  "settings.category.language.subtitle": "Display language",
  "settings.category.language.description":
    "Display language and regional formatting",

  "settings.category.git.label": "Git",
  "settings.category.git.subtitle": "Executable & identity",
  "settings.category.git.description":
    "Git executable path and global author identity",

  "settings.category.diff.label": "Diff",
  "settings.category.diff.subtitle": "Context & whitespace",
  "settings.category.diff.description":
    "Context lines, whitespace handling, and line wrapping",

  "settings.category.updates.label": "Updates",
  "settings.category.updates.subtitle": "Channel & checks",
  "settings.category.updates.description":
    "Release channel and automatic update checks",

  "settings.category.diagnostics.label": "Diagnostics",
  "settings.category.diagnostics.subtitle": "Logs & export",
  "settings.category.diagnostics.description":
    "Local logs and sanitized diagnostic bundle export",

  // 1. Appearance Panel
  "settings.appearance.title": "Appearance",
  "settings.appearance.description":
    "Customize the application theme and interface typography. Changes apply immediately without interrupting open repositories.",
  "settings.appearance.colorThemeTitle": "Color Theme",
  "settings.appearance.colorThemeDesc":
    "Choose between automatic OS synchronization or a fixed light/dark palette.",
  "settings.appearance.colorThemeAria": "Color theme",
  "settings.appearance.activeBadge": "Active: {theme}",
  "settings.appearance.osBadge": "OS: {theme}",
  "settings.appearance.theme.system": "System",
  "settings.appearance.theme.systemDesc":
    "Follows your OS light or dark setting automatically",
  "settings.appearance.theme.light": "Light",
  "settings.appearance.theme.lightDesc":
    "Soft neutral light surfaces with high-contrast text",
  "settings.appearance.theme.dark": "Dark",
  "settings.appearance.theme.darkDesc":
    "Signature deep slate-blue workspace for low-glare coding",
  "settings.appearance.uiTypographyTitle": "Interface Typography",
  "settings.appearance.uiTypographyDesc":
    "Controls menus, toolbars, commit lists, dialogs, and status labels.",
  "settings.appearance.uiFontFamily": "UI Font Family",
  "settings.appearance.uiFontCustom": "Custom ({font})",
  "settings.appearance.uiFontCustomDesc":
    "Custom font family with system & CJK fallback stack.",
  "settings.appearance.uiFontPreset.system.label": "System Default",
  "settings.appearance.uiFontPreset.system.desc":
    "Follows platform UI font with CJK fallback",
  "settings.appearance.uiFontPreset.inter.label": "Inter",
  "settings.appearance.uiFontPreset.inter.desc":
    "Clean geometric sans-serif for dense toolbars",
  "settings.appearance.uiFontPreset.noto-sans.label": "Noto Sans",
  "settings.appearance.uiFontPreset.noto-sans.desc":
    "Balanced Latin and CJK typography",
  "settings.appearance.uiFontPreset.segoe-ui.label": "Segoe UI / SF Pro",
  "settings.appearance.uiFontPreset.segoe-ui.desc":
    "Humanist desktop UI sans-serif",
  "settings.appearance.uiFontPreset.ubuntu.label": "Ubuntu / Cantarell",
  "settings.appearance.uiFontPreset.ubuntu.desc":
    "Linux desktop sans-serif family",
  "settings.appearance.uiFontSize": "UI Font Size",
  "settings.appearance.resetSize": "Reset ({size}px)",
  "settings.appearance.decreaseUiSizeAria": "Decrease UI font size",
  "settings.appearance.increaseUiSizeAria": "Increase UI font size",
  "settings.appearance.defaultPx": "Default {size} px",
  "settings.appearance.pxValue": "{size} px",
  "settings.appearance.previewTitle": "Live Interface Preview",
  "settings.appearance.previewSubtitle": "Mixed Latin & CJK sample",
  "settings.appearance.previewSampleMeta":
    "Alice Chen · 2m ago · 4 files changed (+128 / -42)",
  "settings.appearance.resetDefaults": "Reset Appearance Defaults",
  "settings.appearance.resetDefaultsTooltip":
    "Reset theme, UI font, and code font settings to defaults without touching other sections",

  // 2. Code & Diff Typography Panel
  "settings.code.title": "Code & Diff Typography",
  "settings.code.description":
    "Controls font family and sizing in Diff Viewer, Blame, Historical File Viewer, Conflict Merger, and Git Command Log.",
  "settings.code.fontFamily": "Code Font Family",
  "settings.code.fontCustom": "Custom ({font})",
  "settings.code.fontCustomDesc":
    "Custom monospace font with platform & CJK fallback stack.",
  "settings.code.fontPreset.default.label": "System Monospace",
  "settings.code.fontPreset.default.desc": "Platform default monospace stack",
  "settings.code.fontPreset.jetbrains-mono.label": "JetBrains Mono",
  "settings.code.fontPreset.jetbrains-mono.desc":
    "High-legibility developer monospace",
  "settings.code.fontPreset.fira-code.label": "Fira Code",
  "settings.code.fontPreset.fira-code.desc":
    "Crisp monospace optimized for diffs",
  "settings.code.fontPreset.cascadia-mono.label": "Cascadia Mono",
  "settings.code.fontPreset.cascadia-mono.desc":
    "Modern Windows / cross-platform terminal monospace",
  "settings.code.fontPreset.source-code-pro.label": "Source Code Pro",
  "settings.code.fontPreset.source-code-pro.desc":
    "Neutral editorial monospace",
  "settings.code.fontPreset.ibm-plex-mono.label": "IBM Plex Mono",
  "settings.code.fontPreset.ibm-plex-mono.desc":
    "Distinctive technical monospace",
  "settings.code.fontSize": "Code Font Size",
  "settings.code.decreaseSizeAria": "Decrease code font size",
  "settings.code.increaseSizeAria": "Increase code font size",
  "settings.code.previewTitle": "Live Code & Diff Preview",
  "settings.code.previewSubtitle": "Syntax, diff, CJK & tab alignment",

  // 3. General Panel
  "settings.general.title": "General",
  "settings.general.description":
    "Configure startup behavior and confirmation safeguards for destructive local actions.",
  "settings.general.startupSection": "Startup & Workspace",
  "settings.general.restoreWorkspaceLabel": "Restore workspace on startup",
  "settings.general.restoreWorkspaceDesc":
    "Automatically reopen previously open repository tabs and restore the active tab when launching Tine.",
  "settings.general.safetySection": "Confirmations & Safety",
  "settings.general.confirmDiscardLabel": "Confirm before discarding local changes",
  "settings.general.confirmDiscardDesc":
    "Require an explicit confirmation before discarding unstaged file edits or deleting untracked files from Local Changes.",
  "settings.general.resetDefaults": "Reset General Defaults",
  "settings.general.resetDefaultsTooltip":
    "Reset general preferences to defaults without changing other settings",

  // 4. Keyboard Shortcuts Panel
  "settings.shortcuts.title": "Keyboard Shortcuts",
  "settings.shortcuts.description":
    "Customize in-window keyboard shortcuts for Tine. Shortcuts adapt to active views, modals, and text inputs.",
  "settings.shortcuts.conflictsBanner":
    "{count} commands currently have conflicting shortcuts on this platform.",
  "settings.shortcuts.showConflicts": "Show Conflicts",
  "settings.shortcuts.searchPlaceholder": "Search commands or shortcuts…",
  "settings.shortcuts.searchAria": "Search keyboard shortcuts",
  "settings.shortcuts.clearSearchAria": "Clear shortcut search",
  "settings.shortcuts.filterAria": "Filter keyboard shortcuts",
  "settings.shortcuts.filter.all": "All",
  "settings.shortcuts.filter.customized": "Customized",
  "settings.shortcuts.filter.unbound": "Unbound",
  "settings.shortcuts.filter.conflicts": "Conflicts",
  "settings.shortcuts.listAria": "Keyboard shortcuts list",
  "settings.shortcuts.colCommand": "Command",
  "settings.shortcuts.colShortcut": "Shortcut",
  "settings.shortcuts.colContext": "Context",
  "settings.shortcuts.colActions": "Actions",
  "settings.shortcuts.emptyTitle": "No matching commands",
  "settings.shortcuts.emptyHint":
    "Try a different keyword or switch back to the All filter.",
  "settings.shortcuts.customBadge": "Custom",
  "settings.shortcuts.unbound": "Unbound",
  "settings.shortcuts.conflictsWith": "Conflicts with: {titles}",
  "settings.shortcuts.recordTooltip": "Record shortcut for {title}",
  "settings.shortcuts.editAria": "Edit shortcut for {title}",
  "settings.shortcuts.clearTooltip": "Unbind shortcut",
  "settings.shortcuts.clearAria": "Clear shortcut for {title}",
  "settings.shortcuts.resetTooltip": "Reset to default ({shortcut})",
  "settings.shortcuts.resetUnboundTooltip": "Reset to default (Unbound)",
  "settings.shortcuts.resetAria": "Reset shortcut for {title}",
  "settings.shortcuts.resetAllLabel": "Reset All Shortcuts",
  "settings.shortcuts.resetAllTooltip":
    "Reset all keyboard shortcuts to defaults without changing appearance or other settings",
  "settings.shortcuts.resetAllConfirmPrompt": "Reset all shortcuts to defaults?",
  "settings.shortcuts.resetAllConfirmButton": "Confirm Reset",
  "settings.shortcuts.recorder.title": "Edit Shortcut · {command}",
  "settings.shortcuts.recorder.meta": "{category} · Context: {context}",
  "settings.shortcuts.recorder.cancelAria": "Cancel shortcut recording",
  "settings.shortcuts.recorder.current": "Current:",
  "settings.shortcuts.recorder.default": "Default:",
  "settings.shortcuts.recorder.pressPrompt": "Press desired key combination…",
  "settings.shortcuts.recorder.modifierOnlyHint":
    "Modifier-only keys cannot be saved. Press a non-modifier key to complete.",
  "settings.shortcuts.recorder.pausedHint":
    "Application shortcuts are paused while recording. Press Esc to cancel.",
  "settings.shortcuts.recorder.invalidBinding": "Invalid binding",
  "settings.shortcuts.recorder.unsupportedKey":
    "This key is not supported as a shortcut.",
  "settings.shortcuts.recorder.conflictsHeading":
    "Conflicts with {count} existing command(s)",
  "settings.shortcuts.recorder.conflictsReplaceHint":
    "Replacing this shortcut will unbind the following conflicting command(s):",
  "settings.shortcuts.recorder.clearBinding": "Clear Binding",
  "settings.shortcuts.recorder.clearBindingTooltip": "Unbind this command",
  "settings.shortcuts.recorder.restoreDefaultTooltip": "Restore default shortcut",
  "settings.shortcuts.recorder.recordAgain": "Record Again",
  "settings.shortcuts.recorder.saveShortcut": "Save Shortcut",
  "settings.shortcuts.recorder.replaceAndUnbind": "Replace & Unbind",
  "settings.shortcuts.resetConflict.aria": "Resolve shortcut conflict on reset",
  "settings.shortcuts.resetConflict.title": "Restore default shortcut?",
  "settings.shortcuts.resetConflict.body":
    "Restoring {command} to {shortcut} conflicts with:",
  "settings.shortcuts.resetConflict.note":
    "Confirming will restore the default shortcut and unbind the conflicting command(s).",
  "settings.shortcuts.resetConflict.confirm": "Restore & Unbind Conflicting",

  // 5. Language Panel
  "settings.language.title": "Language",
  "settings.language.description":
    "Choose Tine's display language. Changes apply immediately across the interface without restarting or interrupting open repositories.",
  "settings.language.selectorAria": "Display language",
  "settings.language.activeBadge": "Active: {language}",
  "settings.language.option.system": "Follow System",
  "settings.language.option.systemDesc":
    "Automatically matches your operating system language (currently detected: {detected})",
  "settings.language.option.en": "English",
  "settings.language.option.enDesc": "English (United States)",
  "settings.language.option.zhCN": "简体中文",
  "settings.language.option.zhCNDesc": "Simplified Chinese (简体中文)",
  "settings.language.bilingualSearchNote":
    "Command Palette supports bilingual search: in Chinese mode, you can search commands in either Chinese or English.",
  "settings.language.formatPreviewTitle": "Locale Formatting Preview",
  "settings.language.formatPreviewDate": "Date & Time",
  "settings.language.formatPreviewRelative": "Relative Time",
  "settings.language.formatPreviewNumber": "Numbers & Sizes",
  "settings.language.resetDefaults": "Reset Language Defaults",
  "settings.language.resetDefaultsTooltip":
    "Reset display language to Follow System",

  // 6. Git Panel (Custom Git Path & Global Git Identity)
  "settings.git.title": "Git",
  "settings.git.description":
    "Configure the system Git executable and manage your global Git commit identity.",
  "settings.git.executableSection": "Git Executable",
  "settings.git.executableDesc":
    "Tine uses the system Git CLI (>= 2.30) for status, diffs, and write operations. Leave custom path empty to auto-detect from PATH.",
  "settings.git.detectedVersion": "Detected Version",
  "settings.git.resolvedPath": "Resolved Path",
  "settings.git.sourceLabel": "Source",
  "settings.git.source.custom": "Custom path",
  "settings.git.source.path": "System PATH",
  "settings.git.source.windowsDefault": "Git for Windows",
  "settings.git.status.ready": "Supported (>= {minVersion})",
  "settings.git.status.outdated": "Outdated (requires >= {minVersion})",
  "settings.git.status.missing": "Not found",
  "settings.git.status.customError": "Custom path invalid",
  "settings.git.redetect": "Re-detect",
  "settings.git.customPathLabel": "Custom Git Executable Path",
  "settings.git.customPathPlaceholder": "/usr/bin/git or C:\\Program Files\\Git\\cmd\\git.exe",
  "settings.git.customPathHint":
    "Optional. Point directly to a git or git.exe binary (supports portable Git). Priority: Custom path > System PATH > Windows defaults.",
  "settings.git.browseExecutable": "Browse…",
  "settings.git.validatePath": "Test Path",
  "settings.git.savePath": "Apply Path",
  "settings.git.clearCustomPath": "Use Auto-Detect",
  "settings.git.validationSuccess": "Valid Git executable: {version} ({path})",
  "settings.git.validationFailed": "Invalid Git path: {error}",
  "settings.git.validationOutdated":
    "Git {version} is below the minimum supported version ({minVersion}).",
  "settings.git.pickerTitle": "Select Git Executable",
  "settings.git.pathApplied": "Custom Git path saved.",
  "settings.git.autoDetectActive": "Using automatic Git detection.",
  "settings.git.identitySection": "Global Git Identity",
  "settings.git.identityDesc":
    "Reads and updates global user.name and user.email (~/.gitconfig). Never modifies repository-local .git/config.",
  "settings.git.identityRepoOverrideNote":
    "Repository-level .git/config overrides global identity and is never modified here. Leave a field empty and save to unset it globally.",
  "settings.git.userNameLabel": "User Name (user.name)",
  "settings.git.userNamePlaceholder": "Your Name",
  "settings.git.userEmailLabel": "User Email (user.email)",
  "settings.git.userEmailPlaceholder": "you@example.com",
  "settings.git.identityNotSet": "Not configured globally",
  "settings.git.saveIdentity": "Save Global Identity",
  "settings.git.savingIdentity": "Saving identity…",
  "settings.git.identitySaved": "Global Git identity updated.",
  "settings.git.identityLoadFailed": "Failed to load global Git identity: {error}",
  "settings.git.identitySaveFailed": "Failed to save global Git identity: {error}",
  "settings.git.resetDefaults": "Reset Git Defaults",
  "settings.git.resetDefaultsTooltip":
    "Clear custom Git path and return to automatic Git detection",

  // 7. Diff Panel
  "settings.diff.title": "Diff",
  "settings.diff.description":
    "Configure how file diffs are computed and rendered in Local Changes and Commit Details.",
  "settings.diff.contextLinesLabel": "Context Lines",
  "settings.diff.contextLinesDesc":
    "Number of unchanged surrounding lines shown above and below each diff hunk (1–20).",
  "settings.diff.contextLinesValue": "{count} lines",
  "settings.diff.decreaseContextAria": "Decrease diff context lines",
  "settings.diff.increaseContextAria": "Increase diff context lines",
  "settings.diff.defaultContext": "Default {count}",
  "settings.diff.ignoreWhitespaceLabel": "Ignore Whitespace Changes (-w)",
  "settings.diff.ignoreWhitespaceDesc":
    "Hide indentation and whitespace-only differences when inspecting diffs.",
  "settings.diff.ignoreWhitespaceSafetyNote":
    "Safety note: while Ignore Whitespace is enabled, line-level and hunk-level staging is disabled so whitespace-normalized patches cannot be applied inaccurately to the index.",
  "settings.diff.wordWrapLabel": "Wrap Long Lines",
  "settings.diff.wordWrapDesc":
    "Wrap long lines inside the Diff Viewer instead of scrolling horizontally.",
  "settings.diff.resetDefaults": "Reset Diff Defaults",
  "settings.diff.resetDefaultsTooltip":
    "Reset diff context lines, whitespace, and wrapping options to defaults",

  // 8. Updates Panel
  "settings.updates.title": "Updates",
  "settings.updates.description":
    "Manage release channel preferences and check for new versions of Tine.",
  "settings.updates.currentVersion": "Current version: v{version}",
  "settings.updates.autoCheckLabel": "Automatically check for updates",
  "settings.updates.autoCheckDesc":
    "Periodically check GitHub Releases for newer Tine versions on startup.",
  "settings.updates.channelLabel": "Release Channel",
  "settings.updates.channelDesc":
    "Choose whether to receive stable releases only or include early pre-release builds.",
  "settings.updates.channel.stable": "Stable",
  "settings.updates.channel.stableDesc":
    "Recommended production releases only",
  "settings.updates.channel.prerelease": "Pre-release",
  "settings.updates.channel.prereleaseDesc":
    "Includes beta and release candidate builds",
  "settings.updates.unsavedConflicts": "Save or discard all conflict drafts before installing the update.",
  "settings.updates.checkNow": "Check for Updates",
  "settings.updates.checking": "Checking for updates…",
  "settings.updates.upToDateTitle": "You're up to date",
  "settings.updates.upToDateDesc": "Tine v{version} is the latest available version.",
  "settings.updates.availableTitle": "Update available: v{version}",
  "settings.updates.publishedAt": "Published {date}",
  "settings.updates.releaseNotes": "Release Notes",
  "settings.updates.downloadAndInstall": "Download & Install",
  "settings.updates.downloadingProgress": "Downloading update… {percent}%",
  "settings.updates.downloadingBytes": "Downloading… {downloaded} / {total}",
  "settings.updates.installing": "Installing update…",
  "settings.updates.restartPrompt":
    "Update installed. Restart Tine to finish applying v{version}.",
  "settings.updates.restartNow": "Restart Now",
  "settings.updates.restarting": "Restarting…",
  "settings.updates.restartFailed": "Failed to restart Tine: {error}",
  "settings.updates.skipVersion": "Skip This Version",
  "settings.updates.skippedNotice": "Version v{version} is currently skipped.",
  "settings.updates.clearSkipped": "Clear Skipped Version",
  "settings.updates.unconfiguredTitle": "Auto-updater is not configured in this build",
  "settings.updates.unconfiguredDesc":
    "This local or unsigned build does not bundle a release signing public key. You can check GitHub Releases manually for new versions.",
  "settings.updates.errorTitle": "Update check failed",
  "settings.updates.installFailed": "Update installation failed: {error}",
  "settings.updates.prereleaseBadge": "Pre-release",
  "settings.updates.lastChecked": "Last checked: {time}",
  "settings.updates.resetDefaults": "Reset Update Defaults",
  "settings.updates.resetDefaultsTooltip":
    "Reset update channel, auto-check, and skipped version preferences",

  // 9. Diagnostics Panel
  "settings.diagnostics.title": "Diagnostics",
  "settings.diagnostics.description":
    "Inspect runtime environment details, view local rolling logs, and export sanitized diagnostic reports.",
  "settings.diagnostics.privacyBanner":
    "Local-only diagnostics: Tine sends zero telemetry. Logs and exported bundles stay on your device and automatically redact credentials, tokens, commit drafts, and file contents.",
  "settings.diagnostics.envSection": "Environment Summary",
  "settings.diagnostics.appVersion": "App Version",
  "settings.diagnostics.osArch": "Platform / Arch",
  "settings.diagnostics.gitEnv": "Git Environment",
  "settings.diagnostics.lfsEnv": "Git LFS",
  "settings.diagnostics.openRepos": "Open Repositories",
  "settings.diagnostics.commandLogCount": "Command Log Entries",
  "settings.diagnostics.configDir": "Config Directory",
  "settings.diagnostics.logDir": "Log Directory",
  "settings.diagnostics.copySummary": "Copy Summary",
  "settings.diagnostics.logsSection": "Local Rolling Logs",
  "settings.diagnostics.logsDesc":
    "Daily rolling log files stored locally (up to 7 daily files retained).",
  "settings.diagnostics.openLogDir": "Open Log Folder",
  "settings.diagnostics.noLogFiles": "No local log files recorded yet.",
  "settings.diagnostics.logFileMeta": "{size} · Modified {date}",
  "settings.diagnostics.exportSection": "Export Diagnostic Bundle",
  "settings.diagnostics.exportDesc":
    "Save a sanitized JSON report containing system/Git/LFS summary, redacted settings and repository configuration, recent Command Log entries, and the latest rolling log tail.",
  "settings.diagnostics.exportButton": "Export Diagnostic Bundle…",
  "settings.diagnostics.exporting": "Exporting diagnostic bundle…",
  "settings.diagnostics.exportSuccess": "Diagnostic bundle exported to {path}",
  "settings.diagnostics.exportFailed": "Failed to export diagnostic bundle: {error}",
  "settings.diagnostics.loadFailed": "Failed to load diagnostics info: {error}",
  "settings.diagnostics.saveDialogTitle": "Export Diagnostic Bundle",
  "settings.diagnostics.loggingFallback":
    "File logging inactive (stderr fallback)",
  "settings.diagnostics.openLogDirFailed":
    "Failed to open log directory: {error}",
  "settings.diagnostics.exportSuccessDetails": "Exported {size} to {path}",
  "settings.diagnostics.lfsInstalled": "Installed ({version})",
  "settings.diagnostics.lfsNotInstalled": "Not installed",
} as const;

export type SettingsTranslationKey = keyof typeof enSettings;
