import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetI18nForTests, setLocalePreference } from "@/i18n";
import type { GitEnvironment } from "@/lib/types";
import { WelcomeScreen } from "./WelcomeScreen";

const baseProps = {
  isDesktop: true,
  opening: false,
  pathInput: "",
  setPathInput: vi.fn(),
  onBrowse: vi.fn(),
  onPathSubmit: vi.fn(),
  onOpenPath: vi.fn(),
  onOpenManager: vi.fn(),
  onOpenSettings: vi.fn(),
  onOpenCommandPalette: vi.fn(),
};

describe("WelcomeScreen Git guidance card", () => {
  beforeEach(() => {
    __resetI18nForTests({ preference: "en", navigatorLanguages: ["en-US"] });
  });

  afterEach(() => {
    __resetI18nForTests({ preference: "en", navigatorLanguages: ["en-US"] });
  });

  it("hides Git guidance when Git environment is healthy", () => {
    const healthyGit: GitEnvironment = {
      executable: "/usr/bin/git",
      versionRaw: "git version 2.45.0",
      major: 2,
      minor: 45,
      patch: 0,
      supported: true,
      minSupported: "2.30.0",
      source: "path",
      customPath: null,
      customPathError: null,
    };

    const html = renderToStaticMarkup(
      createElement(WelcomeScreen, {
        ...baseProps,
        gitEnv: healthyGit,
        onOpenGitSettings: vi.fn(),
        onRetryGitDetect: vi.fn(),
      }),
    );

    expect(html).not.toContain('data-testid="welcome-git-guidance"');
  });

  it("renders localized missing-Git guidance with conditional action buttons", () => {
    const withActions = renderToStaticMarkup(
      createElement(WelcomeScreen, {
        ...baseProps,
        gitEnv: null,
        gitEnvError: new Error("git binary not found in PATH"),
        onOpenGitSettings: vi.fn(),
        onRetryGitDetect: vi.fn(),
      }),
    );

    expect(withActions).toContain('data-testid="welcome-git-guidance"');
    expect(withActions).toContain("Git executable not found");
    expect(withActions).toContain("git binary not found in PATH");
    expect(withActions).toContain('data-testid="welcome-configure-git-button"');
    expect(withActions).toContain("Configure Git Path…");
    expect(withActions).toContain('data-testid="welcome-retry-git-button"');
    expect(withActions).toContain("Re-detect Git");

    // Backwards-compatible: omits buttons when optional callbacks are not provided
    const withoutActions = renderToStaticMarkup(
      createElement(WelcomeScreen, {
        ...baseProps,
        gitEnv: null,
        gitEnvError: new Error("git not found"),
      }),
    );
    expect(withoutActions).toContain('data-testid="welcome-git-guidance"');
    expect(withoutActions).not.toContain('data-testid="welcome-configure-git-button"');
    expect(withoutActions).not.toContain('data-testid="welcome-retry-git-button"');
  });

  it("renders outdated Git and invalid custom-path guidance in both EN and zh-CN", () => {
    const outdatedGit: GitEnvironment = {
      executable: "/opt/old/git",
      versionRaw: "git version 2.25.1",
      major: 2,
      minor: 25,
      patch: 1,
      supported: false,
      minSupported: "2.30.0",
      source: "path",
    };

    const outdatedEn = renderToStaticMarkup(
      createElement(WelcomeScreen, {
        ...baseProps,
        gitEnv: outdatedGit,
        onOpenGitSettings: vi.fn(),
      }),
    );
    expect(outdatedEn).toContain("Git version 2.25.1 is too old");
    expect(outdatedEn).toContain("git version 2.25.1 (/opt/old/git)");

    const invalidCustomGit: GitEnvironment = {
      executable: "/usr/bin/git",
      versionRaw: "git version 2.45.0",
      major: 2,
      minor: 45,
      patch: 0,
      supported: true,
      minSupported: "2.30.0",
      source: "path",
      customPath: "/missing/git",
      customPathError: "File does not exist",
    };

    setLocalePreference("zh-CN");
    const invalidZh = renderToStaticMarkup(
      createElement(WelcomeScreen, {
        ...baseProps,
        gitEnv: invalidCustomGit,
        onOpenGitSettings: vi.fn(),
        onRetryGitDetect: vi.fn(),
      }),
    );
    expect(invalidZh).toContain("自定义 Git 路径不可用");
    expect(invalidZh).toContain("/missing/git");
    expect(invalidZh).toContain("File does not exist");
    expect(invalidZh).toContain("配置 Git 路径…");
    expect(invalidZh).toContain("重新检测 Git");
  });

  it("reads cached gitEnv from TanStack QueryClient when gitEnv prop is omitted", () => {
    const client = new QueryClient();
    client.setQueryData(["gitEnv", ""], {
      executable: "/usr/bin/git",
      versionRaw: "git version 2.20.0",
      major: 2,
      minor: 20,
      patch: 0,
      supported: false,
      minSupported: "2.30.0",
      source: "path",
    } satisfies GitEnvironment);

    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(WelcomeScreen, {
          ...baseProps,
          onOpenGitSettings: vi.fn(),
        }),
      ),
    );

    expect(html).toContain('data-testid="welcome-git-guidance"');
    expect(html).toContain("Git version 2.20.0 is too old");
    client.clear();
  });
});
