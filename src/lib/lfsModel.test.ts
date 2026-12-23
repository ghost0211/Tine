import { describe, expect, it } from "vitest";
import {
  describeLfsEnvSummary,
  filterLfsFiles,
  formatLfsBytes,
  formatLfsSizeDelta,
  formatLfsSpeed,
  formatShortLfsOid,
  isLfsActionTokenValid,
  lfsHookStateLabel,
  lfsScopeLabel,
  lfsStatusMeta,
  redactLfsDiagnostic,
  validateTrackPatternInput,
} from "./lfsModel";
import type { LfsEnvironment, LfsFileEntry } from "./types";

function baseEnv(overrides: Partial<LfsEnvironment> = {}): LfsEnvironment {
  return {
    installed: true,
    state: "available",
    versionRaw: "git-lfs/3.4.1",
    major: 3,
    minor: 4,
    patch: 1,
    minSupported: "2.0.0",
    supported: true,
    capabilities: {
      supportsLsFilesJson: true,
      supportsStatusJson: true,
      supportsTrackFilename: true,
      supportsTrackDryRun: true,
      supportsInstallLocal: true,
      supportsInstallSkipRepo: true,
      supportsCheckoutConflictTo: true,
      supportsFetchIncludeExclude: true,
    },
    filterConfigured: true,
    filterClean: "git-lfs clean -- %f",
    filterSmudge: "git-lfs smudge -- %f",
    filterProcess: "git-lfs filter-process",
    filterRequired: true,
    filterScope: "local",
    lfsFormatVersion: "0",
    hasTrackRules: true,
    hasLfsPointers: true,
    repoUsesLfs: true,
    configuredOk: true,
    hookState: "lfsManaged",
    effectiveHooksDir: "/repo/.git/hooks",
    prePushHookPath: "/repo/.git/hooks/pre-push",
    hooksPathConfigured: false,
    hooksPathIsShared: false,
    hookWarning: null,
    localWorkingDir: "/repo",
    localGitDir: "/repo/.git",
    localGitStorageDir: "/repo/.git",
    localMediaDir: "/repo/.git/lfs/objects",
    lfsStorageDir: "/repo/.git/lfs",
    tempDir: "/repo/.git/lfs/tmp",
    customStorageConfigured: false,
    defaultEndpoint: null,
    remoteEndpoints: [],
    downloadTransfers: ["basic"],
    uploadTransfers: ["basic"],
    hasLfsConfigFile: false,
    isBare: false,
    isUnborn: false,
    isLinkedWorktree: false,
    isReadOnlyConfig: false,
    canAutoInitLocal: true,
    autoInitBlockReason: null,
    canInitConfigOnly: true,
    diagnostics: [],
    warnings: [],
    installGuidance: {
      officialUrl: "https://git-lfs.com",
      windows: "winget install GitHub.GitLFS",
      linux: "sudo apt install git-lfs",
      macos: "brew install git-lfs",
    },
    ...overrides,
  };
}

function fileEntry(overrides: Partial<LfsFileEntry>): LfsFileEntry {
  return {
    path: "assets/model.bin",
    oid: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    oidType: "sha256",
    size: 2048,
    pointerSize: 130,
    downloaded: true,
    checkedOut: true,
    worktreeIsPointer: false,
    worktreeExists: true,
    worktreeSize: 2048,
    isModified: false,
    isDeleted: false,
    isStagedNew: false,
    isUntracked: false,
    isConflicted: false,
    hasInvalidPointer: false,
    status: "checkedOut",
    statusReason: null,
    canFetch: true,
    fetchDisabledReason: null,
    canCheckout: false,
    checkoutDisabledReason: null,
    ...overrides,
  };
}

describe("lfsModel", () => {
  it("formats bytes, size deltas, speeds, and short OIDs", () => {
    expect(formatLfsBytes(512)).toBe("512 B");
    expect(formatLfsBytes(1536)).toBe("1.5 KiB");
    expect(formatLfsBytes(2 * 1024 * 1024)).toBe("2.00 MiB");
    expect(formatLfsBytes(null)).toBe("Unknown");
    expect(formatLfsSizeDelta(1024)).toBe("+1.0 KiB");
    expect(formatLfsSizeDelta(-512)).toBe("-512 B");
    expect(formatLfsSizeDelta(0)).toBe("0 B");
    expect(formatLfsSpeed(2048)).toBe("2.0 KiB/s");
    expect(formatLfsSpeed(0)).toBeNull();
    expect(formatShortLfsOid("abcdef0123456789", 8)).toBe("abcdef01");
  });

  it("summarizes LFS environment states accurately", () => {
    expect(describeLfsEnvSummary(undefined).label).toBe("Checking…");
    expect(
      describeLfsEnvSummary(baseEnv({ installed: false, repoUsesLfs: true })).tone,
    ).toBe("rose");
    expect(
      describeLfsEnvSummary(baseEnv({ installed: false, repoUsesLfs: false })).tone,
    ).toBe("slate");
    expect(
      describeLfsEnvSummary(baseEnv({ supported: false })).label,
    ).toBe("Outdated");
    expect(
      describeLfsEnvSummary(baseEnv({ repoUsesLfs: false, filterConfigured: false })).label,
    ).toBe("Unused");
    expect(describeLfsEnvSummary(baseEnv()).tone).toBe("emerald");
    expect(
      describeLfsEnvSummary(baseEnv({ configuredOk: false, hookState: "customHook" })).label,
    ).toBe("Manual hook");
    expect(lfsScopeLabel("local")).toBe("Repository local");
    expect(lfsHookStateLabel("sharedHooksDir")).toContain("core.hooksPath");
  });

  it("validates track patterns and rejects unsafe paths", () => {
    expect(validateTrackPatternInput("*.psd", false)).toBeNull();
    expect(validateTrackPatternInput("assets/中文 [1].bin", true)).toBeNull();
    expect(validateTrackPatternInput("", false)).not.toBeNull();
    expect(validateTrackPatternInput("../escape.bin", false)).not.toBeNull();
    expect(validateTrackPatternInput("/abs/path.bin", false)).not.toBeNull();
    expect(validateTrackPatternInput("C:/win/file.bin", false)).not.toBeNull();
    expect(validateTrackPatternInput(".git/config", false)).not.toBeNull();
    expect(validateTrackPatternInput("bad\nname.bin", true)).not.toBeNull();
    expect(validateTrackPatternInput("dir/", false)).not.toBeNull();
    expect(validateTrackPatternInput("dir\\file.bin", false)).not.toBeNull();
  });

  it("filters LFS files by search query and status category", () => {
    const list = [
      fileEntry({ path: "a.bin", status: "checkedOut" }),
      fileEntry({ path: "b/中文.psd", status: "missingObject", oid: "deadbeef".repeat(8) }),
      fileEntry({ path: "c.zip", status: "deleted" }),
      fileEntry({ path: "d.dat", status: "invalidPointer" }),
      fileEntry({ path: "e.dat", status: "modified" }),
    ];
    expect(filterLfsFiles(list, "", "all")).toHaveLength(5);
    expect(filterLfsFiles(list, "deadbeef", "missingObject")).toHaveLength(1);
    expect(filterLfsFiles(list, "中文", "all")[0].path).toBe("b/中文.psd");
    expect(filterLfsFiles(list, "", "deleted")[0].path).toBe("c.zip");
    expect(filterLfsFiles(list, "", "invalid")[0].path).toBe("d.dat");
    expect(filterLfsFiles(list, "", "modified")[0].path).toBe("e.dat");
    expect(lfsStatusMeta("missingObject").shortLabel).toBe("MISS");
  });

  it("redacts sensitive credentials and guards stale async responses", () => {
    const safe = redactLfsDiagnostic(
      "https://alice:secret@cdn.example.com/obj?X-Amz-Signature=xyz",
    );
    expect(safe).not.toContain("secret");
    expect(safe).not.toContain("xyz");
    expect(isLfsActionTokenValid("repo-a", 3, "repo-a", 3)).toBe(true);
    expect(isLfsActionTokenValid("repo-a", 2, "repo-a", 3)).toBe(false);
    expect(isLfsActionTokenValid("repo-a", 3, "repo-b", 3)).toBe(false);
  });
});
