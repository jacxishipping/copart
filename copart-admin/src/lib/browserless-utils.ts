const ALLOWED_PROTOCOLS = new Set(["ws:", "wss:", "http:", "https:"]);
const BLOCKED_HOSTS = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "169.254.169.254",
  "0.0.0.0",
]);

export function validateBrowserlessUrl(
  raw: string
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return { ok: false, error: "Browserless URL is empty." };
  }
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: "Invalid URL format. Expected ws://, wss://, http://, or https://.",
    };
  }
  if (!ALLOWED_PROTOCOLS.has(u.protocol)) {
    return {
      ok: false,
      error: `Unsupported protocol '${u.protocol}'. Use ws://, wss://, http://, or https://.`,
    };
  }
  const host = u.hostname.toLowerCase();
  if (BLOCKED_HOSTS.has(host) || /^169\.254\./.test(host)) {
    return { ok: false, error: "Target host is not permitted." };
  }
  return { ok: true, url: trimmed };
}

/** Strips query string (tokens) and userinfo credentials for safe display/logging. */
export function maskBrowserlessUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const port = u.port ? `:${u.port}` : "";
    const path = u.pathname === "/" ? "" : u.pathname;
    return `${u.protocol}//${u.hostname}${port}${path}`;
  } catch {
    return "(invalid url)";
  }
}

/** Redacts query-string tokens/keys and basic-auth secrets from CDP error messages. */
export function sanitizeBrowserlessError(msg: string): string {
  return String(msg ?? "Connection failed")
    .replace(/([?&](?:token|api[_-]?key|key|secret|password|auth)=)[^&\s"'`]+/gi, "$1***")
    .replace(/(https?|wss?):\/\/[^/@\s]+@/gi, "$1://***@")
    .slice(0, 300);
}
