import type { UpdateCheckResult, UpdateSettings } from "./types";

export const UPDATE_INTERVAL = 24 * 60 * 60 * 1000;

export function checkDue(last: string | null, now: number) {
  const previous = Number(last);
  return !last || !Number.isFinite(previous) || previous > now || now - previous >= UPDATE_INTERVAL;
}

export function automaticNotice(result: UpdateCheckResult, live: UpdateSettings) {
  const available = result.available;
  if (!live.autoCheck || live.channel !== result.channel || result.status !== "available" ||
      !available || available.skipped ||
      live.skippedVersion?.replace(/^v/i, "") === available.version.replace(/^v/i, "")) {
    return null;
  }
  return available.version;
}
