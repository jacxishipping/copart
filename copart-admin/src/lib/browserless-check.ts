import "server-only";
import { chromium } from "playwright-core";
import { prisma } from "./db";
import {
  maskBrowserlessUrl,
  sanitizeBrowserlessError,
  validateBrowserlessUrl,
} from "./browserless-utils";

export {
  validateBrowserlessUrl,
  maskBrowserlessUrl,
  sanitizeBrowserlessError,
} from "./browserless-utils";

export type BrowserlessCheckResult = {
  ok: boolean;
  configured: boolean;
  source?: "request" | "settings" | "env";
  endpoint?: string;
  latencyMs: number;
  browserVersion?: string;
  contexts?: number;
  error?: string;
};

/**
 * Resolve the effective Browserless URL using the same precedence as worker/index.mjs:
 * explicit request URL -> saved Setting("browserlessUrl") -> env BROWSERLESS_URL.
 */
export async function resolveBrowserlessUrl(
  overrideUrl?: string | null
): Promise<{ url: string; source: "request" | "settings" | "env" } | null> {
  const fromReq = String(overrideUrl ?? "").trim();
  if (fromReq) return { url: fromReq, source: "request" };

  const saved = await prisma.setting.findUnique({
    where: { key: "browserlessUrl" },
    select: { value: true },
  });
  const fromDb = typeof saved?.value === "string" ? saved.value.trim() : "";
  if (fromDb) return { url: fromDb, source: "settings" };

  const fromEnv = (process.env.BROWSERLESS_URL ?? "").trim();
  if (fromEnv) return { url: fromEnv, source: "env" };

  return null;
}

/**
 * Perform a real CDP handshake against Browserless via playwright-core
 * (matching the exact transport copart-scraper uses) and close cleanly.
 */
export async function checkBrowserlessConnection(
  overrideUrl?: string | null,
  timeoutMs = 12_000
): Promise<BrowserlessCheckResult> {
  const started = Date.now();
  const resolved = await resolveBrowserlessUrl(overrideUrl);

  if (!resolved) {
    return {
      ok: false,
      configured: false,
      latencyMs: Date.now() - started,
      error: "No Browserless URL is configured. The worker will use local Chromium.",
    };
  }

  const valid = validateBrowserlessUrl(resolved.url);
  if (!valid.ok) {
    return {
      ok: false,
      configured: true,
      source: resolved.source,
      endpoint: maskBrowserlessUrl(resolved.url),
      latencyMs: Date.now() - started,
      error: valid.error,
    };
  }

  const endpoint = maskBrowserlessUrl(valid.url);
  let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | null = null;
  try {
    browser = await chromium.connectOverCDP(valid.url, { timeout: timeoutMs });
    const browserVersion = browser.version();
    const contexts = browser.contexts().length;
    return {
      ok: true,
      configured: true,
      source: resolved.source,
      endpoint,
      latencyMs: Date.now() - started,
      browserVersion,
      contexts,
    };
  } catch (e) {
    const rawMsg = e instanceof Error ? e.message : "CDP connection failed";
    return {
      ok: false,
      configured: true,
      source: resolved.source,
      endpoint,
      latencyMs: Date.now() - started,
      error: sanitizeBrowserlessError(rawMsg),
    };
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}
