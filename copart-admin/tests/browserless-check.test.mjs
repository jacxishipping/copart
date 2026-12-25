import test from "node:test";
import assert from "node:assert/strict";
import {
  validateBrowserlessUrl,
  maskBrowserlessUrl,
  sanitizeBrowserlessError,
} from "../src/lib/browserless-utils.ts";

test("validateBrowserlessUrl accepts ws/wss/http/https and rejects invalid schemes or metadata SSRF", () => {
  assert.equal(
    validateBrowserlessUrl("wss://chrome.browserless.io?token=secret123").ok,
    true
  );
  assert.equal(
    validateBrowserlessUrl("ws://browserless:3000?token=abc").ok,
    true
  );
  assert.equal(
    validateBrowserlessUrl("https://production-sfo.browserless.io?token=abc").ok,
    true
  );
  assert.equal(validateBrowserlessUrl("file:///etc/passwd").ok, false);
  assert.equal(validateBrowserlessUrl("http://169.254.169.254/latest/meta-data/").ok, false);
  assert.equal(validateBrowserlessUrl("not-a-url").ok, false);
});

test("maskBrowserlessUrl strips query tokens and basic-auth credentials", () => {
  assert.equal(
    maskBrowserlessUrl("wss://chrome.browserless.io/chromium?token=super_secret_token"),
    "wss://chrome.browserless.io/chromium"
  );
  assert.equal(
    maskBrowserlessUrl("https://user:pass@browser.example.com:3000/cdp?apiKey=xyz"),
    "https://browser.example.com:3000/cdp"
  );
});

test("sanitizeBrowserlessError redacts query tokens from error strings", () => {
  const raw =
    "browserType.connectOverCDP: WebSocket error: wss://chrome.browserless.io?token=TOPSECRET123 401 Unauthorized";
  const clean = sanitizeBrowserlessError(raw);
  assert.ok(!clean.includes("TOPSECRET123"));
  assert.ok(clean.includes("token=***"));
  assert.ok(clean.includes("401 Unauthorized"));
});
