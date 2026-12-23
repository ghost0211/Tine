import type {
  NetworkErrorKind,
  ProxyConfig,
  ProxyMode,
  RemoteTransport,
} from "@/lib/types";

export const MAX_PROXY_URL_LEN = 2048;

export const DEFAULT_PROXY_CONFIG: ProxyConfig = {
  mode: "followSystem",
};

export function createProxyConfig(mode: ProxyMode, customUrl?: string | null): ProxyConfig {
  if (mode === "custom") {
    return { mode: "custom", url: customUrl ?? "" };
  }
  return { mode };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Redacts URL userinfo, query/fragment values, auth headers, and Bearer/Basic tokens. */
export function redactSensitiveText(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const cr = line.endsWith("\r") ? "\r" : "";
      const body = cr ? line.slice(0, -1) : line;
      const headerMatch = body.match(/((?:proxy-)?authorization\s*:)(.*)$/i);
      if (headerMatch && headerMatch.index !== undefined) {
        const prefix = body.slice(0, headerMatch.index + headerMatch[1].length);
        return headerMatch[2].trim() ? `${prefix} ***${cr}` : `${body}${cr}`;
      }
      const redactedUrls = body.replace(
        /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^'"\s)>,;]+)/g,
        (_full, scheme: string, rest: string) => {
          const queryIdx = rest.search(/[?#]/);
          const hasQuery = queryIdx >= 0;
          const beforeQuery = hasQuery ? rest.slice(0, queryIdx) : rest;
          const slashIdx = beforeQuery.indexOf("/");
          const authority = slashIdx >= 0 ? beforeQuery.slice(0, slashIdx) : beforeQuery;
          const atIdx = authority.lastIndexOf("@");
          const sanitized =
            atIdx >= 0 ? `***@${beforeQuery.slice(atIdx + 1)}` : beforeQuery;
          return `${scheme}${sanitized}${hasQuery ? "?…" : ""}`;
        },
      );
      return (
        redactedUrls
          .replace(/\b(Bearer)\s+([^\s'",;)]+)/gi, (full, scheme: string, tok: string) =>
            tok === "***" ? full : `${scheme} ***`,
          )
          .replace(/\b(Basic)\s+([^\s'",;)]+)/gi, (full, scheme: string, tok: string) =>
            /[=./+_0-9]/.test(tok) || (tok.length >= 12 && !/^[a-z]+$/.test(tok))
              ? `${scheme} ***`
              : full,
          ) + cr
      );
    })
    .join("\n");
}

function hasDisallowedControlOrWhitespace(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (
      code <= 0x20 ||
      code === 0x7f ||
      (code >= 0x80 && code <= 0x9f) ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return /\s/.test(raw);
}

function isValidIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith("0")) return false;
    const value = Number(part);
    return value >= 0 && value <= 255;
  });
}

function isValidIpv6(addr: string): boolean {
  if (!addr || !addr.includes(":")) return false;
  if (!/^[0-9a-fA-F:.]+$/.test(addr)) return false;
  // Delegate canonical IPv6 parsing to the runtime URL parser with brackets.
  try {
    const parsed = new URL(`http://[${addr}]/`);
    return parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]");
  } catch {
    return false;
  }
}

function isValidHostname(host: string): boolean {
  if (!host || host.length > 253) return false;
  if (/^[\d.]+$/.test(host)) {
    return isValidIpv4(host);
  }
  if (host.startsWith(".") || host.endsWith(".") || host.includes("..")) {
    return false;
  }
  return host.split(".").every((label) => {
    if (label.length < 1 || label.length > 63) return false;
    return /^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(label);
  });
}

export type ProxyUrlValidation =
  | { valid: true; normalized: string }
  | { valid: false; error: string };

/**
 * Validates and normalizes a custom HTTP/HTTPS proxy URL.
 * Mirrors backend rules and never echoes raw input back in error messages.
 */
export function validateProxyUrl(raw: string): ProxyUrlValidation {
  if (!raw) {
    return {
      valid: false,
      error: "Enter an HTTP or HTTPS proxy URL, for example http://127.0.0.1:7890.",
    };
  }
  if (raw.length > MAX_PROXY_URL_LEN) {
    return {
      valid: false,
      error: "Proxy URL is too long (maximum 2048 characters).",
    };
  }
  if (hasDisallowedControlOrWhitespace(raw)) {
    return {
      valid: false,
      error: "Proxy URL cannot contain whitespace or control characters.",
    };
  }
  if (raw.startsWith("-")) {
    return {
      valid: false,
      error: "Proxy URL cannot start with '-'. Use http:// or https://.",
    };
  }
  if (raw.includes("\\")) {
    return {
      valid: false,
      error: "Proxy URL cannot contain backslashes.",
    };
  }
  const schemeSep = raw.indexOf("://");
  if (schemeSep < 0) {
    return {
      valid: false,
      error: "Proxy URL must start with http:// or https:// (for example http://127.0.0.1:7890).",
    };
  }
  const scheme = raw.slice(0, schemeSep).toLowerCase();
  if (scheme !== "http" && scheme !== "https") {
    return {
      valid: false,
      error: "Only http:// and https:// proxy URLs are supported. SOCKS and PAC proxies are not supported.",
    };
  }
  const rest = raw.slice(schemeSep + 3);
  if (!rest) {
    return {
      valid: false,
      error: "Proxy URL is missing a host name or IP address.",
    };
  }
  if (rest.includes("?") || rest.includes("#")) {
    return {
      valid: false,
      error: "Proxy URL cannot contain query parameters or fragments.",
    };
  }
  const slashIdx = rest.indexOf("/");
  const authority = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
  const pathTail = slashIdx >= 0 ? rest.slice(slashIdx + 1) : "";
  if (pathTail.length > 0) {
    return {
      valid: false,
      error: "Proxy URL cannot contain a path. Use only scheme, host, and optional port.",
    };
  }
  if (!authority) {
    return {
      valid: false,
      error: "Proxy URL is missing a host name or IP address.",
    };
  }
  if (authority.includes("@")) {
    return {
      valid: false,
      error:
        "Proxy URLs with embedded usernames or passwords are not supported. Use a credential-less local forwarding proxy (for example, for enterprise NTLM environments) instead.",
    };
  }
  if (authority.includes("%")) {
    return {
      valid: false,
      error: "Proxy URL cannot contain percent-encoded characters in the host or port.",
    };
  }
  if (!/^[\x21-\x7E]+$/.test(authority)) {
    return {
      valid: false,
      error: "Proxy URL host must use ASCII characters (use Punycode for internationalized domains).",
    };
  }

  let host: string;
  let isIpv6 = false;
  let portStr: string | null = null;
  if (authority.startsWith("[")) {
    const closeIdx = authority.indexOf("]");
    if (closeIdx < 0) {
      return {
        valid: false,
        error: "IPv6 proxy address must be enclosed in brackets, for example http://[::1]:7890.",
      };
    }
    const addr = authority.slice(1, closeIdx);
    if (!isValidIpv6(addr)) {
      return {
        valid: false,
        error: "Invalid IPv6 address in proxy URL (example: http://[::1]:7890).",
      };
    }
    const afterClose = authority.slice(closeIdx + 1);
    if (afterClose.length > 0) {
      if (!afterClose.startsWith(":")) {
        return {
          valid: false,
          error: "Invalid characters after IPv6 address in proxy URL.",
        };
      }
      portStr = afterClose.slice(1);
    }
    const parsedHost = new URL(`http://[${addr}]/`).hostname;
    host = parsedHost.slice(1, -1);
    isIpv6 = true;
  } else if (authority.includes("[") || authority.includes("]")) {
    return {
      valid: false,
      error: "Invalid bracket syntax in proxy URL. Use http://[::1]:7890 for IPv6 addresses.",
    };
  } else {
    const colonIdx = authority.indexOf(":");
    if (colonIdx >= 0) {
      const restAfterColon = authority.slice(colonIdx + 1);
      if (restAfterColon.includes(":")) {
        return {
          valid: false,
          error: "IPv6 proxy addresses must be enclosed in brackets, for example http://[::1]:7890.",
        };
      }
      host = authority.slice(0, colonIdx).toLowerCase();
      portStr = restAfterColon;
    } else {
      host = authority.toLowerCase();
    }
  }

  if (!isIpv6 && !isValidHostname(host)) {
    return {
      valid: false,
      error: "Invalid hostname or IPv4 address in proxy URL.",
    };
  }

  let normalizedPort: number | null = null;
  if (portStr !== null) {
    if (!portStr) {
      return {
        valid: false,
        error: "Proxy URL port cannot be empty after ':'.",
      };
    }
    if (!/^\d+$/.test(portStr)) {
      return {
        valid: false,
        error: "Proxy URL port must contain digits only (1-65535).",
      };
    }
    const parsed = Number(portStr);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      return {
        valid: false,
        error: "Proxy URL port must be between 1 and 65535.",
      };
    }
    normalizedPort = parsed;
  }

  const hostFormatted = isIpv6 ? `[${host}]` : host;
  const normalized =
    normalizedPort !== null
      ? `${scheme}://${hostFormatted}:${normalizedPort}`
      : `${scheme}://${hostFormatted}`;
  return { valid: true, normalized };
}

export function validateProxyConfig(
  config: ProxyConfig,
): { valid: true; normalized: ProxyConfig } | { valid: false; error: string } {
  if (config.mode === "followSystem") {
    return { valid: true, normalized: { mode: "followSystem" } };
  }
  if (config.mode === "disabled") {
    return { valid: true, normalized: { mode: "disabled" } };
  }
  const urlResult = validateProxyUrl(config.url ?? "");
  if (!urlResult.valid) return urlResult;
  return {
    valid: true,
    normalized: { mode: "custom", url: urlResult.normalized },
  };
}

export function parseProxyConfig(raw: unknown): {
  proxy: ProxyConfig;
  invalidMessage: string | null;
} {
  if (raw === undefined || raw === null) {
    return { proxy: { mode: "followSystem" }, invalidMessage: null };
  }
  if (!isRecord(raw)) {
    return {
      proxy: { mode: "followSystem" },
      invalidMessage: "Saved proxy configuration must be an object.",
    };
  }
  const mode = raw.mode;
  if (mode !== "followSystem" && mode !== "disabled" && mode !== "custom") {
    const safeMode =
      typeof mode === "string" ? redactSensitiveText(mode).slice(0, 64) : String(mode);
    return {
      proxy: { mode: "followSystem" },
      invalidMessage:
        typeof mode === "string"
          ? `Saved proxy mode "${safeMode}" is not supported by this version of Tine.`
          : "Saved proxy configuration is missing a supported mode.",
    };
  }
  if (mode === "custom") {
    if (typeof raw.url !== "string") {
      return {
        proxy: { mode: "followSystem" },
        invalidMessage: "Saved custom proxy URL is missing or invalid.",
      };
    }
    const validation = validateProxyUrl(raw.url);
    if (!validation.valid) {
      return {
        proxy: { mode: "followSystem" },
        invalidMessage: validation.error,
      };
    }
    return {
      proxy: { mode: "custom", url: validation.normalized },
      invalidMessage: null,
    };
  }
  return { proxy: { mode }, invalidMessage: null };
}

export function proxyConfigsEqual(a: ProxyConfig, b: ProxyConfig): boolean {
  if (a.mode !== b.mode) return false;
  if (a.mode !== "custom") return true;
  return (a.url ?? "") === (b.url ?? "");
}

export function classifyRemoteTransport(url: string): RemoteTransport {
  const trimmed = url.trim();
  if (!trimmed) return "other";
  const schemeSep = trimmed.indexOf("://");
  if (schemeSep >= 0) {
    const scheme = trimmed.slice(0, schemeSep).toLowerCase();
    if (scheme === "http") return "http";
    if (scheme === "https") return "https";
    if (scheme === "ssh" || scheme === "git+ssh") return "ssh";
    if (scheme === "git") return "git";
    if (scheme === "file") return "file";
    return "other";
  }
  if (
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith("\\\\") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith(".\\") ||
    trimmed.startsWith("..\\") ||
    trimmed.startsWith("~")
  ) {
    return "local";
  }
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0 && colonIdx < trimmed.length - 1) {
    const before = trimmed.slice(0, colonIdx);
    if (!before.includes("/") && !before.includes("\\")) {
      return "ssh";
    }
  }
  return "local";
}

export function isHttpRemote(url: string): boolean {
  const transport = classifyRemoteTransport(url);
  return transport === "http" || transport === "https";
}

export function remoteTransportLabel(transport: RemoteTransport): string {
  switch (transport) {
    case "http":
      return "HTTP";
    case "https":
      return "HTTPS";
    case "ssh":
      return "SSH";
    case "git":
      return "git://";
    case "file":
      return "file://";
    case "local":
      return "local path";
    default:
      return "non-HTTP";
  }
}

export function proxyModeLabel(mode: ProxyMode): string {
  switch (mode) {
    case "followSystem":
      return "Follow system / Git";
    case "disabled":
      return "Direct (no proxy)";
    case "custom":
      return "Custom HTTP(S) proxy";
  }
}

export function proxyBadgeInfo(rawProxy: unknown): {
  label: string;
  shortLabel: string;
  tone: "neutral" | "amber" | "sky" | "rose";
  title: string;
} {
  const { proxy, invalidMessage } = parseProxyConfig(rawProxy);
  if (invalidMessage) {
    return {
      label: "Proxy invalid",
      shortLabel: "Proxy !",
      tone: "rose",
      title: `Invalid or unsupported saved proxy setting: ${invalidMessage}`,
    };
  }
  if (proxy.mode === "disabled") {
    return {
      label: "Direct",
      shortLabel: "Direct",
      tone: "amber",
      title: "HTTP/HTTPS proxy disabled (direct connection). Click to configure.",
    };
  }
  if (proxy.mode === "custom") {
    const safeUrl = redactSensitiveText(proxy.url ?? "");
    return {
      label: `Proxy · ${safeUrl}`,
      shortLabel: "Proxy",
      tone: "sky",
      title: `Using custom HTTP/HTTPS proxy: ${safeUrl}. Click to configure.`,
    };
  }
  return {
    label: "System proxy",
    shortLabel: "Net",
    tone: "neutral",
    title: "Following system and Git proxy configuration. Click to configure.",
  };
}

export function networkErrorKindLabel(kind: NetworkErrorKind): string {
  switch (kind) {
    case "invalidProxyUrl":
      return "Invalid proxy URL";
    case "proxyConnectionFailed":
      return "Proxy connection failed";
    case "proxyAuthFailed":
      return "Proxy auth failed (407)";
    case "dnsResolutionFailed":
      return "DNS failure";
    case "timeout":
      return "Timed out";
    case "tlsError":
      return "TLS / certificate error";
    case "authFailed":
      return "Remote auth failed";
    case "permissionDenied":
      return "Permission denied (403)";
    case "repositoryNotFound":
      return "Repository not found";
    case "cancelled":
      return "Cancelled";
    default:
      return "Connection failed";
  }
}
