# Full Copart API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enhance `copart-admin` and `copart-scraper` into a complete, versioned Copart REST API (`/api/v1`) with API key authentication, rate limiting, full Copart domain endpoints, on-demand single-lot refresh, HMAC-signed webhooks, an admin API-key console (`/api-keys`), and an interactive OpenAPI 3.1 docs explorer (`/docs`).

**Architecture:** All public REST endpoints live under `copart-admin/src/app/api/v1/` behind a unified `withApiV1` wrapper (CORS, request IDs, Bearer/`X-API-Key`/session auth, scope checks, per-key rate limiting, uniform JSON/error envelopes, and async request logging). Shared filter and webhook delivery logic remains plain ESM in `copart-admin/shared/` so the worker Docker image (which excludes `src/`) stays in sync. On-demand lot refreshes queue a prioritized `refresh` job executed by `worker/index.mjs` via a new `python -m copart lot` CLI command in `copart-scraper`.

**Tech Stack:** Next.js 15 (App Router, Node runtime), TypeScript 5.7, Prisma 6 + PostgreSQL, Node.js 22+ (`node:test`, `node:crypto`), Python 3 (`copart-scraper`, `unittest`).

**Spec:** `docs/superpowers/specs/2026-12-25-full-copart-api-design.md`

## Global Constraints

- Existing admin panel pages, cookie-session `/api/*` routes, and Vercel/Docker deployments must continue working without breaking changes.
- Any module imported by `copart-admin/worker/index.mjs` must live as plain ESM in `copart-admin/shared/*.mjs` with zero TypeScript or Next.js imports.
- API keys use prefix `cpk_live_` + 32 random bytes (base64url), stored only as SHA-256 hex (`keyHash`); raw tokens are returned once at creation and never stored or returned again.
- API key scopes are restricted to `["read", "write", "jobs", "admin"]` and bounded by creator role: `viewer` -> `["read"]`; `operator` -> `["read", "write", "jobs"]`; `admin` -> `["read", "write", "jobs", "admin"]`.
- All `/api/v1/*` JSON responses use `{ data, meta?, requestId }` on success and `{ error: { code, message, details? }, requestId }` on error, with CORS headers and `X-RateLimit-*` headers.
- Every lot number passed to `refresh` jobs must match `/^\d{5,12}$/` (max 50 per run); batch lot lookups cap at 100 lot numbers.
- No external infrastructure dependencies (no Redis, no external CDN scripts for `/docs`).

## Review Focus

- **Revoked or expired API key rejected, raw key never leaked:** Calling `/api/v1/*` with a revoked key returns `401` (`KEY_REVOKED`), an expired key returns `401` (`KEY_EXPIRED`), and listing keys never exposes `keyHash` or raw token (pinned in Task 2 & Task 7).
- **Role-based scope ceiling enforced on key creation/update:** A `viewer` requesting `write`/`jobs`/`admin` scope gets `403`, and an `operator` requesting `admin` gets `403` (pinned in Task 2 & Task 7).
- **Malformed or oversized `lotNumbers` rejected before SQL or CLI:** Non-numeric strings, empty arrays, >100 items on batch lookup, or >50 items on refresh return `400` and never reach the worker CLI (pinned in Task 3 & Task 4).
- **Short or invalid VIN rejected before query:** `GET /api/v1/vin/:vin` rejects inputs shorter than 6 alphanumeric/mask chars with `400 INVALID_VIN` instead of scanning the entire `lots` table (pinned in Task 4).
- **Webhook SSRF protection & deterministic HMAC signing:** Private/loopback webhook URLs return `400`, generic webhooks with a secret send `X-Copart-Timestamp` + `X-Copart-Signature: sha256=<hex>` over `${timestamp}.${rawBody}`, and `GET /api/v1/webhooks` never exposes `secret` or full `url` (pinned in Task 1 & Task 6).

---

## File Structure

### New Files
- `copart-admin/src/lib/rate-limit.ts` — In-memory fixed-window per-key rate limiter + header formatter.
- `copart-admin/src/lib/api-auth.ts` — API key generation/hashing, Bearer/`X-API-Key`/session authentication, scope checks, role ceilings.
- `copart-admin/src/lib/api-v1.ts` — `withApiV1` handler wrapper, CORS/OPTIONS helper, pagination parser, lot/sale serializers, validators.
- `copart-admin/src/lib/openapi.ts` — Programmatic OpenAPI 3.1.0 specification builder covering all `/api/v1/*` routes.
- `copart-admin/src/app/api/v1/health/route.ts` — Public API health & catalog freshness endpoint.
- `copart-admin/src/app/api/v1/openapi.json/route.ts` — Public OpenAPI 3.1.0 JSON endpoint.
- `copart-admin/src/app/api/v1/lots/route.ts` — Search/filter/sort/paginate lots (`fields=summary|full`).
- `copart-admin/src/app/api/v1/lots/batch/route.ts` — Batch lookup up to 100 lot numbers.
- `copart-admin/src/app/api/v1/lots/export/route.ts` — Export filtered lots as CSV, JSON, or NDJSON.
- `copart-admin/src/app/api/v1/lots/[lotNumber]/route.ts` — Full structured lot detail (media, announcements, damageReport, sale, recentBids, priceSummary).
- `copart-admin/src/app/api/v1/lots/[lotNumber]/bids/route.ts` — Paginated bid history for a lot.
- `copart-admin/src/app/api/v1/lots/[lotNumber]/prices/route.ts` — Price history timeline + summary stats.
- `copart-admin/src/app/api/v1/lots/[lotNumber]/similar/route.ts` — Comparable lots by make, model, and year band.
- `copart-admin/src/app/api/v1/lots/[lotNumber]/refresh/route.ts` — Enqueue on-demand live refresh/enrichment for a lot.
- `copart-admin/src/app/api/v1/vin/[vin]/route.ts` — Lookup lots by full or masked VIN.
- `copart-admin/src/app/api/v1/sales/route.ts` — List & filter auction calendar sales.
- `copart-admin/src/app/api/v1/sales/[id]/route.ts` — Single sale detail with live lot count.
- `copart-admin/src/app/api/v1/sales/[id]/lots/route.ts` — Paginated lots in a sale.
- `copart-admin/src/app/api/v1/yards/route.ts` — Aggregated yards list with counts & average bid.
- `copart-admin/src/app/api/v1/yards/[yardNumber]/lots/route.ts` — Paginated lots at a yard.
- `copart-admin/src/app/api/v1/makes/route.ts` — Makes list with lot counts.
- `copart-admin/src/app/api/v1/makes/[make]/models/route.ts` — Models for a make with counts, year range, and avg bid.
- `copart-admin/src/app/api/v1/facets/route.ts` — Full facet counts + mileage bands.
- `copart-admin/src/app/api/v1/stats/route.ts` — Catalog stats, coverage, top makes/states.
- `copart-admin/src/app/api/v1/watches/route.ts` & `[lotNumber]/route.ts` — Watchlist CRUD.
- `copart-admin/src/app/api/v1/searches/route.ts` & `[id]/route.ts` — Saved searches CRUD.
- `copart-admin/src/app/api/v1/alerts/route.ts` & `evaluate/route.ts` — Alert list & manual evaluation.
- `copart-admin/src/app/api/v1/webhooks/route.ts`, `[id]/route.ts`, `[id]/test/route.ts` — Webhook CRUD + HMAC secret + test delivery.
- `copart-admin/src/app/api/v1/jobs/route.ts` & `[id]/route.ts` — Scraper job listing, trigger, status/log, and cancel.
- `copart-admin/src/app/api/api-keys/route.ts` & `[id]/route.ts` — Session-authenticated admin endpoints for API key lifecycle & usage logs.
- `copart-admin/src/app/(app)/api-keys/page.tsx` & `api-keys-client.tsx` — Admin UI for API keys & usage analytics.
- `copart-admin/src/app/docs/page.tsx` & `docs-client.tsx` — Self-contained interactive OpenAPI explorer & playground.
- Tests: `copart-admin/tests/shared-filters-notify.test.mjs`, `copart-admin/tests/api-platform.test.mjs`, `copart-admin/tests/worker-jobs.test.mjs`, `copart-admin/tests/v1-catalog-validators.test.mjs`, `copart-admin/tests/openapi.test.mjs`, `copart-scraper/tests/test_refresh_lots.py`.

### Modified Files
- `copart-admin/prisma/schema.prisma`
- `copart-admin/shared/filters.mjs`
- `copart-admin/shared/notify.mjs`
- `copart-admin/shared/alerts.mjs`
- `copart-admin/src/lib/jobs.ts`
- `copart-admin/worker/index.mjs`
- `copart-admin/src/components/icons.tsx`
- `copart-admin/src/components/shell.tsx`
- `copart-admin/src/app/(app)/layout.tsx`
- `copart-admin/package.json` (add `"test"` script)
- `copart-scraper/copart/orchestrator.py`
- `copart-scraper/copart/cli.py`
- `copart-admin/README.md` & `copart-scraper/README.md`

---

### Task 1: Database Schema & Extended Shared Filters / HMAC Webhooks

**Files:**
- Modify: `copart-admin/prisma/schema.prisma`
- Modify: `copart-admin/shared/filters.mjs`
- Modify: `copart-admin/shared/notify.mjs`
- Modify: `copart-admin/shared/alerts.mjs`
- Modify: `copart-admin/package.json`
- Test: `copart-admin/tests/shared-filters-notify.test.mjs`

**Interfaces:**
- Consumes: existing Prisma models (`User`, `Lot`, `Webhook`), `shared/filters.mjs`, `shared/notify.mjs`, `shared/alerts.mjs`.
- Produces:
  - Prisma models `ApiKey`, `ApiRequestLog`, `Webhook.secret`, `Webhook.events`, and `Lot` indexes (`vin`, `[make, model]`, `yard`, `saleId`, `condition`, `titleType`).
  - `shared/filters.mjs`: expanded `FACET_FIELDS` (`model`, `trim`, `bodyStyle`, `condition`, `color`, `yard`, `saleId`, `vehicleType`, `seller`, `transmission`), expanded `SORTABLE` (`buyNow`, `minBid`), `buildLotWhere(q)` supporting `vin`, `hasBuyNow`, `hasImages`, `retailMin`, `retailMax`, and `normalizeLotNumber(v)` / `isValidLotNumber(v)`.
  - `shared/notify.mjs`: `WEBHOOK_EVENTS = ["watch_target", "search_match", "lot_refreshed"]`, `signWebhookPayload(secret, timestamp, rawBody): string`, and `deliver(d, title, body, opts?: { event?: string, data?: unknown })` attaching `X-Copart-Timestamp`, `X-Copart-Signature`, `X-Copart-Event` on generic webhooks when `d.secret` is present.

- [ ] **Step 1: Write the failing test in `copart-admin/tests/shared-filters-notify.test.mjs`**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { buildLotWhere, buildLotOrderBy, isValidLotNumber } from "../shared/filters.mjs";
import { signWebhookPayload, isSafeWebhookUrl, WEBHOOK_EVENTS } from "../shared/notify.mjs";

test("buildLotWhere handles extended API facets, vin, retail range, hasBuyNow, hasImages", () => {
  const q = new URLSearchParams({
    model: "CAMRY",
    condition: "RUNS AND DRIVES",
    yard: "855",
    vin: "4T1BF1FK",
    hasBuyNow: "1",
    hasImages: "1",
    retailMin: "10000",
    retailMax: "35000",
  });
  const w = buildLotWhere(q);
  assert.deepEqual(w.model, { equals: "CAMRY", mode: "insensitive" });
  assert.deepEqual(w.condition, { equals: "RUNS AND DRIVES", mode: "insensitive" });
  assert.deepEqual(w.yard, { equals: "855", mode: "insensitive" });
  assert.deepEqual(w.vin, { startsWith: "4T1BF1FK", mode: "insensitive" });
  assert.deepEqual(w.buyNow, { gt: 0 });
  assert.deepEqual(w.imageCount, { gt: 0 });
  assert.deepEqual(w.retailValue, { gte: 10000, lte: 35000 });
});

test("buildLotOrderBy accepts buyNow and minBid", () => {
  assert.equal(buildLotOrderBy("buyNow", "asc").sort, "buyNow");
  assert.equal(buildLotOrderBy("minBid", "desc").sort, "minBid");
});

test("isValidLotNumber accepts 5-12 digits and rejects injection", () => {
  assert.equal(isValidLotNumber("77057916"), true);
  assert.equal(isValidLotNumber("1234"), false);
  assert.equal(isValidLotNumber("77057916; rm -rf /"), false);
});

test("signWebhookPayload produces deterministic sha256 hex signature", () => {
  const sig1 = signWebhookPayload("whsec_test", "1700000000", '{"title":"hi"}');
  const sig2 = signWebhookPayload("whsec_test", "1700000000", '{"title":"hi"}');
  const sigDiff = signWebhookPayload("whsec_other", "1700000000", '{"title":"hi"}');
  assert.match(sig1, /^sha256=[0-9a-f]{64}$/);
  assert.equal(sig1, sig2);
  assert.notEqual(sig1, sigDiff);
  assert.ok(WEBHOOK_EVENTS.includes("watch_target"));
  assert.equal(isSafeWebhookUrl("http://127.0.0.1:8080/hook"), false);
  assert.equal(isSafeWebhookUrl("https://hooks.example.com/copart"), true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test copart-admin/tests/shared-filters-notify.test.mjs`
Expected: FAIL because `isValidLotNumber`, `signWebhookPayload`, `WEBHOOK_EVENTS`, and new filter fields are missing.

- [ ] **Step 3: Update `copart-admin/prisma/schema.prisma`**

Add `apiKeys ApiKey[]` and `apiRequestLogs ApiRequestLog[]` relations on `User`; add `@@index([vin])`, `@@index([make, model])`, `@@index([yard])`, `@@index([saleId])`, `@@index([condition])`, `@@index([titleType])` on `Lot`; add `secret String?` and `events String[] @default(["watch_target", "search_match"])` on `Webhook`; add `ApiKey` and `ApiRequestLog` models per the spec.

- [ ] **Step 4: Implement extensions in `copart-admin/shared/filters.mjs`, `copart-admin/shared/notify.mjs`, and `copart-admin/shared/alerts.mjs`**

- In `shared/filters.mjs`: add `model`, `trim`, `bodyStyle`, `condition`, `color`, `yard`, `saleId`, `vehicleType`, `seller`, `transmission` to `FACET_FIELDS`; add `buyNow` and `minBid` to `SORTABLE`; add `retailMin`, `retailMax` to `RANGE_FILTERS`; export `isValidLotNumber(v)` matching `/^\d{5,12}$/`; handle `vin` (`startsWith`, insensitive), `hasBuyNow === "1"`, `hasImages === "1"`, and `retailMin`/`retailMax` in `buildLotWhere`.
- In `shared/notify.mjs`: import `createHmac` from `"node:crypto"`, export `WEBHOOK_EVENTS = ["watch_target", "search_match", "lot_refreshed"]`, export `signWebhookPayload(secret, timestamp, rawBody)` returning `` `sha256=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}` ``, and update `deliver(d, title, body, opts = {})` so generic webhooks include `event`, `timestamp`, `data` in JSON payload and attach `X-Copart-Event`, `X-Copart-Timestamp`, and (when `d.secret` is non-empty) `X-Copart-Signature`.
- In `shared/alerts.mjs`: filter user's enabled webhooks by `!h.events?.length || h.events.includes(a.kind)` and pass `secret: h.secret` and `{ event: a.kind, data: { alertId: a.id, subject: a.subject } }` to `send()`.
- In `copart-admin/package.json`: add `"test": "node --test tests/*.test.mjs"`.

- [ ] **Step 5: Install npm dependencies (if missing), validate Prisma schema, and run tests**

Run: `cd copart-admin && npm install && npx prisma validate && npx prisma generate && node --test tests/shared-filters-notify.test.mjs`
Expected: Prisma schema valid, client generated, all tests PASS.

- [ ] **Step 6: Commit**

```bash
git add copart-admin/prisma/schema.prisma copart-admin/shared/filters.mjs copart-admin/shared/notify.mjs copart-admin/shared/alerts.mjs copart-admin/package.json copart-admin/tests/shared-filters-notify.test.mjs
git commit -m "feat(schema,shared): add API key models, extended lot filters, and HMAC webhooks"
```

---

### Task 2: API Key Auth, Rate Limiter & v1 Platform Layer

**Files:**
- Create: `copart-admin/src/lib/rate-limit.ts`
- Create: `copart-admin/src/lib/api-auth.ts`
- Create: `copart-admin/src/lib/api-v1.ts`
- Test: `copart-admin/tests/api-platform.test.mjs`

**Interfaces:**
- Consumes: `copart-admin/src/lib/db.ts` (`prisma`), `copart-admin/src/lib/auth.ts` (`getPrincipal`, `Role`), `copart-admin/shared/filters.mjs` (`PAGE_MAX`, `isValidLotNumber`).
- Produces:
  - `src/lib/rate-limit.ts`:
    - `export type RateLimitResult = { allowed: boolean; limit: number; remaining: number; resetAt: number; retryAfterSec: number }`
    - `export class FixedWindowRateLimiter { check(key: string, limitPerMin: number, nowMs?: number): RateLimitResult; clear(): void }`
    - `export const apiRateLimiter: FixedWindowRateLimiter`
    - `export function rateLimitHeaders(r: RateLimitResult): Record<string, string>`
  - `src/lib/api-auth.ts`:
    - `export const API_SCOPES = ["read", "write", "jobs", "admin"] as const; export type ApiScope = (typeof API_SCOPES)[number]`
    - `export type ApiPrincipal = { userId: string; email: string; role: Role; scopes: ApiScope[]; apiKeyId: string | null; rateLimitPerMin: number; authMethod: "api_key" | "session" }`
    - `export function generateApiKey(): { raw: string; prefix: string; keyHash: string }`
    - `export function hashApiKey(raw: string): string`
    - `export function allowedScopesForRole(role: Role): ApiScope[]`
    - `export function normalizeRequestedScopes(input: unknown, role: Role): { ok: true; scopes: ApiScope[] } | { ok: false; code: string; message: string; status: number }`
    - `export function extractApiKeyFromRequest(req: Request): string | null`
    - `export async function authenticateApiRequest(req: Request, requiredScope: ApiScope): Promise<ApiPrincipal>`
  - `src/lib/api-v1.ts`:
    - `export class ApiV1Error extends Error { constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) }`
    - `export function corsHeaders(): Record<string, string>`
    - `export function corsPreflight(): Response`
    - `export function parsePagination(q: URLSearchParams, defaultPerPage?: number, maxPerPage?: number): { page: number; perPage: number; skip: number }`
    - `export function serializeLotSummary(row: Record<string, unknown>): Record<string, unknown>`
    - `export function serializeLotDetail(lot: Record<string, unknown>, extra?: { bids?: unknown[]; priceSummary?: unknown; sale?: unknown }): Record<string, unknown>`
    - `export function serializeSale(sale: Record<string, unknown>): Record<string, unknown>`
    - `export async function withApiV1(req: Request, opts: { scope?: ApiScope | null; logRequest?: boolean }, handler: (ctx: { req: Request; url: URL; principal: ApiPrincipal | null; requestId: string }) => Promise<{ data: unknown; meta?: Record<string, unknown>; status?: number; headers?: Record<string, string> } | Response>): Promise<Response>`

- [ ] **Step 1: Write the failing test in `copart-admin/tests/api-platform.test.mjs`**

Test pure logic modules directly via Node's native TS support (or test pure helpers extracted into `src/lib/rate-limit.ts` and `src/lib/api-key-utils.ts` without `"server-only"` so Node tests can import them cleanly!).
Keep `"server-only"` only on files that touch Next.js/Prisma; place pure helpers (`rate-limit.ts` and `api-key-utils.ts` — re-exported by `api-auth.ts`) dependency-free so `node --test` tests them directly!

```js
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
    evaluateApiKeyRecord({ revokedAt: new Date("2026-12-24T00:00:00Z"), expiresAt: null, scopes: ["read"] }, "read", now).code,
    "KEY_REVOKED"
  );
  assert.equal(
    evaluateApiKeyRecord({ revokedAt: null, expiresAt: new Date("2026-12-24T00:00:00Z"), scopes: ["read"] }, "read", now).code,
    "KEY_EXPIRED"
  );
  assert.equal(
    evaluateApiKeyRecord({ revokedAt: null, expiresAt: null, scopes: ["read"] }, "jobs", now).code,
    "INSUFFICIENT_SCOPE"
  );
  assert.equal(
    evaluateApiKeyRecord({ revokedAt: null, expiresAt: null, scopes: ["read", "jobs"] }, "jobs", now).ok,
    true
  );
});

test("extractApiKeyFromRequest supports Authorization Bearer and X-API-Key", () => {
  const r1 = new Request("http://localhost/api/v1/lots", { headers: { authorization: "Bearer cpk_live_abc" } });
  const r2 = new Request("http://localhost/api/v1/lots", { headers: { "x-api-key": "cpk_live_xyz" } });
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd copart-admin && node --test tests/api-platform.test.mjs`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `src/lib/rate-limit.ts`, `src/lib/api-key-utils.ts`, `src/lib/api-auth.ts`, and `src/lib/api-v1.ts`**

- `rate-limit.ts`: `FixedWindowRateLimiter` with 60s window buckets, periodic eviction when map exceeds 10k entries, `apiRateLimiter` singleton, and `rateLimitHeaders`.
- `api-key-utils.ts`: pure functions (`API_SCOPES`, `generateApiKey`, `hashApiKey`, `allowedScopesForRole`, `normalizeRequestedScopes`, `extractApiKeyFromRequest`, `evaluateApiKeyRecord`, `ROLE_DEFAULT_RATE_LIMIT`).
- `api-auth.ts`: `"server-only"`, re-exports `api-key-utils.ts`, implements `authenticateApiRequest(req, requiredScope)` checking `extractApiKeyFromRequest` first (Prisma lookup by `keyHash`, `evaluateApiKeyRecord`, throttled async `lastUsedAt` update), falling back to `getPrincipal()` session cookie when no API key header is sent.
- `api-v1.ts`: `"server-only"`, `ApiV1Error`, `corsHeaders`, `corsPreflight`, `parsePagination`, `serializeLotSummary`, `serializeLotDetail` (extracts structured `media`, `announcements`, `damageReport` from `lot.extra`), `serializeSale`, and `withApiV1` (generates `requestId` via `randomUUID()`, runs auth when `opts.scope !== null`, enforces `apiRateLimiter`, wraps response in `{ data, meta?, requestId }`, converts `ApiV1Error`/`HttpError`/unknown errors into `{ error: { code, message, details? }, requestId }`, attaches CORS + `X-Request-Id` + `X-RateLimit-*` headers, and fire-and-forgets `prisma.apiRequestLog.create` for API-key calls).

- [ ] **Step 4: Run tests and TypeScript check**

Run: `cd copart-admin && node --test tests/api-platform.test.mjs && npx tsc --noEmit`
Expected: All tests PASS and 0 TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add copart-admin/src/lib/rate-limit.ts copart-admin/src/lib/api-key-utils.ts copart-admin/src/lib/api-auth.ts copart-admin/src/lib/api-v1.ts copart-admin/tests/api-platform.test.mjs
git commit -m "feat(api): add API key auth, scope ceilings, rate limiting, and v1 envelope layer"
```

---

### Task 3: On-Demand Lot Refresh in Scraper & Worker

**Files:**
- Modify: `copart-scraper/copart/orchestrator.py`
- Modify: `copart-scraper/copart/cli.py`
- Modify: `copart-admin/src/lib/jobs.ts`
- Modify: `copart-admin/worker/index.mjs`
- Create: `copart-admin/shared/jobs.mjs` (shared job validation/argv builder so worker & tests share one source of truth)
- Test: `copart-scraper/tests/test_refresh_lots.py`
- Test: `copart-admin/tests/worker-jobs.test.mjs`

**Interfaces:**
- Consumes: `copart-scraper/copart/scraper.py` (`CopartScraper.lot_detail`), `copart-scraper/copart/storage.py` (`Store.upsert_lot`), `copart-admin/shared/filters.mjs` (`isValidLotNumber`).
- Produces:
  - `copart-scraper/copart/orchestrator.py`: `async def refresh_lots(self, lot_numbers: list[str]) -> dict` returning `{"requested": int, "refreshed": int, "failed": int, "lot_numbers": list[str], "lots_total": int, "elapsed_s": float}`.
  - `copart-scraper/copart/cli.py`: `python -m copart lot <lot_number...>` subcommand.
  - `copart-admin/shared/jobs.mjs`: `MAX_REFRESH_LOTS = 50`, `parseRefreshLotNumbers(input): { ok: true, lotNumbers: string[] } | { ok: false, error: string }`, `buildJobArgv(jobName, cfg): string[] | null`.
  - `copart-admin/src/lib/jobs.ts`: `JOB_DEFS.refresh` and `enqueue("refresh", ...)` supporting concurrent/queued refresh runs (does not block on existing queued `refresh` runs; deduplicates identical single-lot active refresh).
  - `copart-admin/worker/index.mjs`: `JOBS.refresh` via `buildJobArgv`, and `claim()` prioritizes queued `refresh` runs before batch runs (`catalog`/`incremental`/`enrich`).

- [ ] **Step 1: Write failing tests in `copart-scraper/tests/test_refresh_lots.py` and `copart-admin/tests/worker-jobs.test.mjs`**

`test_refresh_lots.py`: uses `unittest.IsolatedAsyncioTestCase` with a temp SQLite DB and mocked `browser.start/stop`, `fetcher.stop`, `scraper.lot_detail` to verify:
1. Valid lot numbers are fetched, enriched (`detail_enriched=True`), and persisted even when not previously in SQLite.
2. Invalid/non-numeric lot numbers are skipped safely without crashing.
3. Returned dict has `requested`, `refreshed`, `failed`, `lots_total`.

`worker-jobs.test.mjs`: tests `parseRefreshLotNumbers` and `buildJobArgv`:
1. Accepts `["77057916", "67277156"]` -> `["-m", "copart", "lot", "77057916", "67277156"]`.
2. Deduplicates duplicates and rejects non-numeric strings (`"123;ls"`), empty arrays, and arrays > 50 items.
3. Existing jobs (`catalog`, `incremental`, `enrich`) preserve exact argv behavior.

- [ ] **Step 2: Run tests to verify they fail**

Run: `python -m unittest discover -s copart-scraper/tests -v` and `cd copart-admin && node --test tests/worker-jobs.test.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement `refresh_lots` & `lot` CLI in `copart-scraper`, and `shared/jobs.mjs` + `src/lib/jobs.ts` + `worker/index.mjs` in `copart-admin`**

- In `orchestrator.py`: add `async def refresh_lots(self, lot_numbers: list[str]) -> dict`: filter to digits-only 5–12 chars (deduped), start browser, for each lot load existing row from SQLite if present or construct fresh `Lot(lot_number=ln, lot_url=f"https://www.copart.com/lot/{ln}")`, call `await self.scraper.lot_detail(lot)`, upsert if `lot.detail_enriched`, stop fetcher & browser in `finally`, return stats dict.
- In `cli.py`: add `p_lot = sub.add_parser("lot", help="fetch and enrich specific lot numbers on demand")` with `p_lot.add_argument("lots", nargs="+")` and `_run_lot(s, args.lots)` printing JSON stats.
- In `copart-admin/shared/jobs.mjs`: implement `MAX_REFRESH_LOTS = 50`, `parseRefreshLotNumbers`, `buildJobArgv`, `JOB_TIMEOUT_MIN = { catalog: 240, incremental: 90, enrich: 600, refresh: 15 }`.
- In `copart-admin/src/lib/jobs.ts`: add `refresh` to `JOB_DEFS`; in `enqueue()`, skip `hasActiveRun` conflict check when `jobName === "refresh"` so multiple single-lot refresh requests can queue cleanly.
- In `copart-admin/worker/index.mjs`: use `buildJobArgv` and `JOB_TIMEOUT_MIN` from `../shared/jobs.mjs`; in `claim()`, check for queued `jobName: "refresh"` first before falling back to any queued run so on-demand API refreshes jump ahead of batch jobs.

- [ ] **Step 4: Run tests and TypeScript check**

Run: `python -m unittest discover -s copart-scraper/tests -v && cd copart-admin && node --test tests/worker-jobs.test.mjs && npx tsc --noEmit`
Expected: All Python and Node tests PASS, 0 TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add copart-scraper/copart/orchestrator.py copart-scraper/copart/cli.py copart-scraper/tests/test_refresh_lots.py copart-admin/shared/jobs.mjs copart-admin/src/lib/jobs.ts copart-admin/worker/index.mjs copart-admin/tests/worker-jobs.test.mjs
git commit -m "feat(scraper,worker): add on-demand single/batch lot refresh job"
```

---

### Task 4: Public v1 Catalog Endpoints (Health, Lots, Batch, Export, Detail, Bids, Prices, Similar, Refresh, VIN)

**Files:**
- Create: `copart-admin/src/lib/v1-validators.ts` (pure validators for VIN, batch lot numbers, export format, CSV escaping)
- Create: `copart-admin/src/app/api/v1/health/route.ts`
- Create: `copart-admin/src/app/api/v1/lots/route.ts`
- Create: `copart-admin/src/app/api/v1/lots/batch/route.ts`
- Create: `copart-admin/src/app/api/v1/lots/export/route.ts`
- Create: `copart-admin/src/app/api/v1/lots/[lotNumber]/route.ts`
- Create: `copart-admin/src/app/api/v1/lots/[lotNumber]/bids/route.ts`
- Create: `copart-admin/src/app/api/v1/lots/[lotNumber]/prices/route.ts`
- Create: `copart-admin/src/app/api/v1/lots/[lotNumber]/similar/route.ts`
- Create: `copart-admin/src/app/api/v1/lots/[lotNumber]/refresh/route.ts`
- Create: `copart-admin/src/app/api/v1/vin/[vin]/route.ts`
- Test: `copart-admin/tests/v1-catalog-validators.test.mjs`

**Interfaces:**
- Consumes: `withApiV1`, `corsPreflight`, `parsePagination`, `serializeLotSummary`, `serializeLotDetail`, `ApiV1Error`, `buildLotWhere`, `buildLotOrderBy`, `enqueue`, `parseRefreshLotNumbers`.
- Produces:
  - `src/lib/v1-validators.ts`:
    - `export const MAX_BATCH_LOTS = 100`
    - `export function validateVinParam(raw: string): { ok: true; vin: string; isExact: boolean } | { ok: false; message: string }` (requires 6–17 chars matching `/^[A-HJ-NPR-Z0-9*]{6,17}$/i`, trims & uppercases)
    - `export function validateBatchLotNumbers(input: unknown): { ok: true; lotNumbers: string[] } | { ok: false; message: string }` (1..100 numeric lot numbers, deduped)
    - `export function csvSafeCell(v: unknown): string` (RFC 4180 + formula injection prefix `'`)
    - `export function computeYearBand(year: string | null | undefined, delta?: number): { gte: string; lte: string } | null`
  - Every route exports `GET` (or `POST`) and `OPTIONS` (returning `corsPreflight()`), `runtime = "nodejs"`, `dynamic = "force-dynamic"`.

- [ ] **Step 1: Write the failing test in `copart-admin/tests/v1-catalog-validators.test.mjs`**

Test `validateVinParam` (rejects `"12345"`, rejects `"BAD$VIN123"`, accepts 17-char full VIN as `isExact: true`, accepts 8-char or masked `"4T1BF1FK*"` as `isExact: false`), `validateBatchLotNumbers` (rejects empty, >100, non-numeric; deduplicates valid list), `csvSafeCell` (neutralizes `=CMD()`), and `computeYearBand` (`"2021"` -> `{ gte: "2019", lte: "2023" }`).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd copart-admin && node --test tests/v1-catalog-validators.test.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement `src/lib/v1-validators.ts` and all 10 catalog route files**

- `v1/health`: public (`scope: null`), queries `prisma.lot.count()` and max `scrapedAt`, returns `{ status: "ok", version: "1.0.0", db: "connected", catalog: { lots, lastScraped }, time }`.
- `v1/lots`: `scope: "read"`, supports `fields=summary|full`, all `buildLotWhere` filters, `buildLotOrderBy`, pagination `meta: { total, page, perPage, pages, sort, dir }`.
- `v1/lots/batch`: `scope: "read"`, `POST { lotNumbers: string[], fields?: "summary" | "full" }`, returns `{ data, meta: { requested, found, missing } }`.
- `v1/lots/export`: `scope: "read"`, `format=csv|json|ndjson` (default `csv`), caps CSV at `50_000` and JSON/NDJSON at `10_000`, includes `X-Export-Rows`, `X-Export-Total`, `X-Export-Truncated`, audits export.
- `v1/lots/[lotNumber]`: `scope: "read"`, fetches `lot` with `sale`, latest 20 `bids`, and `prices` summary; returns `404 LOT_NOT_FOUND` if missing; uses `serializeLotDetail` to surface `media` (`images`, `thumbs`, `hires`, `types`, `engineVideo`), `announcements`, `damageReport` (`panels`, `groups`, `crDamages`).
- `v1/lots/[lotNumber]/bids`: `scope: "read"`, 404 if lot missing, paginated `Bid` rows ordered `ts desc`.
- `v1/lots/[lotNumber]/prices`: `scope: "read"`, 404 if lot missing, chronological `LotPrice` points + `summary` (`count`, `first`, `last`, `min`, `max`, `change`, `lastObservedAt`).
- `v1/lots/[lotNumber]/similar`: `scope: "read"`, 404 if lot missing, finds up to `limit` (default 10, max 50) lots with same `make` + `model` (case-insensitive) and `year` within `±2`, excluding `lotNumber`, ordered by upcoming `auctionDate` / `scrapedAt`.
- `v1/lots/[lotNumber]/refresh`: `scope: "jobs"`, validates `isValidLotNumber(lotNumber)`, enqueues `refresh` job with `{ trigger: "api", startedBy: principal.userId, config: { lotNumbers: [lotNumber] } }`, audits `api.lot.refresh`, returns `202` with `{ runId, jobName: "refresh", status: run.status, lotNumber, pollUrl: "/api/v1/jobs/" + run.id }`.
- `v1/vin/[vin]`: `scope: "read"`, validates via `validateVinParam`, searches `vin` with `startsWith` (stripping trailing `*` mask) and case-insensitive match, returns matching lots list + `meta: { vin, total }`.

- [ ] **Step 4: Run tests and TypeScript check**

Run: `cd copart-admin && node --test tests/v1-catalog-validators.test.mjs && npx tsc --noEmit`
Expected: All tests PASS and 0 TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add copart-admin/src/lib/v1-validators.ts copart-admin/src/app/api/v1/health copart-admin/src/app/api/v1/lots copart-admin/src/app/api/v1/vin copart-admin/tests/v1-catalog-validators.test.mjs
git commit -m "feat(api-v1): add health, lots, batch, export, detail, bids, prices, similar, refresh, and VIN endpoints"
```

---

### Task 5: Public v1 Domain Endpoints (Sales, Yards, Makes, Models, Facets, Stats)

**Files:**
- Create: `copart-admin/src/app/api/v1/sales/route.ts`
- Create: `copart-admin/src/app/api/v1/sales/[id]/route.ts`
- Create: `copart-admin/src/app/api/v1/sales/[id]/lots/route.ts`
- Create: `copart-admin/src/app/api/v1/yards/route.ts`
- Create: `copart-admin/src/app/api/v1/yards/[yardNumber]/lots/route.ts`
- Create: `copart-admin/src/app/api/v1/makes/route.ts`
- Create: `copart-admin/src/app/api/v1/makes/[make]/models/route.ts`
- Create: `copart-admin/src/app/api/v1/facets/route.ts`
- Create: `copart-admin/src/app/api/v1/stats/route.ts`

**Interfaces:**
- Consumes: `withApiV1`, `corsPreflight`, `parsePagination`, `serializeLotSummary`, `serializeSale`, `ApiV1Error`, `buildLotWhere`, `buildLotOrderBy`.
- Produces: 9 REST route files (each with `GET` + `OPTIONS`, `scope: "read"`).

- [ ] **Step 1: Implement Sales endpoints (`sales/route.ts`, `sales/[id]/route.ts`, `sales/[id]/lots/route.ts`)**

- `GET /api/v1/sales`: filterable by `state`, `yard`, `status`, `dateFrom`, `dateTo`, `q` (matches `yardName` or `id`), sortable by `saleDate` (default asc/desc) or `inventoryCount`, paginated with `_count.lots`.
- `GET /api/v1/sales/[id]`: returns sale + `_count.lots`; `404 SALE_NOT_FOUND` if missing.
- `GET /api/v1/sales/[id]/lots`: verifies sale exists (`404` if not), merges `saleId` into `buildLotWhere(q)`, returns paginated lots.

- [ ] **Step 2: Implement Yards endpoints (`yards/route.ts`, `yards/[yardNumber]/lots/route.ts`)**

- `GET /api/v1/yards`: aggregates yards via `prisma.lot.groupBy({ by: ["yard", "yardName", "yardState"], _count: { _all: true }, _avg: { currentBid: true }, where: { yard: { not: null } } })` plus upcoming sale counts from `prisma.sale.groupBy({ by: ["yardNumber"], _count: { _all: true } })`; merges by `yard` number, supports `state` and `q` filters, sorted by `lotCount desc`.
- `GET /api/v1/yards/[yardNumber]/lots`: sets `yard` filter on `buildLotWhere(q)`, returns paginated lots at that yard.

- [ ] **Step 3: Implement Taxonomy & Stats endpoints (`makes/route.ts`, `makes/[make]/models/route.ts`, `facets/route.ts`, `stats/route.ts`)**

- `GET /api/v1/makes`: `groupBy(["make"])`, optional `q` substring filter, sorted by `count desc`.
- `GET /api/v1/makes/[make]/models`: `groupBy({ by: ["model"], where: { make: { equals: decodedMake, mode: "insensitive" }, model: { not: null } }, _count: { _all: true }, _avg: { currentBid: true }, _min: { year: true }, _max: { year: true } })`, returns `{ model, count, avgCurrentBid, yearMin, yearMax }` sorted by `count desc`.
- `GET /api/v1/facets`: 60s in-memory cache; returns counts for `make`, `damage`, `saleStatus`, `yardState`, `fuel`, `drive`, `titleType`, `condition`, plus the 6 `mileage` bands.
- `GET /api/v1/stats`: returns `{ lots, sales, yards, enriched, withImages, sumCurrentBid, avgCurrentBid, lastScraped, coverage: { imagesPct, enrichedPct }, topMakes, topStates }`.

- [ ] **Step 4: Run TypeScript check**

Run: `cd copart-admin && npx tsc --noEmit`
Expected: 0 TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add copart-admin/src/app/api/v1/sales copart-admin/src/app/api/v1/yards copart-admin/src/app/api/v1/makes copart-admin/src/app/api/v1/facets copart-admin/src/app/api/v1/stats
git commit -m "feat(api-v1): add sales, yards, makes/models, facets, and stats endpoints"
```

---

### Task 6: Public v1 Automation & Jobs Endpoints (Watches, Searches, Alerts, Webhooks, Jobs)

**Files:**
- Create: `copart-admin/src/app/api/v1/watches/route.ts`
- Create: `copart-admin/src/app/api/v1/watches/[lotNumber]/route.ts`
- Create: `copart-admin/src/app/api/v1/searches/route.ts`
- Create: `copart-admin/src/app/api/v1/searches/[id]/route.ts`
- Create: `copart-admin/src/app/api/v1/alerts/route.ts`
- Create: `copart-admin/src/app/api/v1/alerts/evaluate/route.ts`
- Create: `copart-admin/src/app/api/v1/webhooks/route.ts`
- Create: `copart-admin/src/app/api/v1/webhooks/[id]/route.ts`
- Create: `copart-admin/src/app/api/v1/webhooks/[id]/test/route.ts`
- Create: `copart-admin/src/app/api/v1/jobs/route.ts`
- Create: `copart-admin/src/app/api/v1/jobs/[id]/route.ts`

**Interfaces:**
- Consumes: `withApiV1`, `corsPreflight`, `ApiV1Error`, `audit`, `evaluateAlerts`, `deliver`, `isSafeWebhookUrl`, `isWebhookKind`, `maskUrl`, `WEBHOOK_EVENTS`, `JOB_DEFS`, `enqueue`, `cancelRun`, `hasActiveRun`, `isJobName`, `recentRuns`, `parseRefreshLotNumbers`.
- Produces: RESTful CRUD & action endpoints under `/api/v1/{watches,searches,alerts,webhooks,jobs}` with proper scope separation (`read` for `GET`, `write` for user-scoped mutations, `jobs` for job triggers/cancels).

- [ ] **Step 1: Implement Watches & Saved Searches routes**

- `GET/POST /api/v1/watches` (`read`/`write`) and `DELETE /api/v1/watches/[lotNumber]` (`write`): scoped to `principal.userId`; validates lot exists (`404 LOT_NOT_FOUND`), caps at 500 watches, computes `belowTarget`.
- `GET/POST /api/v1/searches` (`read`/`write`) and `GET/PATCH/DELETE /api/v1/searches/[id]` (`read`/`write`): scoped to `principal.userId`; sanitizes `filters` flat object, allows updating `name`, `filters`, and `alertsOn`, caps at 50 searches.

- [ ] **Step 2: Implement Alerts & Webhooks routes**

- `GET /api/v1/alerts` (`read`, supports `limit` up to 100 and `unsentOnly=1`), `POST /api/v1/alerts/evaluate` (`write`, evaluates alerts for `principal.userId` only).
- `GET/POST /api/v1/webhooks` (`read`/`write`), `PATCH/DELETE /api/v1/webhooks/[id]` (`write`), `POST /api/v1/webhooks/[id]/test` (`write`):
  - Validates `kind`, `isSafeWebhookUrl(url)` (`400 INVALID_URL`), Telegram `chatId`, optional `secret` (min 16 chars if provided, or auto-generated when `generateSecret: true` on `generic` webhooks, returned ONCE on `POST` creation and never returned in `GET` — `GET` exposes `hasSecret: Boolean(w.secret)` and masked `url`), and `events` subset of `WEBHOOK_EVENTS`.
  - Test route sends a signed test payload using `deliver(...)`.

- [ ] **Step 3: Implement Jobs routes**

- `GET /api/v1/jobs` (`read`): returns `definitions` (`JOB_DEFS`), `schedules` (`prisma.job`), and `runs` (`recentRuns(40)`).
- `POST /api/v1/jobs` (`jobs`): triggers `catalog`, `incremental`, `enrich`, or `refresh`; validates `maxLots`, `maxYards`, or `lotNumbers` (via `parseRefreshLotNumbers` for `refresh`); returns `202` with created `run`.
- `GET /api/v1/jobs/[id]` (`read`): returns single `JobRun` (including `log` tail); `404 JOB_RUN_NOT_FOUND` if missing.
- `DELETE /api/v1/jobs/[id]` (`jobs`): cancels queued/running job via `cancelRun`.

- [ ] **Step 4: Run TypeScript check**

Run: `cd copart-admin && npx tsc --noEmit`
Expected: 0 TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add copart-admin/src/app/api/v1/watches copart-admin/src/app/api/v1/searches copart-admin/src/app/api/v1/alerts copart-admin/src/app/api/v1/webhooks copart-admin/src/app/api/v1/jobs
git commit -m "feat(api-v1): add watches, searches, alerts, HMAC webhooks, and jobs endpoints"
```

---

### Task 7: Admin API Keys Management Backend & UI (`/api/api-keys`, `/api-keys`)

**Files:**
- Create: `copart-admin/src/app/api/api-keys/route.ts`
- Create: `copart-admin/src/app/api/api-keys/[id]/route.ts`
- Create: `copart-admin/src/app/(app)/api-keys/page.tsx`
- Create: `copart-admin/src/app/(app)/api-keys/api-keys-client.tsx`
- Modify: `copart-admin/src/components/icons.tsx`
- Modify: `copart-admin/src/components/shell.tsx`
- Modify: `copart-admin/src/app/(app)/layout.tsx`

**Interfaces:**
- Consumes: `requireRole`, `atLeast`, `audit`, `generateApiKey`, `normalizeRequestedScopes`, `allowedScopesForRole`, `prisma.apiKey`, `prisma.apiRequestLog`.
- Produces:
  - `GET/POST /api/api-keys`: lists caller's API keys (or all keys for `admin` when `?all=1`) with 24h request counts + recent `ApiRequestLog` rows (never returning `keyHash`); `POST` mints a new key bounded by caller's role ceiling and returns `{ apiKey, rawKey }` once.
  - `PATCH/DELETE /api/api-keys/[id]`: owner or `admin` can rename, change rate limit (`1..10000`), revoke (`revoked: true`), or delete.
  - `/api-keys` page in admin sidebar + `/docs` link in sidebar.

- [ ] **Step 1: Implement `/api/api-keys/route.ts` and `/api/api-keys/[id]/route.ts`**

- Enforce session auth (`requireRole("viewer")`).
- Validate `name` (1..80 chars), `scopes` via `normalizeRequestedScopes(body.scopes, p.role)` (`403` on escalation), `rateLimitPerMin` clamped `1..10000` (default `120`), optional `expiresInDays` (`1..365`).
- Cap 20 active keys per non-admin user.
- Audit `api_key.create`, `api_key.update`, `api_key.revoke`, `api_key.delete`.

- [ ] **Step 2: Add `IconKey` and `IconBook` to `icons.tsx`, wire into `shell.tsx` and `(app)/layout.tsx`**

- Add `key` (`IconKey`) and `book` (`IconBook`) to `NavItem["icon"]` and `ICONS` map in `shell.tsx`.
- Add `{ href: "/api-keys", label: "API Keys", icon: "key" }` and `{ href: "/docs", label: "API Docs", icon: "book" }` in `(app)/layout.tsx`.

- [ ] **Step 3: Implement `src/app/(app)/api-keys/page.tsx` and `api-keys-client.tsx`**

- Server component fetches current principal (passes `role` and `allowedScopes` to client component).
- Client component uses existing `PageHeader`, `Alert`, `Toast`, `useToast`, `.card`, `.btn`, `.table`, `.badge` styling:
  - Create key panel (name, scope checkboxes disabled above user's role ceiling, rate limit/min, expiry dropdown).
  - One-time raw key copy banner after creation with explicit warning that it won't be shown again.
  - Keys table showing name, prefix (`cpk_live_…`), scopes badges, rate limit, 24h requests, last used, status (`active` / `revoked` / `expired`), revoke & delete controls.
  - Recent API requests table (time, method, path, status badge, duration ms, key prefix).

- [ ] **Step 4: Run TypeScript check**

Run: `cd copart-admin && npx tsc --noEmit`
Expected: 0 TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add copart-admin/src/app/api/api-keys copart-admin/src/app/\(app\)/api-keys copart-admin/src/components/icons.tsx copart-admin/src/components/shell.tsx copart-admin/src/app/\(app\)/layout.tsx
git commit -m "feat(admin): add API Keys management endpoints, UI page, and sidebar links"
```

---

### Task 8: OpenAPI 3.1 Spec, Interactive Docs Playground (`/docs`), READMEs & Final Verification

**Files:**
- Create: `copart-admin/src/lib/openapi.ts`
- Create: `copart-admin/src/app/api/v1/openapi.json/route.ts`
- Create: `copart-admin/src/app/docs/page.tsx`
- Create: `copart-admin/src/app/docs/docs-client.tsx`
- Modify: `copart-admin/README.md`
- Modify: `copart-scraper/README.md`
- Test: `copart-admin/tests/openapi.test.mjs`

**Interfaces:**
- Consumes: `corsHeaders`, `corsPreflight`, `FACET_FIELDS`, `SORTABLE`, `WEBHOOK_EVENTS`.
- Produces:
  - `src/lib/openapi.ts`: `export function buildOpenApiSpec(serverUrl?: string): Record<string, unknown>` returning a complete OpenAPI 3.1.0 document covering every `/api/v1/*` path, security schemes (`BearerAuth`, `ApiKeyAuth`), reusable schemas (`LotSummary`, `LotDetail`, `Sale`, `Yard`, `Watch`, `SavedSearch`, `Alert`, `Webhook`, `JobRun`, `ErrorEnvelope`), and response envelopes.
  - `GET /api/v1/openapi.json`: public JSON endpoint with CORS headers.
  - `/docs`: public interactive documentation & live request playground page.

- [ ] **Step 1: Write the failing test in `copart-admin/tests/openapi.test.mjs`**

Walks `copart-admin/src/app/api/v1/**/route.ts`, converts each route file to its OpenAPI path (e.g. `/api/v1/lots/[lotNumber]/route.ts` -> `/api/v1/lots/{lotNumber}`), calls `buildOpenApiSpec("https://api.example.com")`, and asserts:
1. `spec.openapi === "3.1.0"` and `spec.components.securitySchemes.BearerAuth` & `ApiKeyAuth` exist.
2. Every single route file under `src/app/api/v1/` (except `openapi.json`) is present in `spec.paths` with matching HTTP methods!

- [ ] **Step 2: Run test to verify it fails**

Run: `cd copart-admin && node --test tests/openapi.test.mjs`
Expected: FAIL because `src/lib/openapi.ts` does not exist.

- [ ] **Step 3: Implement `src/lib/openapi.ts`, `/api/v1/openapi.json/route.ts`, `/docs/page.tsx`, `/docs/docs-client.tsx`, and update READMEs**

- `openapi.ts`: pure TS module (no `"server-only"` so tests and `/docs` can import it cleanly) describing all 29 `/api/v1/*` endpoints grouped by tag (`System`, `Lots`, `VIN`, `Sales`, `Yards`, `Taxonomy`, `Watches`, `Saved Searches`, `Alerts`, `Webhooks`, `Jobs`).
- `/docs/page.tsx` + `docs-client.tsx`: renders the OpenAPI spec into a sleek, self-contained interactive reference & playground using the app's CSS design tokens (`globals.css`):
  - Sidebar grouped by tag with HTTP method badges (`GET`, `POST`, `PATCH`, `DELETE`) and search filter.
  - Top auth bar accepting a Bearer API key (stored only in React state, never persisted to localStorage) OR using the active browser session cookie.
  - For each endpoint: summary, required scope badge, path/query parameter inputs, editable JSON request body (for POST/PATCH), live generated `curl` and JavaScript `fetch` snippets, and a working **Send Request** button displaying HTTP status, latency ms, rate-limit headers, and formatted JSON response.
  - Link to download `/api/v1/openapi.json` and link back to `/dashboard` & `/api-keys`.
- Update `copart-admin/README.md` (document `/api/v1`, authentication, rate limits, `/api-keys`, `/docs`, `refresh` job) and `copart-scraper/README.md` (document `python -m copart lot <lot_number...>`).

- [ ] **Step 4: Run full verification suite (tests, typecheck, production build)**

Run:
```bash
python -m unittest discover -s copart-scraper/tests -v
cd copart-admin && npm test && npx tsc --noEmit && npm run build
```
Expected: All Python tests PASS, all Node tests PASS, `tsc --noEmit` exits 0, `next build` exits 0 with every `/api/v1/*`, `/api-keys`, and `/docs` route compiled cleanly.

- [ ] **Step 5: Commit**

```bash
git add copart-admin/src/lib/openapi.ts copart-admin/src/app/api/v1/openapi.json copart-admin/src/app/docs copart-admin/tests/openapi.test.mjs copart-admin/README.md copart-scraper/README.md
git commit -m "feat(docs): add OpenAPI 3.1 spec, interactive /docs playground, and API docs"
```
