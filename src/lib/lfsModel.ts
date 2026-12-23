import { redactSensitiveText } from "./proxyModel";
import type {
  LfsConfigScope,
  LfsEnvironment,
  LfsFileEntry,
  LfsFileStatus,
  LfsHookState,
  LfsRuleSource,
} from "./types";

export const COMMON_LFS_EXTENSIONS = [
  "*.psd",
  "*.zip",
  "*.mp4",
  "*.blend",
  "*.png",
  "*.wav",
  "*.bin",
  "*.tar.gz",
] as const;

export const lfsEnvQueryKey = (repoId: string) => ["repo", repoId, "lfsEnv"] as const;
export const lfsRulesQueryKey = (repoId: string) => ["repo", repoId, "lfsRules"] as const;
export const lfsFilesQueryKey = (repoId: string) => ["repo", repoId, "lfsFiles"] as const;
export const lfsDetailQueryKey = (repoId: string, path: string) =>
  ["repo", repoId, "lfsDetail", path] as const;

export type LfsFileFilter =
  | "all"
  | "checkedOut"
  | "pointerOnly"
  | "missingObject"
  | "modified"
  | "deleted"
  | "invalid";

export function formatLfsBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) {
    return "Unknown";
  }
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function formatLfsSizeDelta(delta: number | null | undefined): string {
  if (delta === null || delta === undefined || !Number.isFinite(delta)) return "—";
  if (delta === 0) return "0 B";
  const sign = delta > 0 ? "+" : "-";
  return `${sign}${formatLfsBytes(Math.abs(delta))}`;
}

export function formatShortLfsOid(oid: string | null | undefined, len = 12): string {
  if (!oid) return "—";
  return oid.slice(0, len);
}

export function formatLfsSpeed(bytesPerSec: number | null | undefined): string | null {
  if (!bytesPerSec || bytesPerSec <= 0) return null;
  return `${formatLfsBytes(bytesPerSec)}/s`;
}

export function lfsStatusMeta(status: LfsFileStatus): {
  label: string;
  shortLabel: string;
  className: string;
} {
  switch (status) {
    case "checkedOut":
      return {
        label: "Checked out",
        shortLabel: "OK",
        className: "border-emerald-500/35 bg-emerald-500/12 text-emerald-300",
      };
    case "pointerOnly":
      return {
        label: "Pointer (cached)",
        shortLabel: "PTR",
        className: "border-sky-500/35 bg-sky-500/12 text-sky-300",
      };
    case "missingObject":
      return {
        label: "Missing object",
        shortLabel: "MISS",
        className: "border-amber-500/40 bg-amber-500/12 text-amber-300",
      };
    case "modified":
      return {
        label: "Modified",
        shortLabel: "MOD",
        className: "border-amber-500/45 bg-amber-500/18 text-amber-200",
      };
    case "deleted":
      return {
        label: "Deleted",
        shortLabel: "DEL",
        className: "border-rose-500/40 bg-rose-500/12 text-rose-300",
      };
    case "stagedNew":
      return {
        label: "Staged (new)",
        shortLabel: "NEW",
        className: "border-emerald-500/35 bg-emerald-500/15 text-emerald-200",
      };
    case "untrackedNew":
      return {
        label: "Untracked",
        shortLabel: "UNT",
        className: "border-slate-600 bg-slate-800/80 text-slate-300",
      };
    case "conflicted":
      return {
        label: "Conflicted",
        shortLabel: "CNF",
        className: "border-rose-500/50 bg-rose-500/20 text-rose-200",
      };
    case "invalidPointer":
      return {
        label: "Invalid pointer",
        shortLabel: "ERR",
        className: "border-rose-500/50 bg-rose-500/20 text-rose-200",
      };
    default:
      return {
        label: "Unknown",
        shortLabel: "?",
        className: "border-slate-600 bg-slate-800 text-slate-400",
      };
  }
}

export function lfsScopeLabel(scope: LfsConfigScope): string {
  switch (scope) {
    case "local":
      return "Repository local";
    case "worktree":
      return "Worktree local";
    case "global":
      return "Inherited global";
    case "system":
      return "System config";
    case "mixed":
      return "Mixed scopes";
    case "none":
      return "Not configured";
    default:
      return "Unknown scope";
  }
}

export function lfsHookStateLabel(state: LfsHookState): string {
  switch (state) {
    case "lfsManaged":
      return "Git LFS hook installed";
    case "missing":
      return "Missing pre-push hook";
    case "customHook":
      return "Custom pre-push hook detected";
    case "sharedHooksDir":
      return "Shared core.hooksPath directory";
    case "unreadable":
      return "Unreadable or symlink hook";
    case "notApplicable":
      return "Not applicable (bare repo)";
  }
}

export function lfsRuleSourceLabel(source: LfsRuleSource): string {
  switch (source) {
    case "rootGitattributes":
      return "Root .gitattributes";
    case "subdirGitattributes":
      return "Subdirectory .gitattributes";
    case "infoAttributes":
      return ".git/info/attributes";
    case "globalAttributes":
      return "Global attributes";
    case "systemAttributes":
      return "System attributes";
  }
}

export function describeLfsEnvSummary(env: LfsEnvironment | undefined): {
  label: string;
  tone: "emerald" | "amber" | "rose" | "slate" | "sky";
  title: string;
} {
  if (!env) {
    return { label: "Checking…", tone: "slate", title: "Detecting Git LFS environment" };
  }
  if (!env.installed) {
    return {
      label: env.repoUsesLfs ? "Missing LFS" : "Not installed",
      tone: env.repoUsesLfs ? "rose" : "slate",
      title: env.repoUsesLfs
        ? "This repository uses Git LFS, but git-lfs is not installed."
        : "Git LFS is optional and not installed on this machine.",
    };
  }
  if (!env.supported) {
    return {
      label: "Outdated",
      tone: "rose",
      title: `Detected Git LFS older than minimum ${env.minSupported}.`,
    };
  }
  if (!env.repoUsesLfs && !env.filterConfigured) {
    return {
      label: "Unused",
      tone: "slate",
      title: "Git LFS is installed; this repository does not use LFS yet.",
    };
  }
  if (env.configuredOk) {
    return {
      label: "Ready",
      tone: "emerald",
      title: `Git LFS ${env.major ?? "?"}.${env.minor ?? "?"}.${env.patch ?? "?"} ready.`,
    };
  }
  if (env.hookState === "customHook" || env.hookState === "sharedHooksDir") {
    return {
      label: "Manual hook",
      tone: "amber",
      title: env.hookWarning ?? "Manual hook integration required.",
    };
  }
  return {
    label: "Setup needed",
    tone: "amber",
    title: env.filterConfigured
      ? "Git LFS pre-push hook is missing."
      : "Git LFS filters are not configured for this repository.",
  };
}

export function validateTrackPatternInput(input: string, literal: boolean): string | null {
  if (!input || !input.trim()) {
    return "Enter a glob pattern (e.g. *.psd) or literal file path.";
  }
  if ([...input].some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  })) {
    return "Pattern cannot contain control characters or newlines.";
  }
  if (!literal && input.includes("\\")) {
    return "Use forward slashes '/' in glob patterns (or switch to literal filename mode).";
  }
  if (input.startsWith("/") || input.startsWith("//")) {
    return "Pattern must be repository-relative (do not start with '/').";
  }
  if (/^[a-zA-Z]:/.test(input)) {
    return "Pattern must be repository-relative, not a Windows drive path.";
  }
  for (const seg of input.split("/")) {
    if (seg === "..") {
      return "Pattern cannot contain '..' path traversal segments.";
    }
    if (seg.toLowerCase() === ".git" || seg.toLowerCase() === ".git.") {
      return "Pattern cannot reference the .git directory.";
    }
  }
  if (input.endsWith("/")) {
    return literal
      ? "Select a file path, not a directory."
      : "Use e.g. 'dir/**' instead of a trailing '/'.";
  }
  return null;
}

export function filterLfsFiles(
  files: readonly LfsFileEntry[],
  search: string,
  filter: LfsFileFilter,
): LfsFileEntry[] {
  const needle = search.trim().toLowerCase();
  return files.filter((file) => {
    if (needle && !file.path.toLowerCase().includes(needle)) {
      if (!file.oid?.toLowerCase().includes(needle)) return false;
    }
    switch (filter) {
      case "all":
        return true;
      case "checkedOut":
        return file.status === "checkedOut";
      case "pointerOnly":
        return file.status === "pointerOnly";
      case "missingObject":
        return file.status === "missingObject";
      case "modified":
        return file.status === "modified" || file.status === "stagedNew" || file.status === "untrackedNew";
      case "deleted":
        return file.status === "deleted";
      case "invalid":
        return file.status === "invalidPointer" || file.status === "conflicted";
    }
  });
}

export function redactLfsDiagnostic(text: string): string {
  return redactSensitiveText(text);
}

export function isLfsActionTokenValid(
  tokenRepoId: string,
  tokenSeq: number,
  currentRepoId: string,
  currentSeq: number,
): boolean {
  return tokenRepoId === currentRepoId && tokenSeq === currentSeq;
}
