import {
  formatLocalizedBytes,
  formatLocalizedDate,
  formatLocalizedDateTime,
  formatLocalizedNumber,
  formatLocalizedRelativeTime,
  formatLocalizedTime,
  getResolvedLocale,
  tForLocale,
  type ResolvedLocale,
} from "@/i18n";
import type { ConflictKind, FileChangeKind, RepoState } from "./types";

const LANE_COLORS = [
  "var(--tine-lane-0)",
  "var(--tine-lane-1)",
  "var(--tine-lane-2)",
  "var(--tine-lane-3)",
  "var(--tine-lane-4)",
  "var(--tine-lane-5)",
  "var(--tine-lane-6)",
  "var(--tine-lane-7)",
];

export function laneColor(colorIndex: number): string {
  return LANE_COLORS[((colorIndex % LANE_COLORS.length) + LANE_COLORS.length) % LANE_COLORS.length];
}

export function formatCommitTime(
  epochSeconds: number,
  locale: ResolvedLocale = getResolvedLocale(),
): string {
  if (!epochSeconds) return "";
  return formatLocalizedRelativeTime(epochSeconds, locale);
}

export function formatExactDate(
  epochSeconds: number,
  locale: ResolvedLocale = getResolvedLocale(),
): string {
  if (!epochSeconds) return "";
  return formatLocalizedDateTime(epochSeconds, locale);
}

export function formatDate(
  input: number | Date,
  locale: ResolvedLocale = getResolvedLocale(),
  options?: Intl.DateTimeFormatOptions,
): string {
  return formatLocalizedDate(input, locale, options);
}

export function formatTime(
  input: number | Date,
  locale: ResolvedLocale = getResolvedLocale(),
  options?: Intl.DateTimeFormatOptions,
): string {
  return formatLocalizedTime(input, locale, options);
}

export function formatBytes(
  bytes: number | null | undefined,
  locale: ResolvedLocale = getResolvedLocale(),
): string {
  return formatLocalizedBytes(bytes, locale);
}

export function formatNumber(
  value: number,
  locale: ResolvedLocale = getResolvedLocale(),
  options?: Intl.NumberFormatOptions,
): string {
  return formatLocalizedNumber(value, locale, options);
}

export function statusBadgeMeta(kind: FileChangeKind): { label: string; className: string } {
  switch (kind) {
    case "added":
      return { label: "A", className: "bg-git-added-bg text-git-added-text border-git-added-border" };
    case "modified":
      return { label: "M", className: "bg-git-modified-bg text-git-modified-text border-git-modified-border" };
    case "deleted":
      return { label: "D", className: "bg-git-deleted-bg text-git-deleted-text border-git-deleted-border" };
    case "renamed":
      return { label: "R", className: "bg-git-renamed-bg text-git-renamed-text border-git-renamed-border" };
    case "copied":
      return { label: "C", className: "bg-git-copied-bg text-git-copied-text border-git-copied-border" };
    case "typeChanged":
      return { label: "T", className: "bg-git-type-bg text-git-type-text border-git-type-border" };
    case "untracked":
      return { label: "?", className: "bg-git-untracked-bg text-git-untracked-text border-git-untracked-border" };
    default:
      return { label: "·", className: "bg-git-ignored-bg text-git-ignored-text border-git-ignored-border" };
  }
}

export function conflictLabel(
  kind: ConflictKind,
  locale: ResolvedLocale = getResolvedLocale(),
): string {
  switch (kind) {
    case "bothModified":
      return tForLocale(locale, "gitStatus.conflict.bothModified");
    case "bothAdded":
      return tForLocale(locale, "gitStatus.conflict.bothAdded");
    case "bothDeleted":
      return tForLocale(locale, "gitStatus.conflict.bothDeleted");
    case "addedByUs":
      return tForLocale(locale, "gitStatus.conflict.addedByUs");
    case "addedByThem":
      return tForLocale(locale, "gitStatus.conflict.addedByThem");
    case "deletedByUs":
      return tForLocale(locale, "gitStatus.conflict.deletedByUs");
    case "deletedByThem":
      return tForLocale(locale, "gitStatus.conflict.deletedByThem");
  }
}

export function repoStateLabel(
  state: RepoState,
  locale: ResolvedLocale = getResolvedLocale(),
): string | null {
  switch (state) {
    case "clean":
      return null;
    case "merging":
      return tForLocale(locale, "gitStatus.repoState.merging");
    case "rebasing":
      return tForLocale(locale, "gitStatus.repoState.rebasing");
    case "rebasingInteractive":
      return tForLocale(locale, "gitStatus.repoState.rebasingInteractive");
    case "cherryPicking":
      return tForLocale(locale, "gitStatus.repoState.cherryPicking");
    case "reverting":
      return tForLocale(locale, "gitStatus.repoState.reverting");
    case "bisecting":
      return tForLocale(locale, "gitStatus.repoState.bisecting");
    case "applyMailbox":
      return tForLocale(locale, "gitStatus.repoState.applyMailbox");
  }
}
