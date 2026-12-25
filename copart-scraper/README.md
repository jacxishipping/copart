# Copart Lot Scraper

Anti-detect, anti-bot Copart scraper that automatically harvests the full lot
catalog (vehicles, damage, title, bids, yard, images, auction dates) the moment
it starts.

Built against Copart's **live public API surface** captured by network sniffing —
no guessed endpoints, no HTML scraping of the search grid.

Ships with a read-only web dashboard for browsing the catalog, filtering lots,
and inspecting per-vehicle detail (galleries, damage panels, announcements):

```bash
.venv/bin/python -m copart dashboard      # http://127.0.0.1:8765
```

---

## How it works

Copart's search page is a Next.js app that talks to a Solr-backed JSON API. This
tool loads the real page once in a real Chrome browser (so cookies, TLS
fingerprint and bot signals are genuine), then issues the API calls **from inside
that page context** via `fetch()` with `credentials: 'include'`.

| Purpose | Endpoint |
| --- | --- |
| All upcoming sales | `GET /public/data/auctionsCalendarList` |
| Lot search (per yard / date) | `POST /public/lots/vehicle-finder-search-results` |
| Full lot detail record | `GET /public/data/lotdetails/solr/<lotNumber>` |
| Image gallery + engine video | `POST /public/data/lotdetails/solr/lot-images/` |
| Vehicle announcements | `GET /public/data/lot/<lotNumber>/vehicleAnnouncements` |
| Condition-report damage panels | `POST /public/data/lotdetails/damageDetails/<lotNumber>` |

The lot page at `/lot/<lotNumber>` is a client-rendered SPA with **no**
`__NEXT_DATA__` block. All of its data arrives from the JSON endpoints above, so
the scraper calls those directly instead of parsing HTML. This was verified by
capturing live traffic from a real lot page.

Because requests originate from a page on `copart.com`, they are same-origin:
no CORS preflight, no missing cookie, no obvious automation tell.

### Two-phase run

1. **Catalog phase** — discovers every upcoming sale from the live auction
   calendar (typically ~527 sales / ~229 yards), then pages the search API per
   yard at 50 lots per request. This is fast and captures the full field set:
   make, model, trim, year, VIN, damage, title type/state, odometer, engine,
   transmission, drive, fuel, color, keys, body style, current bid, buy-now,
   retail value, bid status, sale status, yard, auction date, thumbnail.
   Everything lands in SQLite immediately — the DB is the source of truth, so an
   interrupted run never loses data.
2. **Enrichment phase** — bounded (`enrich_max_lots`) and resumable pass over
   stored lots. For each lot it pulls the Solr detail record, the image gallery
   (with thumbnails, hi-res URLs and engine video), vehicle announcements, and
   the condition-report damage panels. The flat columns
   (`condition`, `secondary_damage`, `title_state`, `slug`, `seller`, …) are
   written back onto the row and the rich structures go into `extra`; the row's
   `detail_enriched` flag is set so a rerun skips it. Enrichment is runnable on
   its own with `python -m copart enrich`.

Filters are applied after the query, not only in SQL, so values like
`retail_value` stay clean. Everything lands in SQLite as it is fetched — the DB
is the source of truth, so an interrupted run never loses data.

### Field mapping notes

Copart's Solr payload uses short keys and a few are easy to misread. These were
verified against live records:

| Field | Meaning |
| --- | --- |
| `orr` | odometer **reading** (numeric) — not `ord`, which is the unit flag |
| `ord` | odometer unit flag: `ACTUAL` / `EXEMPT` / `NOT_ACTUAL` |
| `lad` | known/last auction date — `ad` is null for unscheduled lots, so use `ad or lad` |
| `ts` | **title** state (where the title was issued) |
| `locState` | physical **yard** state — can differ from `ts` |
| `yn` / `ynumb` | yard display name (`CA - VALLEJO`) / yard number (`855`) |
| `lcd` | condition (`RUNS AND DRIVES`, `ENHANCED VEHICLES`, …) |
| `sdd` | secondary damage |
| `stt` | title type code (`CT`, `PS`, `DV`, …) |
| `cr_damages` | condition-report panel list, fed to the damage API |

A lot can sit at a yard in one state while carrying a title from another — for
example lot `77057916` is at `CA - VALLEJO` with an Ohio (`OH`) title. Keeping
both columns means “where is it” and “who issued the title” stay separate.

---

### Anti-detect / anti-bot stack

- **patchright** (patched Playwright) driving the real Chrome binary
  (`channel="chrome"`) instead of bundled Chromium — no `navigator.webdriver`
  tell, proper CDP masking.
- Engine is switchable: `patchright` (default), `camoufox` (Firefox-based
  fingerprint spoofing), `vanilla` (Playwright + manual init script), or
  `cf_clearance` (FlareSolverr bridge).
- `--disable-blink-features=AutomationControlled`, no `--enable-automation`
  banner, realistic viewport/locale/timezone, persisted profile dir so cookies
  and clearance survive restarts.
- **Human jitter** between requests: randomized delay in `request_delay_s`
  (default 0.6–2.4 s) so traffic is not machine-regular.
- **Proxy rotation** every `rotate_proxy_every_n_requests` requests, with the
  browser restarted so the new proxy gets a clean fingerprint/exit-IP pairing.
- **Managed-challenge handling** (`copart/challenges.py`): detects challenge
  markers, waits the challenge out while emitting mouse movement, then escalates
  to proxy rotation + browser restart, bounded by `cf_block_restarts`. Optional
  FlareSolverr fallback.
- Same-origin in-page fetch means no separate HTTP client fingerprint to leak.

---

## Install

```bash
cd copart-scraper
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

Requires a real Chrome install for `channel="chrome"` (falls back to Playwright
Chromium if absent).

## Run

```bash
# one full catalog + enrichment pass
.venv/bin/python -m copart full --once

# continuous: full pass, then repeat every 6h
.venv/bin/python -m copart full

# cheap bid-change poll on known yards
.venv/bin/python -m copart incremental --once
.venv/bin/python -m copart incremental --interval 600

# phase-2 detail enrichment only (bounded, resumable)
.venv/bin/python -m copart enrich --max-lots 500

# keep enriching until every stored lot is done
.venv/bin/python -m copart enrich --loop

# on-demand live fetch + full enrichment for one or more specific lot numbers
.venv/bin/python -m copart lot 77057916 67277156
```

### Export

```bash
.venv/bin/python -m copart export --format json   --out lots.json
.venv/bin/python -m copart export --format csv    --out lots.csv
.venv/bin/python -m copart export --format sqlite --out snapshot.db

# progress / coverage report
.venv/bin/python -m copart stats

# read-only web dashboard (http://127.0.0.1:8765)
.venv/bin/python -m copart dashboard
.venv/bin/python -m copart dashboard --port 9000 --host 0.0.0.0

# filtered
.venv/bin/python -m copart export --format csv --out toyotas.csv \
  --query "SELECT lot_number,make,model,year,current_bid,damage,yard FROM lots WHERE make='TOYOTA'"
```

---

## Configuration (`config.json`)

| Key | Default | Meaning |
| --- | --- | --- |
| `engine` | `patchright` | `patchright` \| `camoufox` \| `vanilla` \| `cf_clearance` |
| `headless` | `true` | Run without a visible window |
| `nav_timeout_ms` | `45000` | Page navigation timeout |
| `cf_wait_ms` | `20000` | Max wait for a managed challenge to clear |
| `proxy_server` | `null` | Single proxy `http://user:pass@host:port` |
| `proxy_pool` | `[]` | List of proxies to rotate through |
| `rotate_proxy_every_n_requests` | `120` | Rotation cadence |
| `request_delay_s` | `[0.6,2.4]` | Human jitter range between requests |
| `max_lot_workers` | `4` | Concurrent yard workers |
| `enrich_details` | `true` | Enable phase-2 lot-detail enrichment |
| `enrich_max_lots` | `2000` | Lots to enrich per run (resumable) |
| `enrich_workers` | `6` | Concurrent lot-detail fetches |
| `image_dl` | `false` | Also download gallery images into `data/images/` |
| `image_dl` | `false` | Download lot images to `data/images` |
| `max_retries` | `4` | Per-request retries |
| `cf_block_restarts` | `6` | Browser restarts before a run gives up |
| `log_level` | `INFO` | Logging level |
| `flaresolverr_url` | `null` | FlareSolverr endpoint for `cf_clearance` |

---

## Data model (`data/copart.db`, SQLite + WAL)

`sales` — one row per auction sale
`sale_id, sale_date, yard_number, yard_name, state, sale_status, inventory_count, scraped_at`

`lots` — one row per vehicle (upserted, so reruns refresh rather than duplicate)

Catalog columns:
`lot_number, sale_id, auction_date, yard, yard_name, yard_state, title_type,
title_state, damage, odometer, year, make, model, trim, body_style, engine,
drive, transmission, fuel, color, keys_present, current_bid, buy_now,
retail_value, min_bid, special_bid, bid_status, sale_status, image_count,
images, vin, lot_url, scraped_at`

Detail columns (filled by enrichment):
`condition, secondary_damage, title_state, vehicle_type, slug, seller,
cylinders, lot_description, exterior_color, interior_color, detail_enriched`

Rich nested detail lives in `extra` as JSON: `damage_details` (per-panel list),
`damage_groups`, `cr_damages`, `announcements`, `engine_video`, `image_hires`,
`image_thumbs`, `odometer_uom`, `reserve_met`, `lot_sold`.

Note `yard_state` is where the vehicle physically sits, while `title_state` is
the state that issued the title — they often differ.

`bids` — bid history / observed movements
`lot_number, ts, amount, bidder_type, raw`

`meta` — run bookkeeping.

Indexed on `sale_id`, `make`, `auction_date`, `yard_state`, `detail_enriched`.

Read the DB with the project's own storage layer (some sandboxes block the
`sqlite3` CLI from opening DBs under the agent state directory):

```bash
.venv/bin/python -c "
from copart.storage import Store
s = Store('data/copart.db')
print('lots:', s.lot_count())
for r in s._query(\"SELECT make, COUNT(*) c FROM lots GROUP BY make ORDER BY c DESC LIMIT 10\")[0]:
    print(r)
"
```

---

## Layout

```
copart/
  browser.py       # engine launch, persistent profile, proxy wiring
  challenges.py    # managed-challenge detection + escalation
  fetcher.py       # in-page fetch (GET/POST), retries, rate control
  scraper.py       # calendar discovery, Solr lot search, detail merge, bid polling
  orchestrator.py  # two-phase run ownership, enrichment pass, incremental mode
  storage.py       # SQLite schema + upserts + exports
  images.py        # image downloader
  models.py        # Sale / Lot / Bid
  proxy.py         # proxy pool rotation
  config.py        # settings + JSON loader
  dashboard.py     # read-only web UI (stdlib HTTP server, no deps)
  cli.py           # full / incremental / enrich / export / stats / dashboard
data/
  copart.db        # SQLite database
  state/           # browser profile, run state
  images/          # downloaded lot images
```

---

## Operational notes

- A full catalog pass over ~229 yards takes roughly an hour at default
  concurrency; the DB grows continuously so you can query mid-run.
- Detail enrichment costs 3-4 requests per lot and runs ~2-3 lots/s at
  `enrich_workers: 6`. Full-catalog enrichment is therefore a long resumable
  job (tens of hours for ~400k lots), not a quick pass. Run it in bounded
  slices (`enrich --max-lots`) or leave `enrich --loop` running in the
  background; progress survives restart because finished lots are flagged.
- `yard <n> total lots: 0` is normal — the calendar lists some sales whose
  inventory is not yet published.
- If you see `challenge persists after N escalations`, add proxies
  (`proxy_pool`) — datacenter IPs get managed-challenged far more than
  residential ones.
- Enrichment is deliberately bounded. Raise `enrich_max_lots` or run `full`
  repeatedly to walk through the whole catalog over several passes; already
  enriched lots are skipped.
- Be a good citizen: keep the delay range and rotation cadence sane, and respect
  Copart's terms and any applicable law in your jurisdiction.
