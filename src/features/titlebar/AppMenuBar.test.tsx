/// <reference types="node" />
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetRuntimeSurfacesForTests } from "@/commands/commandContext";
import {
  __resetCommandRegistryForTests,
  executeCommand,
  registerCommandHandler,
} from "@/commands/commandRegistry";
import { __resetI18nForTests, setLocalePreference, t } from "@/i18n";
import {
  computeEffectiveShortcuts,
  defaultShortcutSettings,
} from "@/lib/settingsModel";
import type { DiagnosticsInfo, GitEnvironment, OpenedRepo } from "@/lib/types";
import { createRepoWorkspace } from "@/lib/workspaceModel";
import {
  __resetSettingsStoreForTests,
  useSettingsStore,
} from "@/stores/settingsStore";
import { useUiStore } from "@/stores/uiStore";
import {
  AboutDialog,
  TINE_FALLBACK_VERSION,
  TINE_GITHUB_URL,
} from "./AboutDialog";
import { AppMenuBar } from "./AppMenuBar";
import {
  buildAppMenus,
  nextEnabledIndex,
  nextMenuId,
  resolveOpenMenuKeyAction,
  runResolvedMenuItem,
  type ResolvedMenuItem,
} from "./menuModel";
import { WindowControls } from "./WindowControls";

function makeRepo(repoId = "repo-1", rootPath = "/tmp/demo"): OpenedRepo {
  return {
    repoId,
    info: {
      rootPath,
      workdir: rootPath,
      gitDir: `${rootPath}/.git`,
      commonDir: `${rootPath}/.git`,
      name: "demo",
      isBare: false,
      isDetached: false,
      headBranch: "main",
      headOid: "1111111111111111111111111111111111111111",
      state: "clean",
    },
    refs: [],
  };
}

function findItem(
  groups: ReturnType<typeof buildAppMenus>,
  groupId: "file" | "repository" | "view" | "help",
  itemId: string,
): ResolvedMenuItem {
  const group = groups.find((g) => g.id === groupId);
  const found = group?.entries.find(
    (entry): entry is ResolvedMenuItem =>
      entry.kind === "item" && entry.id === itemId,
  );
  if (!found) {
    throw new Error(`Expected menu item "${itemId}" in group "${groupId}"`);
  }
  return found;
}

describe("AppMenuBar & menuModel", () => {
  beforeEach(() => {
    __resetCommandRegistryForTests();
    __resetRuntimeSurfacesForTests();
    __resetSettingsStoreForTests("dark");
    __resetI18nForTests({ preference: "en", navigatorLanguages: ["en-US"] });
    useUiStore.setState({
      openRepos: [],
      activeRepoId: null,
      workspaces: {},
      repoRuntime: {},
      repoErrors: {},
      commandLogOpen: false,
      lastError: null,
      quickSwitcherOpen: false,
      commandPaletteOpen: false,
      repoManagerOpen: false,
    });
  });

  afterEach(() => {
    __resetCommandRegistryForTests();
    __resetRuntimeSurfacesForTests();
    __resetSettingsStoreForTests("dark");
    __resetI18nForTests({ preference: "en", navigatorLanguages: ["en-US"] });
  });

  it("renders all 4 top-level menus and compact menu trigger in EN and zh-CN", () => {
    const enHtml = renderToStaticMarkup(
      createElement(AppMenuBar, {
        onRequestExit: vi.fn(),
        onOpenAbout: vi.fn(),
      }),
    );
    expect(enHtml).toContain('data-testid="menu-trigger-file"');
    expect(enHtml).toContain(">File<");
    expect(enHtml).toContain(">Repository<");
    expect(enHtml).toContain(">View<");
    expect(enHtml).toContain(">Help<");
    expect(enHtml).toContain('data-testid="menu-trigger-compact"');
    expect(enHtml).not.toContain('role="menu"');

    setLocalePreference("zh-CN");
    const zhHtml = renderToStaticMarkup(
      createElement(AppMenuBar, {
        onRequestExit: vi.fn(),
        onOpenAbout: vi.fn(),
      }),
    );
    expect(zhHtml).toContain(">文件<");
    expect(zhHtml).toContain(">仓库<");
    expect(zhHtml).toContain(">视图<");
    expect(zhHtml).toContain(">帮助<");
  });

  it("renders active theme and language checkmarks and updates dynamically", () => {
    useSettingsStore.setState((state) => ({
      appearance: { ...state.appearance, theme: "light" },
      language: { ...state.language, locale: "zh-CN" },
    }));
    setLocalePreference("zh-CN");

    const html = renderToStaticMarkup(
      createElement(AppMenuBar, {
        onRequestExit: vi.fn(),
        onOpenAbout: vi.fn(),
        defaultOpenMenu: "view",
      }),
    );

    expect(html).toContain('role="menu"');
    expect(html).toContain('data-tine-menu-open="true"');
    expect(html).toMatch(
      /role="menuitemradio"[^>]*aria-checked="true"[^>]*data-testid="menu-item-app\.themeLight"/,
    );
    expect(html).toMatch(
      /role="menuitemradio"[^>]*aria-checked="false"[^>]*data-testid="menu-item-app\.themeDark"/,
    );
    expect(html).toMatch(
      /role="menuitemradio"[^>]*aria-checked="false"[^>]*data-testid="menu-item-app\.themeSystem"/,
    );
    expect(html).toMatch(
      /role="menuitemradio"[^>]*aria-checked="true"[^>]*data-testid="menu-item-app\.languageZhCn"/,
    );
    expect(html).toMatch(
      /role="menuitemradio"[^>]*aria-checked="false"[^>]*data-testid="menu-item-app\.languageEnglish"/,
    );
    expect(html).toMatch(
      /role="menuitemradio"[^>]*aria-checked="false"[^>]*data-testid="menu-item-app\.languageSystem"/,
    );

    // Compact menu renders all 4 grouped sections cleanly
    const compactHtml = renderToStaticMarkup(
      createElement(AppMenuBar, {
        onRequestExit: vi.fn(),
        onOpenAbout: vi.fn(),
        defaultOpenMenu: "compact",
      }),
    );
    expect(compactHtml).toContain('data-testid="menu-panel-compact"');
    expect(compactHtml).toContain('data-testid="menu-item-repository.open"');
    expect(compactHtml).toContain('data-testid="menu-item-repository.refresh"');
    expect(compactHtml).toContain('data-testid="menu-item-app.themeLight"');
    expect(compactHtml).toContain('data-testid="menu-item-action.openAbout"');
  });

  it("displays dynamic user-customized shortcuts and omits unbound shortcuts", () => {
    const shortcuts = computeEffectiveShortcuts({
      bindings: {
        "repository.open": "Mod+Shift+O",
        "app.openSettings": null,
      },
    });
    useSettingsStore.setState({ effectiveShortcuts: shortcuts });

    const groups = buildAppMenus({
      t,
      isDesktop: true,
      hasActiveRepo: true,
      activeView: "graph",
      diffViewMode: "unified",
      commandLogOpen: false,
      theme: "system",
      localePreference: "system",
      effectiveShortcuts: shortcuts,
      mac: false,
    });

    expect(findItem(groups, "file", "repository.open").shortcutLabel).toBe(
      "Ctrl+Shift+O",
    );
    expect(findItem(groups, "file", "app.openSettings").shortcutLabel).toBeNull();
    expect(findItem(groups, "repository", "repository.refresh").shortcutLabel).toBe(
      "F5",
    );

    const html = renderToStaticMarkup(
      createElement(AppMenuBar, {
        onRequestExit: vi.fn(),
        onOpenAbout: vi.fn(),
        defaultOpenMenu: "file",
      }),
    );
    expect(html).toContain("Ctrl+Shift+O");
  });

  it("respects live command availability and executes commands via commandRegistry", async () => {
    const refreshSpy = vi.fn();
    const settingsSpy = vi.fn();
    const exitSpy = vi.fn();
    const revealSpy = vi.fn();
    const openLogSpy = vi.fn();
    const aboutSpy = vi.fn();

    registerCommandHandler("repository.refresh", {
      repoId: null,
      getAvailability: () =>
        useUiStore.getState().activeRepoId
          ? { enabled: true, reason: null }
          : { enabled: false, reason: "Open a repository first." },
      execute: refreshSpy,
    });
    registerCommandHandler("app.openSettings", {
      repoId: null,
      getAvailability: () => ({ enabled: true, reason: null }),
      execute: settingsSpy,
    });

    const shortcuts = computeEffectiveShortcuts(defaultShortcutSettings());

    // Without an open repo: Refresh & Reveal in Explorer are disabled with reasons
    const noRepoGroups = buildAppMenus({
      t,
      isDesktop: true,
      hasActiveRepo: false,
      activeView: null,
      diffViewMode: null,
      commandLogOpen: false,
      theme: "dark",
      localePreference: "en",
      effectiveShortcuts: shortcuts,
      mac: false,
    });

    const disabledRefresh = findItem(noRepoGroups, "repository", "repository.refresh");
    expect(disabledRefresh.enabled).toBe(false);
    expect(disabledRefresh.disabledReason).toBe("Open a repository first.");
    expect(findItem(noRepoGroups, "repository", "action.revealRepo").enabled).toBe(false);

    // Disabled item must not execute
    const ranDisabled = runResolvedMenuItem(disabledRefresh, {
      executeCommand: (id) => executeCommand(id),
      onRequestExit: exitSpy,
      onRevealActiveRepo: revealSpy,
      onOpenLogDirectory: openLogSpy,
      onOpenAbout: aboutSpy,
    });
    expect(ranDisabled).toBe(false);
    expect(refreshSpy).not.toHaveBeenCalled();

    // Non-desktop disables Exit & Open Log Directory
    const webGroups = buildAppMenus({
      t,
      isDesktop: false,
      hasActiveRepo: true,
      activeView: "changes",
      diffViewMode: "split",
      commandLogOpen: true,
      theme: "dark",
      localePreference: "en",
      effectiveShortcuts: shortcuts,
      mac: false,
    });
    expect(findItem(webGroups, "file", "action.exit").enabled).toBe(false);
    expect(findItem(webGroups, "help", "action.openLogDirectory").enabled).toBe(false);
    expect(findItem(webGroups, "help", "action.openAbout").enabled).toBe(true);
    expect(findItem(webGroups, "view", "view.commandLog").checked).toBe(true);
    expect(findItem(webGroups, "view", "diff.viewSplit").checked).toBe(true);

    // With an active repo in desktop mode: enabled commands & actions execute cleanly
    const repo = makeRepo();
    useUiStore.setState({
      openRepos: [repo],
      activeRepoId: repo.repoId,
      workspaces: { [repo.repoId]: createRepoWorkspace() },
    });

    const activeGroups = buildAppMenus({
      t,
      isDesktop: true,
      hasActiveRepo: true,
      activeView: "graph",
      diffViewMode: "unified",
      commandLogOpen: false,
      theme: "system",
      localePreference: "system",
      effectiveShortcuts: shortcuts,
      mac: false,
    });

    const handlers = {
      executeCommand: (id: Parameters<typeof executeCommand>[0]) =>
        executeCommand(id),
      onRequestExit: exitSpy,
      onRevealActiveRepo: revealSpy,
      onOpenLogDirectory: openLogSpy,
      onOpenAbout: aboutSpy,
    };

    expect(
      runResolvedMenuItem(
        findItem(activeGroups, "repository", "repository.refresh"),
        handlers,
      ),
    ).toBe(true);
    expect(
      runResolvedMenuItem(
        findItem(activeGroups, "file", "app.openSettings"),
        handlers,
      ),
    ).toBe(true);
    expect(
      runResolvedMenuItem(findItem(activeGroups, "file", "action.exit"), handlers),
    ).toBe(true);
    expect(
      runResolvedMenuItem(
        findItem(activeGroups, "repository", "action.revealRepo"),
        handlers,
      ),
    ).toBe(true);
    expect(
      runResolvedMenuItem(
        findItem(activeGroups, "help", "action.openLogDirectory"),
        handlers,
      ),
    ).toBe(true);
    expect(
      runResolvedMenuItem(
        findItem(activeGroups, "help", "action.openAbout"),
        handlers,
      ),
    ).toBe(true);

    await Promise.resolve();
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(settingsSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(revealSpy).toHaveBeenCalledTimes(1);
    expect(openLogSpy).toHaveBeenCalledTimes(1);
    expect(aboutSpy).toHaveBeenCalledTimes(1);
  });

  it("handles keyboard navigation across menus and items (Escape, ArrowLeft/Right, ArrowUp/Down, Home/End)", () => {
    expect(nextMenuId("file", 1)).toBe("repository");
    expect(nextMenuId("help", 1)).toBe("file");
    expect(nextMenuId("file", -1)).toBe("help");

    expect(resolveOpenMenuKeyAction("Escape", "file")).toEqual({
      type: "close",
      restoreFocus: true,
    });
    expect(resolveOpenMenuKeyAction("Tab", "view")).toEqual({
      type: "close",
      restoreFocus: false,
    });
    expect(resolveOpenMenuKeyAction("ArrowRight", "file")).toEqual({
      type: "switchMenu",
      target: "repository",
    });
    expect(resolveOpenMenuKeyAction("ArrowLeft", "file")).toEqual({
      type: "switchMenu",
      target: "help",
    });
    expect(resolveOpenMenuKeyAction("ArrowRight", "compact")).toBeNull();
    expect(resolveOpenMenuKeyAction("ArrowDown", "compact")).toEqual({
      type: "moveItem",
      direction: "ArrowDown",
    });

    expect(nextEnabledIndex(5, -1, "ArrowDown")).toBe(0);
    expect(nextEnabledIndex(5, 4, "ArrowDown")).toBe(0);
    expect(nextEnabledIndex(5, 0, "ArrowUp")).toBe(4);
    expect(nextEnabledIndex(5, -1, "ArrowUp")).toBe(4);
    expect(nextEnabledIndex(5, 2, "Home")).toBe(0);
    expect(nextEnabledIndex(5, 2, "End")).toBe(4);
    expect(nextEnabledIndex(0, -1, "ArrowDown")).toBe(-1);
  });
});

describe("AboutDialog & WindowControls", () => {
  beforeEach(() => {
    __resetI18nForTests({ preference: "en", navigatorLanguages: ["en-US"] });
  });

  afterEach(() => {
    __resetI18nForTests({ preference: "en", navigatorLanguages: ["en-US"] });
  });

  it("renders AboutDialog metadata, Git info, MIT license, GitHub URL, and quick actions in EN and zh-CN", () => {
    const gitEnv: GitEnvironment = {
      executable: "C:\\Program Files\\Git\\cmd\\git.exe",
      versionRaw: "git version 2.47.0.windows.1",
      major: 2,
      minor: 47,
      patch: 0,
      supported: true,
      minSupported: "2.30.0",
      source: "windowsDefault",
    };
    const diagnosticsInfo: DiagnosticsInfo = {
      appVersion: "1.2.3",
      os: "windows",
      arch: "x86_64",
      osFamily: "windows",
      gitEnv,
      gitError: null,
      lfsStatus: {
        installed: false,
        supported: false,
        versionRaw: null,
        diagnostic: null,
      },
      configDir: null,
      logDir: null,
      loggingActive: true,
      logFiles: [],
      openRepoCount: 1,
      commandLogCount: 0,
    };

    const enHtml = renderToStaticMarkup(
      createElement(AboutDialog, {
        onClose: vi.fn(),
        onOpenUpdates: vi.fn(),
        onOpenDiagnostics: vi.fn(),
        diagnosticsInfo,
      }),
    );

    expect(enHtml).toContain('role="dialog"');
    expect(enHtml).toContain('aria-modal="true"');
    expect(enHtml).toContain('data-tine-modal="true"');
    expect(enHtml).toContain("v1.2.3");
    expect(enHtml).toContain("git version 2.47.0.windows.1");
    expect(enHtml).toContain("C:\\Program Files\\Git\\cmd\\git.exe");
    expect(enHtml).toContain("MIT License · © 2026 ghost0211");
    expect(enHtml).toContain(TINE_GITHUB_URL);
    expect(enHtml).toContain('data-testid="about-copy-url-button"');
    expect(enHtml).toContain('data-testid="about-updates-button"');
    expect(enHtml).toContain('data-testid="about-diagnostics-button"');
    expect(enHtml).toContain("Check for Updates…");
    expect(enHtml).toContain("Diagnostics…");

    // Fallback version when diagnosticsInfo is not loaded yet, reading from QueryClient cache when present
    const client = new QueryClient();
    setLocalePreference("zh-CN");
    const zhHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(AboutDialog, {
          onClose: vi.fn(),
          onOpenUpdates: vi.fn(),
          onOpenDiagnostics: vi.fn(),
          gitEnv: null,
        }),
      ),
    );
    expect(TINE_FALLBACK_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(zhHtml).toContain(`v${TINE_FALLBACK_VERSION}`);
    expect(zhHtml).toContain("未检测到 Git");
    expect(zhHtml).toContain("检查更新…");
    expect(zhHtml).toContain("诊断信息…");
    client.clear();
  });

  it("renders WindowControls with localized minimize/maximize/restore/close labels", () => {
    const normalEn = renderToStaticMarkup(
      createElement(WindowControls, { onRequestClose: vi.fn() }),
    );
    expect(normalEn).toContain('aria-label="Minimize"');
    expect(normalEn).toContain('aria-label="Maximize"');
    expect(normalEn).toContain('aria-label="Close"');
    expect(normalEn).toContain('data-tauri-drag-region="false"');

    setLocalePreference("zh-CN");
    const maximizedZh = renderToStaticMarkup(
      createElement(WindowControls, {
        onRequestClose: vi.fn(),
        initialMaximized: true,
      }),
    );
    expect(maximizedZh).toContain('aria-label="最小化"');
    expect(maximizedZh).toContain('aria-label="还原"');
    expect(maximizedZh).toContain('aria-label="关闭"');
  });

  it("uses only semantic theme tokens (zero raw Tailwind palette colors or #hex literals) in titlebar components", () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const files = ["AppMenuBar.tsx", "WindowControls.tsx", "AboutDialog.tsx"];
    const rawTailwindColorRx =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(?:-\d{2,3})?\b/;
    const hexColorRx = /#[0-9a-fA-F]{3,8}\b/;

    for (const file of files) {
      const content = fs.readFileSync(path.join(dir, file), "utf8");
      expect(content, `raw Tailwind color in ${file}`).not.toMatch(
        rawTailwindColorRx,
      );
      expect(content, `raw hex color in ${file}`).not.toMatch(hexColorRx);
    }
  });
});
