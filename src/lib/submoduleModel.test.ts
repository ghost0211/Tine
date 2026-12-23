import { describe, expect, it } from "vitest";
import {
  buildSubmoduleStatusBadges,
  canOpenSubmoduleInTab,
  formatSubmoduleOid,
  formatSubmoduleProxySummary,
  isFreshSubmoduleToken,
  isPathWithinSubmodule,
  redactSubmoduleUrl,
  submoduleDisplaySha,
  suggestPathFromUrl,
  summarizeBatchOutcome,
  validateAddSubmoduleForm,
} from "./submoduleModel";
import type { SubmoduleEntry, SubmoduleStateFlags } from "./types";

function makeFlags(overrides: Partial<SubmoduleStateFlags> = {}): SubmoduleStateFlags {
  return {
    uninitialized: false,
    initialized: true,
    clean: false,
    commitChanged: false,
    modified: false,
    untracked: false,
    conflicted: false,
    missing: false,
    invalidConfiguration: false,
    unavailable: false,
    ...overrides,
  };
}

describe("submoduleModel", () => {
  it("keeps combined status flags visible instead of collapsing them", () => {
    const badges = buildSubmoduleStatusBadges(
      makeFlags({
        commitChanged: true,
        modified: true,
        untracked: true,
      }),
    );
    const keys = badges.map((b) => b.key);
    expect(keys).toContain("initialized");
    expect(keys).toContain("commitChanged");
    expect(keys).toContain("modified");
    expect(keys).toContain("untracked");
    expect(keys).not.toContain("clean");

    const cleanBadges = buildSubmoduleStatusBadges(makeFlags({ clean: true }));
    expect(cleanBadges.map((b) => b.key)).toEqual(["clean"]);

    const uninitBadges = buildSubmoduleStatusBadges(
      makeFlags({ initialized: false, uninitialized: true }),
    );
    expect(uninitBadges.map((b) => b.key)).toEqual(["uninitialized"]);

    const problemBadges = buildSubmoduleStatusBadges(
      makeFlags({
        conflicted: true,
        missing: true,
        invalidConfiguration: true,
        unavailable: true,
      }),
    );
    expect(problemBadges.map((b) => b.key)).toEqual(
      expect.arrayContaining([
        "conflicted",
        "unavailable",
        "invalidConfiguration",
        "missing",
      ]),
    );
  });

  it("formats distinct OIDs and picks display SHA with fallback", () => {
    expect(formatSubmoduleOid(null)).toBe("None");
    expect(formatSubmoduleOid("1234567890abcdef1234567890abcdef12345678")).toBe(
      "1234567",
    );
    expect(
      submoduleDisplaySha({
        actualHeadOid: "aaaaaaa111",
        indexOid: "bbbbbbb222",
        headOid: "ccccccc333",
      }),
    ).toBe("aaaaaaa");
    expect(
      submoduleDisplaySha({
        actualHeadOid: null,
        indexOid: "bbbbbbb222",
        headOid: "ccccccc333",
      }),
    ).toBe("bbbbbbb");
  });

  it("redacts sensitive HTTP(S)/SSH URL credentials while keeping SSH usernames", () => {
    expect(
      redactSubmoduleUrl("https://alice:s3cr3t@github.com/org/repo.git?token=xyz#top"),
    ).toBe("https://***@github.com/org/repo.git?…");
    expect(redactSubmoduleUrl("git@github.com:org/repo.git")).toBe(
      "git@github.com:org/repo.git",
    );
    expect(redactSubmoduleUrl("ssh://git@github.com/org/repo.git")).toBe(
      "ssh://git@github.com/org/repo.git",
    );
    expect(redactSubmoduleUrl("ssh://alice:pass@example.com/org/repo.git")).toBe(
      "ssh://***@example.com/org/repo.git",
    );
  });

  it("describes proxy source and blocks invalid proxy entries", () => {
    const inherited = formatSubmoduleProxySummary({
      mode: "custom",
      urlDisplay: "http://127.0.0.1:7890",
      source: "inheritedParent",
      invalidReason: null,
    });
    expect(inherited.sourceLabel).toBe("Inherited from parent");
    expect(inherited.detail).toContain("127.0.0.1:7890");

    const override = formatSubmoduleProxySummary({
      mode: "disabled",
      urlDisplay: null,
      source: "submoduleOverride",
      invalidReason: null,
    });
    expect(override.sourceLabel).toBe("Submodule override");
    expect(override.tone).toBe("amber");

    const invalid = formatSubmoduleProxySummary({
      mode: "followSystem",
      urlDisplay: null,
      source: "submoduleOverride",
      invalidReason: "unsupported mode Bearer SECRETTOKEN",
    });
    expect(invalid.tone).toBe("rose");
    expect(invalid.detail).not.toContain("SECRETTOKEN");
  });

  it("validates Add Submodule form inputs strictly", () => {
    expect(
      validateAddSubmoduleForm(
        {
          url: "https://github.com/org/lib.git",
          path: "libs/lib",
          name: "custom-lib",
          branch: "main",
        },
        [],
        [],
      ),
    ).toEqual({});

    expect(
      validateAddSubmoduleForm(
        {
          url: "git@github.com:org/lib.git",
          path: "libs/中文 lib",
          name: "",
          branch: "",
        },
        [],
        [],
      ),
    ).toEqual({});

    const bad = validateAddSubmoduleForm(
      {
        url: "https://alice:secret@github.com/org/lib.git",
        path: "../escape/.git",
        name: "bad=name",
        branch: ".",
      },
      [],
      [],
    );
    expect(bad.url).toBeTruthy();
    expect(bad.url).not.toContain("secret");
    expect(bad.path).toBeTruthy();
    expect(bad.name).toBeTruthy();
    expect(bad.branch).toBeTruthy();

    const helperErr = validateAddSubmoduleForm({
      url: "ext::sh -c id",
      path: "libs/existing",
      name: "existing-name",
      branch: "bad..branch",
    }, ["libs/existing"], ["existing-name"]);
    expect(helperErr.url).toBeTruthy();
    expect(helperErr.path).toBeTruthy();
    expect(helperErr.name).toBeTruthy();
    expect(helperErr.branch).toBeTruthy();
  });

  it("suggests relative path from URL and summarizes batch outcomes truthfully", () => {
    expect(suggestPathFromUrl("https://github.com/org/my-lib.git")).toBe("my-lib");
    expect(suggestPathFromUrl("git@github.com:org/core.git/")).toBe("core");

    expect(
      summarizeBatchOutcome({
        operation: "update",
        succeeded: 2,
        failed: 0,
        skipped: 0,
        cancelled: 0,
        allSucceeded: true,
        items: [
          { path: "a", name: "a", depth: 0, status: "succeeded", message: "ok", warnings: [], error: null },
          { path: "b", name: "b", depth: 0, status: "succeeded", message: "ok", warnings: [], error: null },
        ],
        summary: "2 succeeded, 0 failed, 0 skipped, 0 cancelled",
      }).tone,
    ).toBe("success");

    expect(
      summarizeBatchOutcome({
        operation: "update",
        succeeded: 1,
        failed: 1,
        skipped: 0,
        cancelled: 0,
        allSucceeded: false,
        items: [
          { path: "a", name: "a", depth: 0, status: "succeeded", message: "ok", warnings: [], error: null },
          { path: "b", name: "b", depth: 0, status: "failed", message: "err", warnings: [], error: null },
        ],
        summary: "1 succeeded, 1 failed, 0 skipped, 0 cancelled",
      }).headline,
    ).toContain("Partial result");

    expect(
      summarizeBatchOutcome({
        operation: "update",
        succeeded: 0,
        failed: 1,
        skipped: 0,
        cancelled: 0,
        allSucceeded: false,
        items: [
          { path: "b", name: "b", depth: 0, status: "failed", message: "err", warnings: [], error: null },
        ],
        summary: "0 succeeded, 1 failed, 0 skipped, 0 cancelled",
      }).tone,
    ).toBe("error");
  });

  it("checks open-tab matching, tab eligibility, and stale async tokens", () => {
    expect(isPathWithinSubmodule("/repo/libs/sub", "/repo/libs/sub")).toBe(true);
    expect(isPathWithinSubmodule("/repo/libs/sub/nested", "/repo/libs/sub")).toBe(true);
    expect(isPathWithinSubmodule("/repo/libs/sub2", "/repo/libs/sub")).toBe(false);

    expect(
      canOpenSubmoduleInTab({
        absolutePath: "/repo/libs/sub",
        actions: { openInTab: { enabled: true, reason: null } },
      } as SubmoduleEntry),
    ).toBe(true);
    expect(
      canOpenSubmoduleInTab({
        absolutePath: null,
        actions: { openInTab: { enabled: true, reason: null } },
      } as SubmoduleEntry),
    ).toBe(false);

    expect(
      isFreshSubmoduleToken({ repoId: "a", seq: 2 }, { repoId: "a", seq: 2 }),
    ).toBe(true);
    expect(
      isFreshSubmoduleToken({ repoId: "a", seq: 1 }, { repoId: "a", seq: 2 }),
    ).toBe(false);
    expect(
      isFreshSubmoduleToken({ repoId: "a", seq: 2 }, { repoId: "b", seq: 2 }),
    ).toBe(false);
  });
});

it("rejects URL tokens and Git directory aliases before Add", () => {
  const errors = validateAddSubmoduleForm({
    url: "https://example.test/lib.git?token=private", path: "libs/GIT~1/config", name: "", branch: "",
  }, [], []);
  expect(errors.url).toBeTruthy();
  expect(errors.url).not.toContain("private");
  expect(errors.path).toBeTruthy();
});
