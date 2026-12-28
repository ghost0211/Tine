# Changelog

All notable changes to **Tine** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0] - 2026-12-28

### Added
- **Single-Row Integrated Titlebar (Windows)**: Custom frameless titlebar on Windows (`set_decorations(false)` + native window shadow + Windows 11-style Minimize / Maximize / Restore / Close controls merged into the repository tab row), while preserving native OS window decorations on Linux.
- **Compact Application Menu Bar & About Dialog**: Four compact feature menus (`File`, `Repository`, `View`, and `Help`) with responsive `☰` collapse on narrow windows, dynamic effective shortcut labels, active-state checkmarks, full keyboard navigation, and an `About Tine` dialog displaying version, Git environment, platform, license, repository URL copy action, and direct links to Updates and Diagnostics.
- **Signed In-App Auto-Updater**: Activated signed auto-updates via `plugins.updater.pubkey`, Windows NSIS `passive` install mode, and signed `.sig` + `latest.json` release artifacts; added an interactive startup update banner, instant update check on `Help -> Check for Updates…`, and a guarded one-click `Restart Now` flow (`restart_app` blocks restart while Git write operations are in flight and cleanly shuts down rebase/history sessions before restarting).

### Changed
- **Commit Graph Search Input**: Polished the Commit Graph search bar with a concise placeholder and right-side `<kbd>` shortcut badge with zero clipping.

## [1.0.0] - 2026-12-27

Initial public release of **Tine** — a fast, lightweight, cross-platform Git desktop client built with Tauri 2, Rust (`gix` + system `git` CLI), and React 19.

### Added

#### Core Architecture & Commit Graph (M0)
- **Hybrid Git Engine (`tine-git`)**: Pure-Rust `gix` (gitoxide) for high-speed read-only object traversal, refs, trees, blobs, and commit-graph reads paired with a controlled `GitCommandRunner` (`LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`, `-c core.quotepath=false`, Windows `CREATE_NO_WINDOW`, and process-tree cancellation) for 100% terminal-compatible status and write semantics.
- **High-Performance Commit Graph**: Incremental backend `GraphSession` lane layout with cross-page continuity paired with TanStack Virtual rendering, tested on 100k-commit repositories with sub-second first paint.
- **Git Environment Detection**: Automatic verification of system `git >= 2.30` with guided setup when Git is missing or outdated.

#### Everyday Git Workflows (M1)
- **Changes & Commits**: Whole-file stage, unstage, discard, Commit, and Amend with per-repo serial write locking to prevent `.git/index.lock` contention.
- **Structured Diff Viewer**: Virtualized Unified and Side-by-Side Diff views for working tree, staged, and historical commits with large-file protection and binary file handling.
- **Branches, Tags, Remotes & Stashes**: Full local/remote branch creation, switching, renaming, and safe deletion; lightweight and annotated tag management (preserving tag metadata on rename); remote CRUD; Stash save (including untracked/keep-index options), apply, pop, and drop.
- **Network Sync**: Streaming Fetch, fast-forward Pull, and Push with live progress parsing and cancellable process-tree cleanup.
- **Scoped File Watcher & Command Log**: Layered `.git` metadata + `.gitignore`-filtered worktree watcher with debounced domain invalidation (`status` vs `refs`/`graph`) and an in-app searchable Git Command Log retaining the latest 500 redacted executions.

#### Fork-Class Interactive Workflows (M2)
- **Hunk & Line-Level Staging**: Granular stage, unstage, and discard by hunk or line selection (including Shift-range across hunks and side-by-side selection) with exact CRLF/LF preservation, `\ No newline at end of file` handling, untracked file staging, and pre-write snapshot checks.
- **Visual Interactive Rebase**: Drag-and-drop and keyboard-reorderable rebase planner supporting `pick`, `reword`, `edit`, `squash`, `fixup`, and `drop`; built-in commit message editor via local IPC helper (no Vim/Notepad or temporary scripts); persistent in-progress banner for Rebase, Merge, Cherry-pick, and Revert with stale-snapshot-protected Continue, Skip, and Abort.
- **3-Way Conflict Merge Editor**: Side-by-side Ours / Base / Theirs reference panes paired with a CodeMirror 6 result editor supporting per-block Accept Ours/Theirs/Both/Base, undo/redo conflict-block tracking, separated Save vs Save & Mark Resolved, stale-snapshot protection, CRLF/BOM preservation, and safe degradation for modify/delete, binary, LFS, and special files.
- **Single-Commit Cherry-pick & Revert**: Preview dialog with file stats, merge-commit Mainline Parent selection (`-m`), Cherry-pick `-x` attribution, native Revert messages, empty-result detection, and full conflict-resolution recovery.
- **File History & Virtualized Blame**: Dedicated File History workspace with streaming `git log --follow` cross-rename pagination, read-only CodeMirror 6 Historical File viewer, explicit parent-tree Historical Diff, virtualized sticky-column Blame with commit grouping, Ignore Whitespace (`-w`) / Moved (`-M`) / Copied (`-C`) options, working-tree Blame for uncommitted lines, and Previous Revision traversal with back-navigation trail.

#### Multi-Repo Workspaces & Enterprise Networking (M3 Parts 1–2)
- **Multi-Repo Tabs & Workspaces**: Multi-tab repository shell with drag-to-reorder, per-repo isolated UI/navigation state, Active / Suspended / Closed lifecycle management (single-active file watcher and background read-session teardown without cancelling in-flight Git writes), atomic `repos.json` persistence with corruption backup, favorites/groups manager, and Quick Switcher (`Ctrl/Cmd+K`).
- **Per-Repo HTTP/HTTPS Proxy**: Per-repository proxy configuration (`Follow system`, `Disable proxy`, or `Custom HTTP/HTTPS proxy` for corporate/NTLM local forwarding proxies) injected strictly at subprocess scope without altering `.git/config`, accompanied by read-only `git ls-remote` draft connection testing, 11-category error classification, and full credential/token redaction.

#### Submodules, Worktrees & Git LFS (M3 Parts 3–5)
- **Git Submodules**: Sidebar discovery with lazy nested expansion, 3-way Gitlink OID inspection (HEAD / Index / actual submodule HEAD), Init, Update to Recorded, Update to Remote, Sync URL with diff preview, Add, Deinit, Remove, Local Changes pointer view, independent tab opening, proxy inheritance, and deadlock-free multi-repo write leases.
- **Git Worktrees**: Full worktree discovery across main, bare, and linked worktrees (compatible with Git 2.30), 4 creation modes, branch-occupancy `WT` badges, Lock/Unlock, Move with atomic `repos.json` path migration, Safe Remove, Prune dry-run preview, shared `common_dir` write locking, and cross-worktree refresh coordination.
- **Git LFS**: Optional `git-lfs` capability detection with graceful offline fallback, pure-Rust v1 pointer parser, safe repo-local initialization (protecting custom hooks), `.gitattributes` rule management and renormalize guard, virtualized 1,000+ file manager, Fetch / two-phase Pull / Checkout / read-only historical cache download, and end-to-end proxy pass-through.

#### Personalization, Shortcuts & Internationalization (M3 Parts 6–8)
- **Global Settings Center & Semantic Themes**: Isolated 7-partition `settings.json` atomic persistence (shared monotonic `clientSeq` with corruption backup and future-version read-only protection), all 9 Settings Center categories (`Appearance`, `Code & Diff`, `General`, `Keyboard Shortcuts`, `Language`, `Git`, `Diff`, `Updates`, `Diagnostics`), System / Light / Dark themes built on WCAG AA CSS tokens and an 8-lane dual-theme commit graph palette, live CodeMirror 6 theme switching without losing editor state, and configurable UI/code typography with dynamic virtual-list row heights.
- **Custom Shortcuts & Command Palette**: 66 typed application and Git commands (including dedicated Language, Git, Diagnostics, and Updates commands), 8-layer context-priority keyboard dispatcher (protecting IME composition, modals, and text inputs), searchable Command Palette (`Ctrl/Cmd+Shift+P`) with CJK-aware ranking and stale-snapshot guards, Keyboard Shortcuts recorder with context-aware conflict detection, and full keyboard navigation across Local Changes, Commit Graph, Diff, and Conflict views.
- **Bilingual Internationalization (EN / zh-CN)**: Zero-dependency compile-time type-safe i18n framework with 2,421 bilingual translation keys across 5 modular namespaces (`common`, `core`, `git`, `commands`, `settings`), automatic system locale detection, instant live language switching across all views and modals, locale-aware `Intl` date/time/number/byte formatting, and bilingual Chinese + English Command Palette search keywords.

#### Git Preferences, Diagnostics & Release Automation (M3 Parts 9–10)
- **Git Path, Global Identity & Diff Preferences**: Configurable custom Git executable path discovery (`custom > multi-entry executable PATH > Windows Git for Windows`) with live read-only validation and WelcomeScreen missing/outdated guidance card, global `user.name` / `user.email` editor (strictly scoped to global config, never modifying repo `.git/config`), configurable Diff context lines (`1–20`), ignore-whitespace (`-w` with dual backend/frontend read-only staging safety guard across working-tree and historical diffs), dynamic virtualized Diff word wrap, and `confirmBeforeDiscard` toggle for whole-file and hunk/line discard.
- **Rolling Local Logs & Diagnostics**: Daily rolling disk-only application logs via `tracing-appender` in `app_log_dir()` (zero telemetry, retaining up to 7 daily files with graceful stderr fallback), one-click log directory reveal, and atomic sanitized JSON diagnostic bundle export (rejecting symlinks/non-regular files, redacting credentials, tokens, and POSIX/Windows home paths, including redacted `settings.json`/`repos.json` summaries, up to 100 recent Command Log entries, and bounded `<= 256 KiB` log tail).
- **Auto-Updater & Multi-Platform Release Pipeline**: Integrated `tauri-plugin-updater` with `semver` channel filtering (`stable`/`prerelease`), skipped-version tracking, streaming `Channel` download progress, and graceful `unconfigured` fallback for unsigned local builds; complete cross-platform `tauri.conf.json` bundle metadata (`publisher`, `icons/icon.icns`, Linux DEB/AppImage, Windows WebView2/NSIS EN+SimpChinese/pinned WiX `upgradeCode`, macOS `minimumSystemVersion` & `hardenedRuntime`); automated GitHub Actions release pipeline (`verify` with workspace tests -> Linux `.deb`/`.AppImage` & Windows `.msi`/NSIS `.exe` `build` matrix -> `publish` with isolated dry-run drafts, stale-asset cleanup, `SHA256SUMS.txt`, and `latest.json` notes sync; macOS prebuilt installers are temporarily excluded from `v1.0.0` automated releases due to GitHub Actions macOS runner congestion) plus maintainer release guide.

[Unreleased]: https://github.com/ghost0211/Tine/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/ghost0211/Tine/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/ghost0211/Tine/releases/tag/v1.0.0
