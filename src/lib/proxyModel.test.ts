import { describe, expect, it } from "vitest";
import {
  classifyRemoteTransport,
  isHttpRemote,
  networkErrorKindLabel,
  parseProxyConfig,
  proxyBadgeInfo,
  proxyConfigsEqual,
  proxyModeLabel,
  redactSensitiveText,
  validateProxyConfig,
  validateProxyUrl,
} from "./proxyModel";

describe("validateProxyUrl", () => {
  it("accepts IPv4, localhost, hostname, IPv6 and optional ports", () => {
    expect(validateProxyUrl("http://127.0.0.1:7890")).toEqual({
      valid: true,
      normalized: "http://127.0.0.1:7890",
    });
    expect(validateProxyUrl("HTTP://Localhost:3128/")).toEqual({
      valid: true,
      normalized: "http://localhost:3128",
    });
    expect(validateProxyUrl("https://proxy.example.com:8443")).toEqual({
      valid: true,
      normalized: "https://proxy.example.com:8443",
    });
    expect(validateProxyUrl("http://[::1]:7890")).toEqual({
      valid: true,
      normalized: "http://[::1]:7890",
    });
    expect(validateProxyUrl("https://proxy.example.com")).toEqual({
      valid: true,
      normalized: "https://proxy.example.com",
    });
  });

  it("rejects invalid schemes, ports, credentials, paths, query, control chars and injection", () => {
    const cases = [
      "",
      "127.0.0.1:7890",
      "socks5://127.0.0.1:1080",
      "ftp://proxy.example.com:21",
      "pac://corp.local/proxy.pac",
      "http://alice:supersecret@127.0.0.1:7890",
      "https://tok@proxy.example.com:8443",
      "http://127.0.0.1:0",
      "http://127.0.0.1:65536",
      "http://127.0.0.1:abc",
      "http://127.0.0.1:",
      "http://999.0.0.1:7890",
      "http://01.2.3.4:7890",
      "http://::1:7890",
      "http://[::1",
      "http://127.0.0.1:7890/sub",
      "http://127.0.0.1:7890?a=b",
      "http://127.0.0.1:7890#frag",
      "http://127.0.0.1:7890\n",
      "http://127.0.0.1:7890\r\n",
      " http://127.0.0.1:7890",
      "http://127.0.0.1:7890;id",
      "http://127.0.0.1:7890\\evil",
      "http://proxy%40host:7890",
      "-c http.proxy=http://127.0.0.1:7890",
      "http://例え.jp:7890",
    ];
    for (const raw of cases) {
      const result = validateProxyUrl(raw);
      expect(result.valid, `expected ${JSON.stringify(raw)} to fail`).toBe(false);
      if (!result.valid) {
        expect(result.error).not.toContain("supersecret");
        expect(result.error).not.toContain("tok@");
      }
    }
  });
});

describe("proxy config parsing, transport, and badges", () => {
  it("parses valid configs and flags unsupported/future configs without dropping them", () => {
    expect(parseProxyConfig(undefined)).toEqual({
      proxy: { mode: "followSystem" },
      invalidMessage: null,
    });
    expect(parseProxyConfig({ mode: "disabled" })).toEqual({
      proxy: { mode: "disabled" },
      invalidMessage: null,
    });
    expect(
      parseProxyConfig({ mode: "custom", url: "http://127.0.0.1:7890/" }),
    ).toEqual({
      proxy: { mode: "custom", url: "http://127.0.0.1:7890" },
      invalidMessage: null,
    });

    const future = parseProxyConfig({ mode: "future-http-proxy", url: "http://127.0.0.1:8080" });
    expect(future.invalidMessage).toContain("future-http-proxy");

    const cred = parseProxyConfig({ mode: "custom", url: "http://u:mysecret@127.0.0.1:7890" });
    expect(cred.invalidMessage).not.toBeNull();
    expect(cred.invalidMessage).not.toContain("mysecret");
  });

  it("validates full configs and compares equality", () => {
    expect(validateProxyConfig({ mode: "followSystem" })).toEqual({
      valid: true,
      normalized: { mode: "followSystem" },
    });
    expect(validateProxyConfig({ mode: "disabled" })).toEqual({
      valid: true,
      normalized: { mode: "disabled" },
    });
    expect(
      validateProxyConfig({ mode: "custom", url: "http://localhost:3128" }),
    ).toEqual({
      valid: true,
      normalized: { mode: "custom", url: "http://localhost:3128" },
    });
    expect(proxyConfigsEqual({ mode: "disabled" }, { mode: "disabled" })).toBe(true);
    expect(
      proxyConfigsEqual(
        { mode: "custom", url: "http://127.0.0.1:7890" },
        { mode: "custom", url: "http://127.0.0.1:3128" },
      ),
    ).toBe(false);
  });

  it("classifies HTTP(S), SSH, git, file and local remotes accurately", () => {
    expect(classifyRemoteTransport("http://tfs.local/repo.git")).toBe("http");
    expect(classifyRemoteTransport("https://github.com/a/b.git")).toBe("https");
    expect(classifyRemoteTransport("ssh://git@github.com/a/b.git")).toBe("ssh");
    expect(classifyRemoteTransport("git@github.com:a/b.git")).toBe("ssh");
    expect(classifyRemoteTransport("git://example.com/a.git")).toBe("git");
    expect(classifyRemoteTransport("file:///tmp/repo.git")).toBe("file");
    expect(classifyRemoteTransport("/tmp/repo.git")).toBe("local");
    expect(classifyRemoteTransport("C:\\repos\\app")).toBe("local");
    expect(isHttpRemote("https://example.com/repo.git")).toBe(true);
    expect(isHttpRemote("git@github.com:a/b.git")).toBe(false);
  });

  it("produces safe badge labels and redacts secrets", () => {
    expect(proxyBadgeInfo(undefined).shortLabel).toBe("Net");
    expect(proxyBadgeInfo({ mode: "disabled" }).tone).toBe("amber");
    expect(proxyBadgeInfo({ mode: "custom", url: "http://127.0.0.1:7890" }).tone).toBe("sky");
    expect(proxyBadgeInfo({ mode: "future" }).tone).toBe("rose");
    expect(proxyModeLabel("followSystem")).toContain("Follow");
    expect(networkErrorKindLabel("proxyAuthFailed")).toContain("407");

    const redacted = redactSensitiveText(
      "fatal: unable to access 'https://alice:pw123@host/r.git?token=xyz' via http://u:p@127.0.0.1:7890\nProxy-Authorization: NTLM ABCD1234\nBearer my.jwt.token",
    );
    expect(redacted).not.toContain("pw123");
    expect(redacted).not.toContain("xyz");
    expect(redacted).not.toContain("u:p@");
    expect(redacted).not.toContain("ABCD1234");
    expect(redacted).not.toContain("my.jwt.token");
    expect(redacted).toContain("Proxy-Authorization: ***");
  });
});

it("redacts mixed diagnostics including punctuation in URL credentials", () => {
  for (const diagnostic of [
    "https://user:TOPSECRET@host/repo Authorization: Bearer more",
    "fatal: unable to access 'https://a:TOPSECRET;other@host/repo'",
    "http://a:TOPSECRET,foo@proxy:8080",
    "http://a:TOPSECRET)pass@proxy:8080",
    "https://example/repo?token=one;TOPSECRET",
    "proxy-authorization : NTLM TOPSECRET",
    "Bearer  TOPSECRET",
    "Bad proxy 'u:TOPSECRET@proxy:8080'",
    "https://a:x@host,https://b:TOPSECRET@host/b.git",
    "https://a:x@host/a.git,https://b:TOPSECRET@host/b.git",
  ]) {
    expect(redactSensitiveText(diagnostic)).not.toContain("TOPSECRET");
  }
});
