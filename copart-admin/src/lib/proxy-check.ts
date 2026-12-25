import "server-only";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { prisma } from "./db";
import { maskProxyUrl, validateProxyUrl } from "./proxy-utils";

export { validateProxyUrl, maskProxyUrl, validateDelayBounds } from "./proxy-utils";

export type ProxyCheckResult = {
  ok: boolean;
  configured: boolean;
  source?: "request" | "settings";
  proxy?: string;
  latencyMs: number;
  exitIp?: string | null;
  error?: string;
};

async function resolveProxyUrl(
  overrideUrl?: string | null
): Promise<{ url: string; source: "request" | "settings" } | null> {
  const direct = String(overrideUrl ?? "").trim();
  if (direct) return { url: direct, source: "request" };

  const saved = await prisma.setting.findMany({
    where: { key: { in: ["proxyUrl", "proxyPool"] } },
  });
  const map = new Map(saved.map((r) => [r.key, r.value]));
  const single = typeof map.get("proxyUrl") === "string" ? String(map.get("proxyUrl")).trim() : "";
  if (single) return { url: single, source: "settings" };

  const poolRaw = map.get("proxyPool");
  if (typeof poolRaw === "string") {
    const first = poolRaw
      .split(/[\r\n,]+/)
      .map((s) => s.trim())
      .find(Boolean);
    if (first) return { url: first, source: "settings" };
  }
  return null;
}

function testHttpConnectProxy(
  proxyUrl: URL,
  timeoutMs: number
): Promise<{ exitIp: string | null }> {
  return new Promise((resolve, reject) => {
    const isHttpsProxy = proxyUrl.protocol === "https:";
    const port = Number(proxyUrl.port) || (isHttpsProxy ? 443 : 8080);
    const headers: Record<string, string> = { Host: "api.ipify.org:443" };
    if (proxyUrl.username || proxyUrl.password) {
      const creds = Buffer.from(
        `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`
      ).toString("base64");
      headers["Proxy-Authorization"] = `Basic ${creds}`;
    }

    const transport = isHttpsProxy ? https : http;
    const req = transport.request({
      host: proxyUrl.hostname,
      port,
      method: "CONNECT",
      path: "api.ipify.org:443",
      headers,
      timeout: timeoutMs,
    });

    req.on("timeout", () => {
      req.destroy(new Error(`Proxy CONNECT timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
    req.on("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Proxy rejected CONNECT with HTTP ${res.statusCode}`));
        return;
      }

      const tlsSocket = tls.connect({
        socket,
        servername: "api.ipify.org",
      });
      tlsSocket.setTimeout(timeoutMs, () => {
        tlsSocket.destroy(new Error("TLS handshake through proxy timed out"));
      });
      tlsSocket.on("error", reject);
      tlsSocket.on("secureConnect", () => {
        tlsSocket.write(
          "GET /?format=json HTTP/1.1\r\nHost: api.ipify.org\r\nConnection: close\r\n\r\n"
        );
      });

      let buf = "";
      tlsSocket.on("data", (chunk) => {
        buf += chunk.toString("utf8");
      });
      tlsSocket.on("end", () => {
        const body = buf.split("\r\n\r\n").slice(1).join("\r\n\r\n").trim();
        let exitIp: string | null = null;
        try {
          const parsed = JSON.parse(body);
          if (typeof parsed?.ip === "string") exitIp = parsed.ip;
        } catch {
          const m = body.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
          if (m) exitIp = m[0];
        }
        resolve({ exitIp });
      });
    });

    req.end();
  });
}

function testTcpReachable(proxyUrl: URL, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const port = Number(proxyUrl.port) || 1080;
    const sock = net.createConnection({ host: proxyUrl.hostname, port });
    sock.setTimeout(timeoutMs, () => {
      sock.destroy(new Error(`SOCKS proxy TCP connect timed out after ${timeoutMs}ms`));
    });
    sock.on("error", reject);
    sock.on("connect", () => {
      sock.end();
      resolve();
    });
  });
}

export async function checkProxyConnection(
  overrideUrl?: string | null,
  timeoutMs = 10_000
): Promise<ProxyCheckResult> {
  const started = Date.now();
  const resolved = await resolveProxyUrl(overrideUrl);
  if (!resolved) {
    return {
      ok: false,
      configured: false,
      latencyMs: Date.now() - started,
      error: "No proxy URL is configured. Scraper will use the direct network.",
    };
  }

  const valid = validateProxyUrl(resolved.url);
  if (!valid.ok) {
    return {
      ok: false,
      configured: true,
      source: resolved.source,
      proxy: maskProxyUrl(resolved.url),
      latencyMs: Date.now() - started,
      error: valid.error,
    };
  }

  const masked = maskProxyUrl(valid.url);
  try {
    if (valid.parsed.protocol.startsWith("socks")) {
      await testTcpReachable(valid.parsed, timeoutMs);
      return {
        ok: true,
        configured: true,
        source: resolved.source,
        proxy: masked,
        latencyMs: Date.now() - started,
        exitIp: null,
      };
    }
    const { exitIp } = await testHttpConnectProxy(valid.parsed, timeoutMs);
    return {
      ok: true,
      configured: true,
      source: resolved.source,
      proxy: masked,
      latencyMs: Date.now() - started,
      exitIp,
    };
  } catch (e) {
    const msg = (e instanceof Error ? e.message : "Proxy connection failed").slice(0, 240);
    return {
      ok: false,
      configured: true,
      source: resolved.source,
      proxy: masked,
      latencyMs: Date.now() - started,
      error: msg,
    };
  }
}
