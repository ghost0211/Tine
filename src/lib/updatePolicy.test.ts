import { describe, expect, it } from "vitest";
import { automaticNotice, checkDue, UPDATE_INTERVAL } from "./updatePolicy";
import type { UpdateCheckResult, UpdateSettings } from "./types";

describe("automatic update checks", () => {
  it("limits successful checks to once per day and tolerates clock changes", () => {
    const now = 3 * UPDATE_INTERVAL;
    expect(checkDue(null, now)).toBe(true);
    expect(checkDue(String(now - UPDATE_INTERVAL + 1), now)).toBe(false);
    expect(checkDue(String(now - UPDATE_INTERVAL), now)).toBe(true);
    expect(checkDue(String(now + 1), now)).toBe(true);
    expect(checkDue("invalid", now)).toBe(true);
  });

  it("drops late, skipped, disabled and empty notifications", () => {
    const live: UpdateSettings = { autoCheck: true, channel: "stable", skippedVersion: null };
    const result: UpdateCheckResult = {
      currentVersion: "1.0.0", checkedAtMs: 1, channel: "stable", message: null,
      status: "available", available: {
        checkId: null, version: "1.1.0", currentVersion: "1.0.0", channel: "stable",
        isPrerelease: false, skipped: false, date: null, notes: null,
      },
    };
    expect(automaticNotice(result, live)).toBe("1.1.0");
    expect(automaticNotice(result, { ...live, autoCheck: false })).toBeNull();
    expect(automaticNotice(result, { ...live, channel: "prerelease" })).toBeNull();
    expect(automaticNotice(result, { ...live, skippedVersion: "v1.1.0" })).toBeNull();
    expect(automaticNotice({ ...result, available: { ...result.available!, skipped: true } }, live)).toBeNull();
    expect(automaticNotice({ ...result, status: "unconfigured", available: null }, live)).toBeNull();
  });
});
