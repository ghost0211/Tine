import { proxyModeLabel, redactSensitiveText } from "@/lib/proxyModel";
import type {
  SubmoduleBatchResult,
  SubmoduleEntry,
  SubmoduleProxyInfo,
  SubmoduleStateFlags,
} from "@/lib/types";

export type SubmoduleBadgeTone =
  | "emerald"
  | "sky"
  | "amber"
  | "rose"
  | "slate";

export interface SubmoduleStatusBadge {
  key: keyof SubmoduleStateFlags;
  label: string;
  tone: SubmoduleBadgeTone;
}

/**
 * Returns every active status badge for a submodule without collapsing
 * combined states (e.g. commit drift + modified + untracked all stay visible).
 */
export function buildSubmoduleStatusBadges(
  flags: SubmoduleStateFlags,
): SubmoduleStatusBadge[] {
  const badges: SubmoduleStatusBadge[] = [];
  if (flags.conflicted) {
    badges.push({ key: "conflicted", label: "Conflict", tone: "rose" });
  }
  if (flags.unavailable) {
    badges.push({ key: "unavailable", label: "Unavailable", tone: "rose" });
  }
  if (flags.invalidConfiguration) {
    badges.push({
      key: "invalidConfiguration",
      label: "Invalid config",
      tone: "rose",
    });
  }
  if (flags.missing) {
    badges.push({ key: "missing", label: "Missing", tone: "rose" });
  }
  if (flags.uninitialized) {
    badges.push({
      key: "uninitialized",
      label: "Uninitialized",
      tone: "slate",
    });
  } else if (flags.initialized && !flags.clean && !flags.missing && !flags.unavailable) {
    badges.push({ key: "initialized", label: "Initialized", tone: "sky" });
  }
  if (flags.commitChanged) {
    badges.push({
      key: "commitChanged",
      label: "Commit changed",
      tone: "amber",
    });
  }
  if (flags.modified) {
    badges.push({ key: "modified", label: "Modified", tone: "amber" });
  }
  if (flags.untracked) {
    badges.push({ key: "untracked", label: "Untracked", tone: "amber" });
  }
  if (flags.clean) {
    badges.push({ key: "clean", label: "Clean", tone: "emerald" });
  }
  return badges;
}

/** Primary display SHA shown in compact sidebar rows (actual HEAD, falling back to index/HEAD gitlink). */
export function submoduleDisplaySha(entry: Pick<SubmoduleEntry, "actualHeadOid" | "indexOid" | "headOid">): string | null {
  const oid = entry.actualHeadOid ?? entry.indexOid ?? entry.headOid;
  return oid ? oid.slice(0, 7) : null;
}

/** Returns short SHA or a clear placeholder when absent. */
export function formatSubmoduleOid(oid: string | null | undefined): string {
  if (!oid) return "None";
  return oid.slice(0, 7);
}

/** Redacts any sensitive URL tokens before presenting submodule URLs. */
export function redactSubmoduleUrl(url: string | null | undefined): string {
  if (!url) return "";
  const trimmed = url.trim();
  if (!trimmed) return "";
  // Preserve SSH username (git@host:path), redact user:pass@ and query strings.
  const schemeIdx = trimmed.indexOf("://");
  if (schemeIdx > 0) {
    const scheme = trimmed.slice(0, schemeIdx).toLowerCase();
    const base = trimmed.split(/[?#]/, 1)[0];
    const hasTail = base.length !== trimmed.length;
    if (scheme === "ssh" || scheme === "git+ssh") {
      const rest = base.slice(schemeIdx + 3);
      const slashIdx = rest.indexOf("/");
      const authority = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
      const tail = slashIdx >= 0 ? rest.slice(slashIdx) : "";
      const atIdx = authority.lastIndexOf("@");
      const cleanAuthority =
        atIdx >= 0 && authority.slice(0, atIdx).includes(":")
          ? `***${authority.slice(atIdx)}`
          : authority;
      return `${scheme}://${cleanAuthority}${tail}${hasTail ? "?…" : ""}`;
    }
    return redactSensitiveText(trimmed);
  }
  // SCP-like SSH syntax (`git@host:org/repo.git`)
  const colonIdx = trimmed.indexOf(":");
  if (
    colonIdx > 0 &&
    !trimmed.slice(0, colonIdx).includes("/") &&
    !trimmed.slice(0, colonIdx).includes("\\")
  ) {
    const before = trimmed.slice(0, colonIdx);
    const after = trimmed.slice(colonIdx + 1);
    const atIdx = before.lastIndexOf("@");
    if (atIdx >= 0 && before.slice(0, atIdx).includes(":")) {
      return `***${before.slice(atIdx)}:${after}`;
    }
    return trimmed;
  }
  return redactSensitiveText(trimmed);
}

/** Human-readable description of the effective proxy policy and where it came from. */
export function formatSubmoduleProxySummary(proxy: SubmoduleProxyInfo): {
  label: string;
  sourceLabel: string;
  tone: SubmoduleBadgeTone;
  detail: string;
} {
  if (proxy.invalidReason) {
    return {
      label: "Invalid proxy (blocked)",
      sourceLabel:
        proxy.source === "submoduleOverride"
          ? "Submodule override"
          : "Inherited from parent",
      tone: "rose",
      detail: redactSensitiveText(proxy.invalidReason),
    };
  }
  const modeLabel = proxyModeLabel(proxy.mode);
  const sourceLabel =
    proxy.source === "submoduleOverride"
      ? "Submodule override"
      : proxy.source === "inheritedParent"
        ? "Inherited from parent"
        : "Follow system / Git config";
  const tone: SubmoduleBadgeTone =
    proxy.mode === "custom"
      ? "sky"
      : proxy.mode === "disabled"
        ? "amber"
        : "slate";
  const detail =
    proxy.mode === "custom" && proxy.urlDisplay
      ? `${modeLabel} (${redactSensitiveText(proxy.urlDisplay)})`
      : modeLabel;
  return { label: modeLabel, sourceLabel, tone, detail };
}

export interface AddSubmoduleFormValues {
  url: string;
  path: string;
  name: string;
  branch: string;
}

export interface AddSubmoduleValidationErrors {
  url?: string;
  path?: string;
  name?: string;
  branch?: string;
}

function hasControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Validates Add Submodule inputs before sending to Rust (backend re-validates independently). */
export function validateAddSubmoduleForm(
  values: AddSubmoduleFormValues,
  existingPaths: readonly string[] = [],
  existingNames: readonly string[] = [],
): AddSubmoduleValidationErrors {
  const errors: AddSubmoduleValidationErrors = {};
  const url = values.url.trim();
  const path = values.path.trim();
  const name = values.name.trim();
  const branch = values.branch.trim();

  if (!url) {
    errors.url = "Enter a repository URL.";
  } else if (url.length > 2048) {
    errors.url = "Repository URL is too long.";
  } else if (hasControlChars(url) || /\s/.test(url)) {
    errors.url = "URL cannot contain whitespace or control characters.";
  } else if (/[?#]/.test(url)) {
    errors.url = "Remove query parameters and fragments before saving a URL in .gitmodules.";
  } else if (url.startsWith("-")) {
    errors.url = "URL cannot start with '-'.";
  } else if (/^[a-zA-Z0-9+_-]+::/.test(url)) {
    errors.url = "Unsupported or unsafe Git remote helper URL.";
  } else if (url.includes("://")) {
    const scheme = url.slice(0, url.indexOf("://")).toLowerCase();
    const rest = url.slice(url.indexOf("://") + 3);
    const authority = rest.split(/[/?#]/, 1)[0];
    if (!["http", "https", "ssh", "git+ssh", "git", "file"].includes(scheme)) {
      errors.url = `Unsupported URL scheme: ${scheme}://`;
    } else if (!rest || ((scheme === "http" || scheme === "https") && !authority)) {
      errors.url = "Repository URL is missing a host or path.";
    } else if ((scheme === "http" || scheme === "https") && authority.includes("@")) {
      errors.url =
        "Embedded credentials in HTTP/HTTPS URLs are not allowed. Use Git Credential Manager or SSH.";
    } else if (
      (scheme === "ssh" || scheme === "git+ssh") &&
      authority.includes("@") &&
      authority.slice(0, authority.lastIndexOf("@")).includes(":")
    ) {
      errors.url = "Embedded passwords in SSH URLs are not allowed. Use SSH keys instead.";
    } else if ((scheme === "http" || scheme === "https") && rest.includes("\\")) {
      errors.url = "Repository URL cannot contain backslashes.";
    }
  } else {
    const isScpSsh =
      /^[^/\\:]+:[^/\\]/.test(url) && !/^[a-zA-Z]:[\\/]/.test(url);
    const isRelOrLocal =
      url.startsWith("./") ||
      url.startsWith("../") ||
      url.startsWith("/") ||
      /^[a-zA-Z]:[\\/]/.test(url) ||
      url.startsWith("\\\\");
    if (isScpSsh) {
      const before = url.slice(0, url.indexOf(":"));
      const at = before.lastIndexOf("@");
      if (at >= 0 && before.slice(0, at).includes(":")) {
        errors.url = "Embedded passwords in SSH URLs are not allowed.";
      }
    } else if (!isRelOrLocal) {
      errors.url =
        "Enter an HTTP(S), SSH (git@host:path), git://, file://, relative (./ or ../), or local URL.";
    }
  }

  if (!path) {
    errors.path = "Enter a repository-relative destination path.";
  } else if (path.length > 2048 || hasControlChars(path)) {
    errors.path = "Invalid submodule path.";
  } else if (
    path.startsWith("/") ||
    path.startsWith("\\") ||
    /^[a-zA-Z]:/.test(path)
  ) {
    errors.path = "Path must be relative to the parent repository root.";
  } else if (path.includes("\\")) {
    errors.path = "Use forward slashes ('/') in submodule paths.";
  } else if (path.endsWith("/") || path.includes("//")) {
    errors.path = "Path cannot end with '/' or contain empty segments.";
  } else {
    const segments = path.split("/");
    if (segments.some((s) => s === "" || s === "." || s === "..")) {
      errors.path = "Path cannot contain '.', '..', or empty segments.";
    } else if (segments.some((s) => ["", ".git", "git~1"].includes(s.replace(/[. ]+$/, "").toLowerCase()))) {
      errors.path = "Path cannot reference a .git directory.";
    } else if (segments.some((s) => s.includes(":"))) {
      errors.path = "Path segments cannot contain ':'.";
    } else if (existingPaths.includes(path)) {
      errors.path = "A submodule already exists at this path.";
    }
  }

  if (name) {
    if (name.length > 2048 || hasControlChars(name) || name.includes("=") || name.includes("\\")) {
      errors.name = "Module name contains disallowed characters.";
    } else if (name.startsWith("/") || name.endsWith("/") || name.includes("//") || name.includes(":")) {
      errors.name = "Module name cannot start/end with '/', contain '//', or contain ':'.";
    } else if (
      name
        .split("/")
        .some((s) => !s || s === "." || s === ".." || ["", ".git", "git~1"].includes(s.replace(/[. ]+$/, "").toLowerCase()))
    ) {
      errors.name = "Module name cannot contain '.', '..', or '.git' segments.";
    } else if (existingNames.includes(name)) {
      errors.name = "A submodule with this name is already declared.";
    }
  }

  if (branch) {
    if (branch === ".") {
      errors.branch = "Enter a concrete branch name when adding a submodule.";
    } else if (
      branch.length > 256 ||
      hasControlChars(branch) ||
      /\s/.test(branch) ||
      branch.startsWith("-") ||
      branch.includes("..") ||
      branch.startsWith("/") ||
      branch.endsWith("/") ||
      /[~^:?*[\\]/.test(branch)
    ) {
      errors.branch = "Enter a valid Git branch name.";
    }
  }

  return errors;
}

/** Derives a clean default relative path suggestion from a Git repository URL. */
export function suggestPathFromUrl(rawUrl: string): string {
  const cleaned = rawUrl.trim().split(/[?#]/, 1)[0].replace(/\/+$/, "");
  if (!cleaned) return "";
  const last = cleaned.split(/[/:]/).filter(Boolean).pop() ?? "";
  return last.replace(/\.git$/i, "");
}

/** Classifies a batch result banner tone without hiding partial failures or cancellations. */
export function summarizeBatchOutcome(result: SubmoduleBatchResult): {
  tone: "success" | "warning" | "error";
  headline: string;
} {
  if (result.items.length === 0) {
    return { tone: "warning", headline: "No submodules matched the operation." };
  }
  if (result.allSucceeded && result.failed === 0 && result.cancelled === 0) {
    return {
      tone: result.skipped > 0 ? "warning" : "success",
      headline:
        result.skipped > 0
          ? `${result.succeeded} succeeded · ${result.skipped} skipped`
          : `All ${result.succeeded} submodule(s) succeeded`,
    };
  }
  if (result.succeeded === 0 && result.failed > 0) {
    return { tone: "error", headline: `Failed: ${result.summary}` };
  }
  return { tone: "warning", headline: `Partial result: ${result.summary}` };
}

/** Returns true when a submodule tab path matches or lies inside a parent submodule target path. */
export function isPathWithinSubmodule(
  openRepoPath: string,
  targetPath: string,
): boolean {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const a = norm(openRepoPath);
  const b = norm(targetPath);
  if (!a || !b) return false;
  return a === b || a.startsWith(`${b}/`);
}

/** Checks if a submodule's `openInTab` action should be enabled. */
export function canOpenSubmoduleInTab(entry: SubmoduleEntry): boolean {
  return entry.actions.openInTab.enabled && Boolean(entry.absolutePath);
}

/** Query key helpers keeping submodule caches isolated per repository. */
export function submodulesQueryKey(repoId: string, parentChain: readonly string[] = []) {
  return parentChain.length === 0
    ? (["repo", repoId, "submodules"] as const)
    : (["repo", repoId, "submodules", "nested", ...parentChain] as const);
}

export function submoduleDetailQueryKey(
  repoId: string,
  path: string,
  parentChain: readonly string[] = [],
) {
  return ["repo", repoId, "submoduleDetail", parentChain.join("/"), path] as const;
}

/** Safely discards stale async UI updates when repoId or sequence changed. */
export function isFreshSubmoduleToken(
  token: { repoId: string; seq: number },
  current: { repoId: string | null; seq: number },
): boolean {
  return token.repoId === current.repoId && token.seq === current.seq;
}
