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

export function formatCommitTime(epochSeconds: number): string {
  if (!epochSeconds) return "";
  const nowSec = Math.floor(Date.now() / 1000);
  const diff = nowSec - epochSeconds;

  if (diff < 60 && diff >= 0) return "just now";
  if (diff < 3600 && diff >= 0) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400 && diff >= 0) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 7 && diff >= 0) return `${Math.floor(diff / 86400)}d ago`;

  const d = new Date(epochSeconds * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function formatExactDate(epochSeconds: number): string {
  if (!epochSeconds) return "";
  return new Date(epochSeconds * 1000).toLocaleString();
}

export function statusBadgeMeta(kind: FileChangeKind): { label: string; className: string } {
  switch (kind) {
    case "added":
      return { label: "A", className: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40" };
    case "modified":
      return { label: "M", className: "bg-amber-500/20 text-amber-300 border-amber-500/40" };
    case "deleted":
      return { label: "D", className: "bg-rose-500/20 text-rose-300 border-rose-500/40" };
    case "renamed":
      return { label: "R", className: "bg-sky-500/20 text-sky-300 border-sky-500/40" };
    case "copied":
      return { label: "C", className: "bg-indigo-500/20 text-indigo-300 border-indigo-500/40" };
    case "typeChanged":
      return { label: "T", className: "bg-violet-500/20 text-violet-300 border-violet-500/40" };
    case "untracked":
      return { label: "?", className: "bg-slate-500/20 text-slate-300 border-slate-500/40" };
    default:
      return { label: "·", className: "bg-slate-700/40 text-slate-400 border-slate-700" };
  }
}

export function conflictLabel(kind: ConflictKind): string {
  switch (kind) {
    case "bothModified":
      return "UU · Both Modified";
    case "bothAdded":
      return "AA · Both Added";
    case "bothDeleted":
      return "DD · Both Deleted";
    case "addedByUs":
      return "AU · Added by Us";
    case "addedByThem":
      return "UA · Added by Them";
    case "deletedByUs":
      return "DU · Deleted by Us";
    case "deletedByThem":
      return "UD · Deleted by Them";
  }
}

export function repoStateLabel(state: RepoState): string | null {
  switch (state) {
    case "clean":
      return null;
    case "merging":
      return "MERGING";
    case "rebasing":
      return "REBASING";
    case "rebasingInteractive":
      return "REBASING -i";
    case "cherryPicking":
      return "CHERRY-PICKING";
    case "reverting":
      return "REVERTING";
    case "bisecting":
      return "BISECTING";
    case "applyMailbox":
      return "APPLYING PATCH";
  }
}
