const ALLOWED_PROXY_PROTOCOLS = new Set(["http:", "https:", "socks5:", "socks5h:"]);
const BLOCKED_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
  "0.0.0.0",
]);

export function validateProxyUrl(
  raw: string
): { ok: true; url: string; parsed: URL } | { ok: false; error: string } {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return { ok: false, error: "Proxy URL is empty." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: "Invalid proxy URL. Expected http://user:pass@host:port or socks5://host:port.",
    };
  }
  if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
    return {
      ok: false,
      error: `Unsupported proxy protocol '${parsed.protocol}'. Use http://, https://, or socks5://.`,
    };
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || BLOCKED_HOSTS.has(host) || /^169\.254\./.test(host)) {
    return { ok: false, error: "Target proxy host is not permitted." };
  }
  return { ok: true, url: trimmed, parsed };
}

export function maskProxyUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const auth = u.username || u.password ? "***@" : "";
    const port = u.port ? `:${u.port}` : "";
    return `${u.protocol}//${auth}${u.hostname}${port}`;
  } catch {
    return "(invalid proxy)";
  }
}

export function validateDelayBounds(
  minVal: unknown,
  maxVal: unknown
): { ok: true } | { ok: false; error: string } {
  if (minVal === undefined || minVal === null || minVal === "") return { ok: true };
  if (maxVal === undefined || maxVal === null || maxVal === "") return { ok: true };
  const lo = Number(minVal);
  const hi = Number(maxVal);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    return { ok: false, error: "Request delays must be finite numbers." };
  }
  if (lo < 0 || hi <= 0) {
    return { ok: false, error: "Request delay max must be greater than 0." };
  }
  if (hi < lo) {
    return {
      ok: false,
      error: `Request delay max (${hi}s) must be greater than or equal to min (${lo}s).`,
    };
  }
  return { ok: true };
}
