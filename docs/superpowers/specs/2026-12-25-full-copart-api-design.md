# Full Copart API Design

**Date:** 2026-12-25
**Status:** Approved

## Intent & Why

Transform the existing Copart catalog repository (`copart-admin` + `copart-scraper`) from a browser-session-only internal admin panel into a complete, production-ready, versioned **Copart REST API (`/api/v1`)** backed by PostgreSQL and the scraper worker, while preserving the admin panel as the management console.

## Goals

- Expose a complete, consistent REST API under `/api/v1` covering lots (search, filter, batch lookup, detail, images/video/damage/announcements, bid & price history, similar lots, CSV/JSON/NDJSON export), VIN lookups, auction sales, yards, makes/models/facets, market stats, user automation (watches, saved searches, alerts, HMAC-signed webhooks), and scraper jobs.
- Support on-demand live single-lot (and small-batch) refresh/enrichment through the API, executed by the scraper worker and synced to Postgres.
- Add API key authentication (`Authorization: Bearer <key>` and `X-API-Key: <key>`) with scopes (`read`, `write`, `jobs`, `admin`), per-key rate limiting, expiration/revocation, CORS headers, and request usage logging.
- Provide an Admin UI page (`/api-keys`) to mint, inspect, revoke, and monitor API keys and request logs.
- Serve a machine-readable OpenAPI 3.1.0 specification (`/api/v1/openapi.json`) and a self-contained interactive API documentation & request playground page (`/docs`).
- Keep all existing admin panel pages, cookie-session `/api/*` routes, and Docker/Vercel deployment targets working without breaking changes.

## Non-Goals & Anti-Goals

- **Non-goal:** Placing live bids or authenticating into private Copart member accounts (the scraper operates strictly on Copart's public data surface).
- **Non-goal:** Adding external infrastructure dependencies like Redis for rate limiting or third-party doc CDNs that break in offline/private deployments.
- **Anti-goal:** Exposing raw API keys or webhook secrets after creation, allowing unvalidated filter/sort inputs into SQL, or breaking the `copart-admin` worker Docker image (which only ships `worker/`, `shared/`, `scripts/`, and `prisma/`, never `src/`).

## Constraints

- Existing stack: Next.js 15 (`copart-admin`), Prisma 6 + PostgreSQL, Node.js worker (`worker/index.mjs`), Python 3 (`copart-scraper`).
- Any logic shared between the Next.js app and the worker must live as plain ESM in `copart-admin/shared/*.mjs`.
- API keys must be stored only as SHA-256 hashes (`keyHash`), never plaintext; raw tokens are returned once on creation.
- Scopes are strictly bounded by the creator's role (`viewer`: `read`; `operator`: `read`, `write`, `jobs`; `admin`: all).
- On-demand refresh lot numbers must be strictly validated (`/^\d{5,12}$/`, max 50 per request) before ever reaching the scraper CLI.
- All v1 endpoints use a uniform JSON envelope (`{ data, meta?, requestId }` on success; `{ error: { code, message, details? }, requestId }` on failure), standard rate-limit headers, and CORS support.

## Approaches Considered

1. **Separate standalone API service (FastAPI / Express)**
   - *Trade-off:* Clean language boundary, but duplicates database schema/models, auth, filter translation, alert/webhook logic, and adds another container and deployment target.
2. **Versioned `/api/v1` inside `copart-admin` + scraper `lot` subcommand (Selected)**
   - *Trade-off:* Reuses the exact Prisma schema, shared filter/alert/notify modules, Postgres connection, and existing Vercel + VPS/Docker deploy pipeline with zero extra services to operate. Cleanly separates external API contracts (`/api/v1/*`) from internal UI routes (`/api/*`).
3. **Live proxy directly to Copart on every API request**
   - *Trade-off:* Always fresh, but slow (seconds per request), fragile against bot challenges, and impossible to search/aggregate across 462k lots. Hybrid Postgres-first + async on-demand refresh (`POST /api/v1/lots/:lotNumber/refresh`) gives millisecond reads and freshness when requested.

**Picked:** Approach 2 (versioned `/api/v1` inside `copart-admin` with Postgres-first reads and worker-backed on-demand lot refresh).

## Architecture & Key Decisions

### Data Model (`copart-admin/prisma/schema.prisma`)
- Add `ApiKey` (hashed key, display prefix, scopes, `rateLimitPerMin`, `lastUsedAt`, `expiresAt`, `revokedAt`).
- Add `ApiRequestLog` (key, user, method, path, status, `durationMs`, ip, userAgent, timestamp).
- Extend `Webhook` with optional `secret` (for HMAC-SHA256 signing) and `events` (`String[]`).
- Add indexes on `Lot` (`vin`, `[make, model]`, `yard`, `saleId`, `condition`, `titleType`) for fast API queries.

### Shared Query & Webhook Layer (`copart-admin/shared/`)
- Extend `filters.mjs` with additional safe filter fields (`model`, `trim`, `bodyStyle`, `condition`, `color`, `yard`, `saleId`, `vehicleType`, `seller`, `transmission`, `vin`, `hasBuyNow`, `hasImages`, `retailMin`, `retailMax`) and sort keys (`buyNow`, `minBid`).
- Extend `notify.mjs` to sign generic webhook deliveries with `X-Copart-Timestamp` and `X-Copart-Signature: sha256=<hmac>` when a webhook secret is configured.

### API Platform Layer (`copart-admin/src/lib/`)
- `api-auth.ts`: API key generation/hashing, Bearer / `X-API-Key` / session fallback authentication, scope enforcement, and role-to-scope ceilings.
- `rate-limit.ts`: Fixed-window per-key rate limiter returning standard rate-limit header metadata.
- `api-v1.ts`: `withApiV1` wrapper handling CORS, request IDs, auth, rate limiting, uniform JSON/error envelopes, and async request logging; plus shared lot/sale serializers.
- `openapi.ts`: Programmatic OpenAPI 3.1.0 spec builder covering all `/api/v1/*` endpoints.

### Scraper & Worker On-Demand Refresh
- `copart-scraper`: Add `Orchestrator.refresh_lots(lot_numbers)` and CLI subcommand `python -m copart lot <lot_number...>`.
- `copart-admin`: Add `refresh` job type in `src/lib/jobs.ts` and `worker/index.mjs`; prioritize queued `refresh` runs ahead of long batch jobs so on-demand API refreshes complete quickly.

### Admin UI & Interactive Docs
- `/api-keys` (inside `(app)` layout): Full API key lifecycle management + recent API usage table.
- `/docs` (publicly accessible page): Interactive OpenAPI explorer and live request runner with cURL/fetch snippets and API key or session auth support.

## Left to the Builder

- Exact styling details of `/api-keys` and `/docs`, matching the existing CSS token system in `globals.css`.
- Unit and route tests using Node's built-in `node:test` runner and Python `unittest` (no extra test framework dependencies required unless helpful).
