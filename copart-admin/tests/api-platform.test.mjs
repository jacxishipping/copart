import test from "node:test";
import assert from "node:assert/strict";
import { FixedWindowRateLimiter, rateLimitHeaders } from "../src/lib/rate-limit.ts";
import {
  generateApiKey,
  hashApiKey,
  allowedScopesForRole,
  normalizeRequestedScopes,
  extractApiKeyFromRequest,
  evaluateApiKeyRecord,
} from "../src/lib/api-key-utils.ts";

test("generateApiKey returns cpk_live_ token, 14-char prefix, and deterministic sha256 hash", () => {
  const k = generateApiKey();
  assert.ok(k.raw.startsWith("cpk_live_"));
  assert.equal(k.prefix, k.raw.slice(0, 14));
  assert.equal(k.keyHash, hashApiKey(k.raw));
  assert.match(k.keyHash, /^[0-9a-f]{64}$/);
});

test("role scope ceilings prevent viewer/operator escalation", () => {
  assert.deepEqual(allowedScopesForRole("viewer"), ["read"]);
  assert.deepEqual(allowedScopesForRole("operator"), ["read", "write", "jobs"]);
  assert.deepEqual(allowedScopesForRole("admin"), ["read", "write", "jobs", "admin"]);

  const badViewer = normalizeRequestedScopes(["read", "write"], "viewer");
  assert.equal(badViewer.ok, false);
  assert.equal(badViewer.status, 403);

  const badOp = normalizeRequestedScopes(["read", "admin"], "operator");
  assert.equal(badOp.ok, false);
  assert.equal(badOp.status, 403);

  const goodOp = normalizeRequestedScopes(["read", "jobs"], "operator");
  assert.equal(goodOp.ok, true);
  assert.deepEqual(goodOp.scopes, ["read", "jobs"]);
});

test("evaluateApiKeyRecord rejects revoked, expired, and missing-scope keys", () => {
  const now = new Date("2026-12-25T00:00:00Z");
  assert.equal(
    evaluateApiKeyRecord(
      { revokedAt: new Date("2026-12-24T00:00:00Z"), expiresAt: null, scopes: ["read"] },
      "read",
      now
    ).code,
    "KEY_REVOKED"
  );
  assert.equal(
    evaluateApiKeyRecord(
      { revokedAt: null, expiresAt: new Date("2026-12-24T00:00:00Z"), scopes: ["read"] },
      "read",
      now
    ).code,
    "KEY_EXPIRED"
  );
  assert.equal(
    evaluateApiKeyRecord(
      { revokedAt: null, expiresAt: null, scopes: ["read"] },
      "jobs",
      now
    ).code,
    "INSUFFICIENT_SCOPE"
  );
  assert.equal(
    evaluateApiKeyRecord(
      { revokedAt: null, expiresAt: null, scopes: ["read", "jobs"] },
      "jobs",
      now
    ).ok,
    true
  );
});

test("extractApiKeyFromRequest supports Authorization Bearer and X-API-Key", () => {
  const r1 = new Request("http://localhost/api/v1/lots", {
    headers: { authorization: "Bearer cpk_live_abc" },
  });
  const r2 = new Request("http://localhost/api/v1/lots", {
    headers: { "x-api-key": "cpk_live_xyz" },
  });
  assert.equal(extractApiKeyFromRequest(r1), "cpk_live_abc");
  assert.equal(extractApiKeyFromRequest(r2), "cpk_live_xyz");
});

test("FixedWindowRateLimiter enforces per-minute cap and resets on next window", () => {
  const rl = new FixedWindowRateLimiter();
  const t0 = 60_000 * 100;
  assert.equal(rl.check("k1", 2, t0).allowed, true);
  assert.equal(rl.check("k1", 2, t0 + 1000).allowed, true);
  const blocked = rl.check("k1", 2, t0 + 2000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSec >= 1);
  const h = rateLimitHeaders(blocked);
  assert.equal(h["X-RateLimit-Limit"], "2");
  assert.equal(h["X-RateLimit-Remaining"], "0");
  // Next window resets
  assert.equal(rl.check("k1", 2, t0 + 60_000).allowed, true);
});
