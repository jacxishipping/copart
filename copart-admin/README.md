# Copart Admin

Admin panel for the Copart catalog: browse 462k lots, run scraper jobs, and
control schedules. Postgres-backed, so it runs the same on Vercel or a VPS.

## Architecture

Two processes share one Postgres database:

```
┌──────────────┐        ┌──────────────┐        ┌──────────────┐
│   Next.js    │        │   Worker     │        │  Browserless │
│   (panel)    │        │  (jobs)      │        │   (Chrome)   │
│              │        │              │        │              │
│  reads data  │        │ claims runs  │        │  CDP endpoint│
│  enqueues    │───────▶│ executes     │───────▶│              │
│  jobs        │        │ scraper      │        │              │
└──────┬───────┘        └──────┬───────┘        └──────────────┘
       │                       │
       └───────────┬───────────┘
                   ▼
             ┌──────────┐
             │ Postgres │
             └──────────┘
```

**Why the split:** Vercel cannot run headless Chrome and cannot keep a cron
process alive. The panel is deployable there as a pure Next.js app; the worker
and Browserless go on a VPS, Docker host, or Fly. Point both at the same
`DATABASE_URL` and the queue works across hosts.

## Deploy on a VPS / Docker (full functionality)

```bash
cp .env.example .env
#   set AUTH_SECRET   -> openssl rand -base64 48
#   set POSTGRES_PASSWORD

docker compose up -d --build

# create the schema and your first admin
docker compose run --rm panel npx prisma db push
docker compose run --rm panel node scripts/seed-admin.mjs you@example.com 'a-long-password'
```

Panel on `:3001`, Browserless on `:3000`. The worker connects to Browserless
over the compose network — no public exposure needed.

## Deploy on Vercel (panel only)

1. Import the repo, set the root directory to `copart-admin`.
2. Environment variables: `DATABASE_URL` (Neon/Supabase/Vercel Postgres) and
   `AUTH_SECRET` (32+ chars).
3. Push the schema and seed an admin from your machine:
   ```bash
   DATABASE_URL='postgres://…' npx prisma db push
   DATABASE_URL='postgres://…' node scripts/seed-admin.mjs you@example.com 'password'
   ```
4. Deploy. Browse, search, and inspect lots work.

Jobs will queue but nothing executes them — there is no worker on Vercel. Run
the worker somewhere persistent against the same database:

```bash
DATABASE_URL='postgres://…' BROWSERLESS_URL='wss://chrome.browserless.io?token=…' \
SCRAPER_DIR=/path/to/copart-scraper node copart-admin/worker/index.mjs
```

## Importing the existing catalog

The scraper writes SQLite. Copy it into Postgres once, then both hosts have
the data:

```bash
node scripts/import-sqlite.mjs /path/to/copart.db
```

~462k lots take a few minutes. It is idempotent (upserts on `lotNumber`), so
re-running is safe.

**Note on sale references:** 13,754 lots carry a `sale_id` with no matching
row in `sales` (1,803 distinct orphan ids — the scraper stores internal ids
there). The importer sets those to `NULL` and prints the count rather than
inventing sale records, so the foreign key stays truthful.

## Jobs

Job names map to scraper subcommands through an allowlist in `src/lib/jobs.ts`
and `worker/index.mjs`. User input never becomes part of a command; only
bounded numbers (`maxYards`, `maxLots`) are passed through as flags.

| Job | Command | Purpose |
|---|---|---|
| `catalog` | `python -m copart full --once` | Walk every yard |
| `incremental` | `python -m copart incremental --once` | Refresh changed lots |
| `enrich` | `python -m copart enrich --loop` | Images + damage panels |

One active run per job name is enforced in `enqueue()`. The worker recovers
runs abandoned by a dead worker after 12 hours, enforces a per-job timeout,
and streams logs into `JobRun.log` (last 60 KB) so the UI can show progress.

### Schedules

Schedules are stored on `Job` (`cron`, `enabled`) and matched by a small 5-field
UTC matcher (`cronMatches`). On Vercel, drive it from Vercel Cron hitting an
endpoint; on a VPS, the worker can loop it.

## Auth

- Passwords: bcrypt, cost 12.
- Sessions: HttpOnly, SameSite=Lax, signed JWT cookie bound to a `Session` row.
  The row is authoritative — logout deletes it and the cookie stops working.
  Max age 12h.
- Roles: `viewer` (read), `operator` (run/cancel jobs, read settings),
  `admin` (users, schedules, settings writes, audit log).
- Pages check roles server-side, not just the API — a viewer hitting `/users`
  sees a refusal, not a broken form.
- Every login, logout, job start, user change, and settings write is audited.

`AUTH_SECRET` must be at least 32 characters or auth throws on purpose.

## Safety properties worth keeping

- `SORTABLE` allowlist in `api/lots/route.ts` — `?sort=` cannot reach SQL.
- `perPage` clamped to 200.
- Settings writes restricted to an `ALLOWED` key set.
- Last-admin protection on demote and delete.
- The scraper logs the CDP host but strips the query string, so Browserless
  tokens never land in logs.

## Remote browser support

Setting `BROWSERLESS_URL` (or `CDP_URL`) makes the scraper connect over CDP
instead of launching Chrome. Verified against a real Chromium endpoint: it
navigates, reads titles, and keeps `navigator.webdriver` undefined.

## Scripts

```bash
npm run dev        # develop
npm run build      # production build
npm run start      # serve
npx tsc --noEmit   # typecheck
```
