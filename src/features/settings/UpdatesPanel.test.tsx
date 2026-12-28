/// <reference types="node" />
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Children,
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AboutDialog } from "@/features/titlebar/AboutDialog";
import {
  __resetI18nForTests,
  getResolvedLocale,
  setLocalePreference,
  t,
} from "@/i18n";
import type {
  UpdateChannel,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgressEvent,
  UpdateSelection,
} from "@/lib/types";
import {
  __resetSettingsStoreForTests,
  useSettingsStore,
} from "@/stores/settingsStore";
import {
  createUpdatesController,
  UpdatesPanel,
  UpdatesPanelView,
  type UpdatesController,
  type UpdatesControllerDeps,
} from "./UpdatesPanel";

function makeAvailableCheckResult(
  overrides: Partial<UpdateCheckResult> = {},
  availableOverrides: Partial<NonNullable<UpdateCheckResult["available"]>> = {},
): UpdateCheckResult {
  const channel: UpdateChannel = overrides.channel ?? "stable";
  return {
    status: "available",
    currentVersion: "1.0.0",
    channel,
    message: null,
    checkedAtMs: 1_750_000_000_000,
    available: {
      checkId: "ticket-1",
      version: "1.2.0",
      currentVersion: "1.0.0",
      date: "2026-06-01T12:00:00Z",
      notes: "- Faster commit graph rendering\n- One-click in-app restart",
      channel,
      isPrerelease: false,
      skipped: false,
      ...availableOverrides,
    },
    ...overrides,
  };
}

function findElementByTestId(
  node: ReactNode,
  testId: string,
): ReactElement<Record<string, unknown>> | null {
  if (!isValidElement(node)) return null;
  const props = node.props as Record<string, unknown>;
  if (props["data-testid"] === testId) {
    return node as ReactElement<Record<string, unknown>>;
  }
  const children = props.children as ReactNode;
  if (children === undefined || children === null) return null;
  for (const child of Children.toArray(children)) {
    const match = findElementByTestId(child, testId);
    if (match) return match;
  }
  return null;
}

function renderViewElement(
  controller: UpdatesController,
  options: { isDesktop?: boolean; disabled?: boolean } = {},
) {
  const state = controller.getSnapshot();
  const updates = useSettingsStore.getState().updates;
  return UpdatesPanelView({
    t,
    locale: getResolvedLocale(),
    isDesktop: options.isDesktop ?? true,
    disabled: options.disabled ?? false,
    updates,
    configStatus: {
      configured: true,
      currentVersion: "1.0.0",
      channel: updates.channel,
      autoCheck: updates.autoCheck,
      skippedVersion: updates.skippedVersion,
      endpointsConfigured: true,
      pubkeyConfigured: true,
      endpoints: ["https://github.com/ghost0211/Tine/releases/latest/download/latest.json"],
      unconfiguredReason: null,
    },
    state,
    onUpdateUpdates: (patch) => useSettingsStore.getState().updateUpdates(patch),
    onCheckForUpdates: () => void controller.checkForUpdates(),
    onDownloadAndInstall: () => void controller.downloadAndInstall(),
    onRestartApp: () => void controller.restartApp(),
  });
}

function createDeps(
  overrides: Partial<UpdatesControllerDeps> = {},
): UpdatesControllerDeps {
  return {
    isDesktop: () => true,
    getChannel: () => useSettingsStore.getState().updates.channel,
    flushPendingSave: vi.fn(async () => {}),
    consumeAutoCheckOnOpen: () =>
      useSettingsStore.getState().consumeAutoCheckUpdatesOnOpen(),
    prepareInstall: vi.fn(async () => {}),
    checkForUpdates: vi.fn(async (channel: UpdateChannel) =>
      makeAvailableCheckResult({ channel }),
    ),
    cancelUpdate: vi.fn(async () => {}),
    downloadUpdate: vi.fn(
      async (
        _selection: UpdateSelection,
        onProgress: (event: UpdateProgressEvent) => void,
      ) => {
        onProgress({ event: "started", version: "1.2.0", contentLength: 1000 });
        onProgress({
          event: "progress",
          chunkLength: 500,
          downloadedBytes: 500,
          contentLength: 1000,
        });
        onProgress({
          event: "finished",
          version: "1.2.0",
          downloadedBytes: 1000,
        });
      },
    ),
    installUpdate: vi.fn(
      async (): Promise<UpdateInstallResult> => ({
        version: "1.2.0",
        installed: true,
        restartRequired: true,
        message: "Update installed.",
      }),
    ),
    restartApp: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("UpdatesPanel controller & UI", () => {
  beforeEach(() => {
    __resetI18nForTests({ preference: "en", navigatorLanguages: ["en-US"] });
    __resetSettingsStoreForTests("dark");
  });

  afterEach(() => {
    __resetSettingsStoreForTests("dark");
    __resetI18nForTests({ preference: "en", navigatorLanguages: ["en-US"] });
    vi.restoreAllMocks();
  });

  it("auto-checks on open when armed via openUpdatesAndCheck and consumes the one-shot flag", async () => {
    const checkForUpdates = vi.fn(async (channel: UpdateChannel) =>
      makeAvailableCheckResult({ channel }),
    );
    const flushPendingSave = vi.fn(async () => {});
    const deps = createDeps({ checkForUpdates, flushPendingSave });
    const controller = createUpdatesController(deps);

    controller.syncChannel("stable");

    // Not armed yet -> no check
    expect(controller.maybeRunAutoCheckOnOpen()).toBe(false);
    expect(checkForUpdates).not.toHaveBeenCalled();

    // Arm via store action (e.g. Help -> Check for Updates… or Banner -> View & Update)
    useSettingsStore.getState().openUpdatesAndCheck();
    expect(useSettingsStore.getState().autoCheckUpdatesOnOpen).toBe(true);

    expect(controller.maybeRunAutoCheckOnOpen()).toBe(true);
    expect(useSettingsStore.getState().autoCheckUpdatesOnOpen).toBe(false);

    // Wait for async check to finish
    await vi.waitFor(() => {
      expect(controller.getSnapshot().checking).toBe(false);
      expect(controller.getSnapshot().checkResult?.status).toBe("available");
    });

    expect(flushPendingSave).toHaveBeenCalledTimes(1);
    expect(checkForUpdates).toHaveBeenCalledTimes(1);
    expect(checkForUpdates).toHaveBeenCalledWith("stable");

    // Re-running while disarmed does not duplicate checks
    expect(controller.maybeRunAutoCheckOnOpen()).toBe(false);
    expect(checkForUpdates).toHaveBeenCalledTimes(1);

    // Arming again while already open & idle triggers a fresh check
    useSettingsStore.getState().openUpdatesAndCheck();
    expect(controller.maybeRunAutoCheckOnOpen()).toBe(true);
    await vi.waitFor(() => {
      expect(checkForUpdates).toHaveBeenCalledTimes(2);
    });
  });

  it("recovers an auto-check aborted by React StrictMode remount but skips auto-check on channel switch or non-desktop", async () => {
    const cancelUpdate = vi.fn(async () => {});
    const checkForUpdates = vi.fn(async (channel: UpdateChannel) =>
      makeAvailableCheckResult({ channel }),
    );

    const controller = createUpdatesController(
      createDeps({ checkForUpdates, cancelUpdate }),
    );
    controller.syncChannel("stable");
    useSettingsStore.getState().openUpdatesAndCheck();

    // Mount #1 starts auto-check, then StrictMode synchronously runs Cleanup #1 -> Mount #2
    expect(controller.maybeRunAutoCheckOnOpen()).toBe(true);
    expect(controller.getSnapshot().checking).toBe(true);

    controller.dispose();
    expect(controller.hasAbortedAutoCheck()).toBe(true);

    // StrictMode Mount #2 on same channel recovers and completes the check (only 1 IPC call needed!)
    controller.syncChannel("stable");
    expect(controller.hasAbortedAutoCheck()).toBe(true);
    expect(controller.maybeRunAutoCheckOnOpen()).toBe(true);

    await vi.waitFor(() => {
      expect(controller.getSnapshot().checking).toBe(false);
      expect(controller.getSnapshot().checkResult?.status).toBe("available");
    });
    expect(checkForUpdates).toHaveBeenCalledTimes(1);

    // Channel switch while auto-check is in-flight clears abortedAutoCheck and does not re-trigger
    useSettingsStore.getState().openUpdatesAndCheck();
    expect(controller.maybeRunAutoCheckOnOpen()).toBe(true);
    controller.dispose();
    controller.syncChannel("prerelease");
    expect(controller.hasAbortedAutoCheck()).toBe(false);
    expect(controller.maybeRunAutoCheckOnOpen()).toBe(false);

    // Non-desktop consumes the flag without checking
    const webCheck = vi.fn();
    const webController = createUpdatesController(
      createDeps({ isDesktop: () => false, checkForUpdates: webCheck }),
    );
    useSettingsStore.getState().openUpdatesAndCheck();
    expect(webController.maybeRunAutoCheckOnOpen()).toBe(false);
    expect(useSettingsStore.getState().autoCheckUpdatesOnOpen).toBe(false);
    expect(webCheck).not.toHaveBeenCalled();
  });

  it("runs Download & Install -> Restart Now calling prepareInstall before ipc.restartApp, with spinner and error recovery", async () => {
    const callOrder: string[] = [];
    let releaseRestart!: () => void;
    let shouldFailRestart = true;

    const prepareInstall = vi.fn(async () => {
      callOrder.push("prepareInstall");
    });
    const restartApp = vi.fn(async () => {
      callOrder.push("restartApp");
      await new Promise<void>((resolve) => {
        releaseRestart = resolve;
      });
      if (shouldFailRestart) {
        throw {
          code: "busy",
          message: "Background Git write is still in progress.",
          command: null,
          exitCode: null,
          stderr: null,
          retryable: true,
        };
      }
    });

    const controller = createUpdatesController(
      createDeps({ prepareInstall, restartApp }),
    );
    controller.syncChannel("stable");
    await controller.checkForUpdates();

    // Render view and invoke Download & Install button onClick directly
    const availableTree = renderViewElement(controller);
    const downloadBtn = findElementByTestId(
      availableTree,
      "updates-download-install-button",
    );
    expect(downloadBtn).not.toBeNull();
    (downloadBtn!.props.onClick as () => void)();

    await vi.waitFor(() => {
      expect(controller.getSnapshot().installResult?.restartRequired).toBe(true);
      expect(controller.getSnapshot().downloadState).toBeNull();
    });

    // Success box now renders the primary Restart Now button in EN and zh-CN
    const successTreeEn = renderViewElement(controller);
    const restartBtn = findElementByTestId(
      successTreeEn,
      "updates-restart-now-button",
    );
    expect(restartBtn).not.toBeNull();
    const successHtmlEn = renderToStaticMarkup(successTreeEn);
    expect(successHtmlEn).toContain("Restart Now");

    setLocalePreference("zh-CN");
    const successHtmlZh = renderToStaticMarkup(renderViewElement(controller));
    expect(successHtmlZh).toContain("立即重启应用");
    setLocalePreference("en");

    // Click Restart Now -> calls prepareInstall THEN ipc.restartApp with restarting spinner
    callOrder.length = 0;
    (restartBtn!.props.onClick as () => void)();

    await vi.waitFor(() => {
      expect(controller.getSnapshot().restarting).toBe(true);
      expect(restartApp).toHaveBeenCalledTimes(1);
    });
    expect(callOrder).toEqual(["prepareInstall", "restartApp"]);

    // While restarting, button renders spinner text and is disabled
    const restartingHtmlEn = renderToStaticMarkup(renderViewElement(controller));
    expect(restartingHtmlEn).toContain("Restarting…");
    setLocalePreference("zh-CN");
    const restartingHtmlZh = renderToStaticMarkup(renderViewElement(controller));
    expect(restartingHtmlZh).toContain("正在重启…");
    setLocalePreference("en");

    // Simulate blocked restart error (e.g., background Git write in progress)
    releaseRestart();
    await vi.waitFor(() => {
      expect(controller.getSnapshot().restarting).toBe(false);
      expect(controller.getSnapshot().restartError).toBe(
        "Background Git write is still in progress.",
      );
    });

    const errHtmlEn = renderToStaticMarkup(renderViewElement(controller));
    expect(errHtmlEn).toContain('data-testid="updates-restart-error"');
    expect(errHtmlEn).toContain(
      "Failed to restart Tine: Background Git write is still in progress.",
    );
    expect(errHtmlEn).toContain('data-testid="updates-restart-now-button"');

    setLocalePreference("zh-CN");
    const errHtmlZh = renderToStaticMarkup(renderViewElement(controller));
    expect(errHtmlZh).toContain(
      "重启 Tine 失败：Background Git write is still in progress.",
    );
    setLocalePreference("en");

    // Clicking Restart Now again succeeds once unblocked
    shouldFailRestart = false;
    callOrder.length = 0;
    const retryRestartBtn = findElementByTestId(
      renderViewElement(controller),
      "updates-restart-now-button",
    );
    (retryRestartBtn!.props.onClick as () => void)();
    await vi.waitFor(() => {
      expect(restartApp).toHaveBeenCalledTimes(2);
    });
    releaseRestart();
    await vi.waitFor(() => {
      expect(controller.getSnapshot().restarting).toBe(false);
    });
    expect(callOrder).toEqual(["prepareInstall", "restartApp"]);
    expect(controller.getSnapshot().restartError).toBeNull();
  });

  it("blocks restart when prepareInstall rejects (unsaved conflict drafts) and hides Restart Now when restartRequired is false", async () => {
    let failPrepareOnRestart = false;
    const prepareInstall = vi.fn(async () => {
      if (failPrepareOnRestart) {
        throw new Error("Save or discard all conflict drafts before installing the update.");
      }
    });
    const restartApp = vi.fn(async () => {});

    const controller = createUpdatesController(
      createDeps({ prepareInstall, restartApp }),
    );
    controller.syncChannel("stable");
    await controller.checkForUpdates();
    await controller.downloadAndInstall();

    failPrepareOnRestart = true;
    await controller.restartApp();
    expect(restartApp).not.toHaveBeenCalled();
    expect(controller.getSnapshot().restartError).toContain("conflict drafts");

    // When restartRequired is false, success box omits the Restart Now button
    const noRestartController = createUpdatesController(
      createDeps({
        installUpdate: vi.fn(async () => ({
          version: "1.2.0",
          installed: true,
          restartRequired: false,
          message: "Applied automatically.",
        })),
      }),
    );
    noRestartController.syncChannel("stable");
    await noRestartController.checkForUpdates();
    await noRestartController.downloadAndInstall();
    const noRestartTree = renderViewElement(noRestartController);
    expect(
      findElementByTestId(noRestartTree, "updates-restart-now-button"),
    ).toBeNull();
  });

  it("shows a Retry button on install error that re-runs checkForUpdates for a fresh ticket", async () => {
    let checkNumber = 0;
    const checkForUpdates = vi.fn(async (channel: UpdateChannel) => {
      checkNumber += 1;
      return makeAvailableCheckResult(
        { channel },
        { checkId: `ticket-${checkNumber}` },
      );
    });
    const cancelUpdate = vi.fn(async () => {});
    const downloadUpdate = vi.fn(async () => {
      throw {
        code: "network",
        message: "Signature verification failed",
        command: null,
        exitCode: null,
        stderr: null,
        retryable: true,
      };
    });

    const controller = createUpdatesController(
      createDeps({ checkForUpdates, cancelUpdate, downloadUpdate }),
    );
    controller.syncChannel("stable");
    await controller.checkForUpdates();
    await controller.downloadAndInstall();

    expect(cancelUpdate).toHaveBeenCalledWith("ticket-1");
    expect(controller.getSnapshot().installError).toBe(
      "Signature verification failed",
    );

    const errorTreeEn = renderViewElement(controller);
    const retryBtn = findElementByTestId(
      errorTreeEn,
      "updates-install-retry-button",
    );
    expect(retryBtn).not.toBeNull();
    const errorHtmlEn = renderToStaticMarkup(errorTreeEn);
    expect(errorHtmlEn).toContain(
      "Update installation failed: Signature verification failed",
    );
    expect(errorHtmlEn).toContain(">Retry<");

    setLocalePreference("zh-CN");
    const errorHtmlZh = renderToStaticMarkup(renderViewElement(controller));
    expect(errorHtmlZh).toContain(
      "安装更新失败：Signature verification failed",
    );
    expect(errorHtmlZh).toContain(">重试<");
    setLocalePreference("en");

    // Clicking Retry triggers a fresh update check and clears the stale error
    (retryBtn!.props.onClick as () => void)();
    await vi.waitFor(() => {
      expect(checkForUpdates).toHaveBeenCalledTimes(2);
      expect(controller.getSnapshot().checking).toBe(false);
    });
    expect(controller.getSnapshot().installError).toBeNull();
    expect(controller.getSnapshot().checkResult?.available?.checkId).toBe(
      "ticket-2",
    );
  });

  it("renders UpdatesPanel and AboutDialog update pill cleanly in EN and zh-CN with zero raw palette colors or #hex", () => {
    const client = new QueryClient();

    const enPanelHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(UpdatesPanel, {
          disabled: false,
          prepareInstall: vi.fn(async () => {}),
        }),
      ),
    );
    expect(enPanelHtml).toContain("Check for Updates");
    expect(enPanelHtml).toContain('data-testid="settings-check-updates-button"');

    const enAboutHtml = renderToStaticMarkup(
      createElement(AboutDialog, {
        onClose: vi.fn(),
        onOpenUpdates: vi.fn(),
        onOpenDiagnostics: vi.fn(),
        availableUpdateVersion: "1.4.0",
      }),
    );
    expect(enAboutHtml).toContain('data-testid="about-update-available-pill"');
    expect(enAboutHtml).toContain("Update v1.4.0 available");

    setLocalePreference("zh-CN");
    const zhPanelHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(UpdatesPanel, {
          disabled: false,
          prepareInstall: vi.fn(async () => {}),
        }),
      ),
    );
    expect(zhPanelHtml).toContain("检查更新");

    const zhAboutHtml = renderToStaticMarkup(
      createElement(AboutDialog, {
        onClose: vi.fn(),
        onOpenUpdates: vi.fn(),
        onOpenDiagnostics: vi.fn(),
        availableUpdateVersion: "v1.4.0",
      }),
    );
    expect(zhAboutHtml).toContain('data-testid="about-update-available-pill"');
    expect(zhAboutHtml).toContain("可更新至 v1.4.0");
    expect(zhAboutHtml).not.toContain("vv1.4.0");

    client.clear();

    // Enforce semantic-token-only styling across modified UI files
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const filesToAudit = [
      path.join(dir, "UpdatesPanel.tsx"),
      path.join(dir, "../titlebar/AboutDialog.tsx"),
      path.join(dir, "../../app/App.tsx"),
    ];
    const rawTailwindColorRx =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(?:-\d{2,3})?\b/;
    const hexColorRx = /#[0-9a-fA-F]{3,8}\b/;

    for (const filePath of filesToAudit) {
      const content = fs.readFileSync(filePath, "utf8");
      expect(content, `raw Tailwind color in ${filePath}`).not.toMatch(
        rawTailwindColorRx,
      );
      expect(content, `raw hex color in ${filePath}`).not.toMatch(hexColorRx);
    }
  });
});
