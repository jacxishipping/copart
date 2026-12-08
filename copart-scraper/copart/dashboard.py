"""Minimal read-only web dashboard over data/copart.db.

Single file, stdlib HTTP server, no build step and no extra dependencies.
Intended for local use:  python -m copart.dashboard --port 8765
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DB = BASE_DIR / "data" / "copart.db"
# Full-project archive offered for download from the header.
ZIP_PATH = BASE_DIR.parent / "copart-scraper-full.zip"

# Columns safe to sort on (guards against SQL injection through ?sort=).
SORTABLE = {
    "auction_date", "current_bid", "retail_value", "odometer", "year",
    "make", "model", "yard_state", "damage", "lot_number", "image_count",
    "detail_enriched", "buy_now",
}


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=5)
    conn.row_factory = sqlite3.Row
    return conn


def _int(v, default, lo, hi):
    try:
        return max(lo, min(hi, int(v)))
    except (TypeError, ValueError):
        return default


def search(params: dict) -> dict:
    """Filtered, sorted, paginated lot list."""
    q = (params.get("q", [""])[0] or "").strip()
    make = params.get("make", [""])[0]
    state = params.get("state", [""])[0]
    damage = params.get("damage", [""])[0]
    condition = params.get("condition", [""])[0]
    enriched = params.get("enriched", [""])[0]
    sort = params.get("sort", ["auction_date"])[0]
    direction = "ASC" if params.get("dir", ["desc"])[0] == "asc" else "DESC"
    page = _int(params.get("page", ["1"])[0], 1, 1, 10_000)
    per = _int(params.get("per", ["50"])[0], 50, 10, 200)
    if sort not in SORTABLE:
        sort = "auction_date"

    where, args = [], []
    if q:
        like = f"%{q}%"
        where.append("(lot_number LIKE ? OR vin LIKE ? OR make LIKE ?"
                     " OR model LIKE ? OR trim LIKE ?"
                     " OR lot_description LIKE ?)")
        args += [like, like, like, like, like, like]
    for col, val in (("make", make), ("yard_state", state),
                     ("damage", damage), ("condition", condition)):
        if val:
            where.append(f"{col} = ?")
            args.append(val)
    if enriched == "1":
        where.append("detail_enriched = 1")
    elif enriched == "0":
        where.append("COALESCE(detail_enriched, 0) = 0")
    # Copart uses -1 as a "no value" sentinel; never show or sort on it.
    num_expr = {
        c: f"CASE WHEN {c} < 0 THEN 0 ELSE {c} END"
        for c in ("retail_value", "min_bid", "current_bid", "buy_now")
    }
    order = num_expr.get(sort, sort)
    clause = (" WHERE " + " AND ".join(where)) if where else ""

    conn = connect()
    try:
        total = conn.execute(
            f"SELECT COUNT(*) FROM lots{clause}", args).fetchone()[0]
        rows = conn.execute(
            "SELECT lot_number, year, make, model, trim, damage, condition,"
            f" odometer, {num_expr['current_bid']} AS current_bid,"
            f" {num_expr['retail_value']} AS retail_value,"
            " auction_date, yard_name,"
            " yard_state, title_type, image_count, detail_enriched"
            f" FROM lots{clause}"
            f" ORDER BY {order} {direction} NULLS LAST"
            " LIMIT ? OFFSET ?",
            args + [per, (page - 1) * per],
        ).fetchall()
    finally:
        conn.close()

    return {
        "total": total,
        "page": page,
        "per": per,
        "pages": max(1, -(-total // per)),
        "rows": [dict(r) for r in rows],
    }


def facets() -> dict:
    """Filter dropdown values, limited to meaningful ones."""
    conn = connect()
    try:
        makes = conn.execute(
            "SELECT make, COUNT(*) c FROM lots WHERE make <> ''"
            " GROUP BY make ORDER BY c DESC LIMIT 60").fetchall()
        states = conn.execute(
            "SELECT yard_state, COUNT(*) c FROM lots WHERE yard_state <> ''"
            " GROUP BY yard_state ORDER BY c DESC LIMIT 60").fetchall()
        damages = conn.execute(
            "SELECT damage, COUNT(*) c FROM lots WHERE damage <> ''"
            " GROUP BY damage ORDER BY c DESC LIMIT 40").fetchall()
        conds = conn.execute(
            "SELECT condition, COUNT(*) c FROM lots"
            " WHERE condition <> '' GROUP BY condition"
            " ORDER BY c DESC LIMIT 30").fetchall()
    finally:
        conn.close()
    return {
        "makes": [dict(r) for r in makes],
        "states": [dict(r) for r in states],
        "damages": [dict(r) for r in damages],
        "conditions": [dict(r) for r in conds],
    }


def stats() -> dict:
    """KPI summary for the header cards."""
    conn = connect()
    try:
        one = lambda s: conn.execute(s).fetchone()[0]  # noqa: E731
        lots = one("SELECT COUNT(*) FROM lots")
        enriched = one(
            "SELECT COUNT(*) FROM lots WHERE detail_enriched = 1")
        sales = one("SELECT COUNT(*) FROM sales")
        yards = one(
            "SELECT COUNT(DISTINCT yard) FROM lots WHERE yard <> ''")
        imgs = one(
            "SELECT COUNT(*) FROM lots WHERE image_count > 0")
        dated = one(
            "SELECT COUNT(*) FROM lots WHERE auction_date <> ''"
            " AND auction_date IS NOT NULL")
        odo = one(
            "SELECT COUNT(*) FROM lots WHERE odometer <> ''"
            " AND odometer IS NOT NULL")
        bid = one(
            "SELECT COALESCE(SUM(current_bid),0) FROM lots")
        last = one(
            "SELECT MAX(scraped_at) FROM lots")
    finally:
        conn.close()
    pct = lambda n: round(100.0 * n / lots, 1) if lots else 0.0  # noqa: E731
    return {
        "lots": lots, "enriched": enriched, "sales": sales, "yards": yards,
        "lots_with_images": imgs, "sum_current_bid": bid,
        "last_scraped": last,
        "coverage": {
            "auction_date": pct(dated),
            "odometer": pct(odo),
            "images": pct(imgs),
            "enriched": pct(enriched),
        },
    }


def lot(lot_number: str) -> dict | None:
    conn = connect()
    try:
        r = conn.execute(
            "SELECT * FROM lots WHERE lot_number = ?", (lot_number,)
        ).fetchone()
    finally:
        conn.close()
    if not r:
        return None
    d = dict(r)
    try:
        d["images"] = json.loads(d.get("images") or "[]")
    except ValueError:
        d["images"] = []
    try:
        d["extra"] = json.loads(d.get("extra") or "{}")
    except ValueError:
        d["extra"] = {}
    # Drop internals that are large and not useful in the UI.
    d["extra"].pop("cr_damages", None)
    return d


def sales() -> list[dict]:
    conn = connect()
    try:
        rows = conn.execute(
            "SELECT sale_id, sale_date, yard_number, yard_name, state,"
            " inventory_count, sale_status FROM sales"
            " ORDER BY sale_date DESC LIMIT 200").fetchall()
    finally:
        conn.close()
    return [dict(r) for r in rows]


class Handler(BaseHTTPRequestHandler):
    server_version = "copart-dashboard"

    def log_message(self, fmt, *a):  # quieter console
        pass

    def _send(self, code: int, body: bytes, ctype: str):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj, code: int = 200):
        self._send(code, json.dumps(obj).encode(), "application/json")

    def _stream_file(self, p: Path):
        """Stream a file from disk without loading it into memory."""
        try:
            size = p.stat().st_size
        except OSError:
            self._json({"error": "not found"}, 404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/zip")
        self.send_header("Content-Length", str(size))
        self.send_header("Content-Disposition",
                         f'attachment; filename="{p.name}"')
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        with p.open("rb") as fh:
            while True:
                chunk = fh.read(262144)
                if not chunk:
                    break
                self.wfile.write(chunk)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        params = urllib.parse.parse_qs(parsed.query)
        try:
            if path == "/":
                self._send(200, HTML.encode(), "text/html; charset=utf-8")
            elif path == "/download/full.zip":
                self._stream_file(ZIP_PATH)
            elif path == "/api/stats":
                self._json(stats())
            elif path == "/api/facets":
                self._json(facets())
            elif path == "/api/lots":
                self._json(search(params))
            elif path == "/api/sales":
                self._json(sales())
            elif path.startswith("/api/lot/"):
                d = lot(path.rsplit("/", 1)[-1])
                self._json(d or {"error": "not found"},
                           200 if d else 404)
            else:
                self._json({"error": "not found"}, 404)
        except Exception as e:  # keep the server alive, report the error
            self._json({"error": f"{type(e).__name__}: {e}"}, 500)


HTML = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Copart Scraper</title>
<style>
  :root{
    --bg:#0f1115; --panel:#171a21; --line:#252a34; --line2:#2f3644;
    --fg:#e6e9ef; --dim:#8b93a3; --accent:#4f8cff; --good:#35c48b;
    --warn:#e0a447;
  }
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--fg);
    font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
  a{color:var(--accent);text-decoration:none}
  header{position:sticky;top:0;z-index:10;background:rgba(15,17,21,.92);
    backdrop-filter:blur(8px);border-bottom:1px solid var(--line);
    padding:14px 24px;display:flex;align-items:center;gap:16px;flex-wrap:wrap}
  .brand{font-weight:600;letter-spacing:.2px}
  .brand span{color:var(--dim);font-weight:400;margin-left:8px;font-size:13px}
  main{padding:20px 24px 60px;max-width:1500px;margin:0 auto}
  .kpis{display:grid;gap:12px;margin-bottom:18px;
    grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
  .kpi{background:var(--panel);border:1px solid var(--line);
    border-radius:10px;padding:14px 16px}
  .kpi .v{font-size:22px;font-weight:600;font-variant-numeric:tabular-nums}
  .kpi .l{color:var(--dim);font-size:11.5px;text-transform:uppercase;
    letter-spacing:.6px;margin-top:3px}
  .kpi .s{color:var(--dim);font-size:12px;margin-top:2px}
  .bar{height:3px;background:var(--line2);border-radius:2px;margin-top:8px;
    overflow:hidden}
  .bar i{display:block;height:100%;background:var(--accent)}
  .controls{display:flex;gap:8px;flex-wrap:wrap;align-items:center;
    margin-bottom:14px}
  input,select,button{background:var(--panel);color:var(--fg);
    border:1px solid var(--line2);border-radius:8px;padding:8px 11px;
    font:inherit;font-size:13px}
  input:focus,select:focus{outline:none;border-color:var(--accent)}
  input[type=search]{min-width:260px;flex:1}
  button{cursor:pointer}
  .btn{display:inline-block;padding:7px 12px;border-radius:7px;
    border:1px solid var(--line2);background:var(--panel);color:var(--fg);
    font-size:12.5px;font-weight:500;white-space:nowrap}
  .btn:hover{border-color:var(--accent);color:var(--accent)}
  button:hover{border-color:var(--accent)}
  button.primary{background:var(--accent);border-color:var(--accent);
    color:#fff;font-weight:500}
  .wrap{background:var(--panel);border:1px solid var(--line);
    border-radius:10px;overflow:auto;
    max-height:calc(100vh - 275px);min-height:240px}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{text-align:left;padding:9px 12px;border-bottom:1px solid var(--line);
    white-space:nowrap}
  th{color:var(--dim);font-weight:500;font-size:11.5px;
    text-transform:uppercase;letter-spacing:.5px;position:sticky;top:0;z-index:2;
    background:var(--panel);cursor:pointer;user-select:none;
    box-shadow:0 1px 0 var(--line)}
  th:hover{color:var(--fg)}
  th .arrow{opacity:.55;font-size:10px}
  tbody tr:hover{background:#1d212a}
  td.num{text-align:right;font-variant-numeric:tabular-nums}
  tbody tr{cursor:pointer}
  .pill{display:inline-block;padding:1px 7px;border-radius:20px;
    font-size:11px;border:1px solid var(--line2);color:var(--dim)}
  .pill.ok{color:var(--good);border-color:#245c45}
  .muted{color:var(--dim)}
  .pager{display:flex;justify-content:space-between;align-items:center;
    padding:12px 14px;font-size:13px;color:var(--dim);flex-wrap:wrap;gap:10px}
  .pager .btns{display:flex;gap:6px}
  .pager button:disabled{opacity:.35;cursor:default}
  /* detail drawer */
  .scrim{position:fixed;inset:0;background:rgba(0,0,0,.55);opacity:0;
    pointer-events:none;transition:opacity .16s;z-index:20}
  .scrim.on{opacity:1;pointer-events:auto}
  .drawer{position:fixed;top:0;right:0;height:100%;width:min(760px,95vw);
    background:var(--bg);border-left:1px solid var(--line);
    transform:translateX(102%);transition:transform .18s ease;z-index:21;
    overflow-y:auto}
  .drawer.on{transform:none}
  .dhead{position:sticky;top:0;background:var(--bg);
    border-bottom:1px solid var(--line);padding:16px 20px;
    display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
  .dhead h2{margin:0;font-size:17px}
  .dbody{padding:18px 20px 60px}
  .gal{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));
    gap:8px;margin:10px 0 18px}
  .gal img{width:100%;height:110px;object-fit:cover;border-radius:8px;
    border:1px solid var(--line);background:#0b0d11;cursor:zoom-in}
  .gal img:hover{border-color:var(--accent)}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));
    gap:10px 22px;margin-bottom:20px}
  .f{padding:7px 0;border-bottom:1px solid var(--line)}
  .f .k{color:var(--dim);font-size:11px;text-transform:uppercase;
    letter-spacing:.5px}
  .f .v{font-size:13.5px;margin-top:1px;word-break:break-word}
  h3{margin:22px 0 8px;font-size:13px;text-transform:uppercase;
    letter-spacing:.7px;color:var(--dim);font-weight:500}
  .dmg{display:grid;grid-template-columns:1fr auto auto;gap:6px 12px;
    font-size:13px;align-items:center}
  .dmg .sev{color:var(--warn);font-size:12px}
  .dmg .area{color:var(--dim);font-size:11px;text-transform:uppercase}
  .tags{display:flex;gap:6px;flex-wrap:wrap;margin-top:4px}
  .tag{background:#1d2430;border:1px solid var(--line2);border-radius:6px;
    padding:3px 9px;font-size:12px}
  .tag.crit{border-color:#6b4a20;color:var(--warn)}
  .empty{padding:40px;text-align:center;color:var(--dim)}
  .spin{padding:24px;text-align:center;color:var(--dim)}
  @media(max-width:640px){
    .wrap{max-height:none}
    input[type=search]{min-width:100%}
  }
</style>
</head>
<body>
<header>
  <div class="brand">Copart Scraper <span>local catalog</span></div>
  <div style="flex:1"></div>
  <div class="muted" id="lastrun"></div>
  <a class="btn" href="/download/full.zip" download>Download full zip</a>
</header>

<main>
  <div class="kpis" id="kpis"></div>

  <div class="controls">
    <input type="search" id="q" placeholder="Search lot, VIN, model, description…">
    <select id="make"><option value="">All makes</option></select>
    <select id="state"><option value="">All yards</option></select>
    <select id="damage"><option value="">Any damage</option></select>
    <select id="condition"><option value="">Any condition</option></select>
    <select id="enriched">
      <option value="">All lots</option>
      <option value="1">Enriched only</option>
      <option value="0">Not enriched</option>
    </select>
    <button class="primary" id="go">Search</button>
    <button id="reset">Reset</button>
  </div>

  <div class="wrap">
    <table>
      <thead><tr id="head"></tr></thead>
      <tbody id="rows"><tr><td class="spin">Loading…</td></tr></tbody>
    </table>
    <div class="pager">
      <div id="count" class="muted"></div>
      <div class="btns">
        <button id="prev">← Prev</button>
        <span id="pinfo" class="muted"></span>
        <button id="next">Next →</button>
      </div>
    </div>
  </div>
</main>

<div class="scrim" id="scrim"></div>
<aside class="drawer" id="drawer">
  <div class="dhead">
    <div><h2 id="dtitle">Lot</h2><div class="muted" id="dsub"></div></div>
    <button id="dclose">Close</button>
  </div>
  <div class="dbody" id="dbody"></div>
</aside>

<script>
const $ = s => document.querySelector(s);
const money = v => (v === null || v === undefined || v === 0) ? '—'
  : '$' + Number(v).toLocaleString(undefined,{maximumFractionDigits:0});
const num = v => (v === null || v === undefined || v === '') ? '—'
  : Number(v).toLocaleString();
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => (
  {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date = s => s ? String(s).replace('T',' ').slice(0,16) : '—';

let state = {page:1, per:50, sort:'auction_date', dir:'desc'};

const COLS = [
  ['lot_number','Lot'],['year','Year'],['make','Make'],['model','Model'],
  ['damage','Damage'],['condition','Condition'],['odometer','Miles'],
  ['current_bid','Bid'],['retail_value','Value'],['auction_date','Auction'],
  ['yard_name','Yard'],['detail_enriched','Detail'],
];

function renderHead(){
  $('#head').innerHTML = COLS.map(([k,label]) => {
    const active = state.sort === k;
    const arrow = active ? (state.dir === 'asc' ? '▲' : '▼') : '';
    return `<th data-k="${k}">${label} <span class="arrow">${arrow}</span></th>`;
  }).join('');
  $('#head').querySelectorAll('th').forEach(th => {
    th.onclick = () => {
      const k = th.dataset.k;
      if (state.sort === k) state.dir = state.dir === 'asc' ? 'desc' : 'asc';
      else { state.sort = k; state.dir = 'desc'; }
      state.page = 1; load();
    };
  });
}

async function loadStats(){
  const s = await (await fetch('/api/stats')).json();
  const c = s.coverage;
  const card = (v,l,sub,pct) => `<div class="kpi">
    <div class="v">${v}</div><div class="l">${l}</div>
    ${sub ? `<div class="s">${sub}</div>` : ''}
    ${pct !== undefined ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}
  </div>`;
  $('#kpis').innerHTML =
    card(num(s.lots), 'Lots', `${num(s.sales)} sales · ${num(s.yards)} yards`) +
    card(num(s.enriched), 'Enriched', `${c.enriched}% of catalog`, c.enriched) +
    card(c.auction_date + '%', 'Have date', 'coverage', c.auction_date) +
    card(c.odometer + '%', 'Have miles', 'coverage', c.odometer) +
    card(c.images + '%', 'With images', `${num(s.lots_with_images)} lots`, c.images) +
    card(money(s.sum_current_bid), 'Sum of bids', 'across catalog');
  $('#lastrun').textContent = s.last_scraped
    ? 'last scraped ' + date(s.last_scraped) : '';
}

async function loadFacets(){
  const f = await (await fetch('/api/facets')).json();
  const fill = (sel, items, key) => {
    const el = $(sel);
    el.innerHTML = el.querySelector('option').outerHTML +
      items.map(i => `<option value="${esc(i[key])}">${esc(i[key])}
        (${num(i.c)})</option>`).join('');
  };
  fill('#make', f.makes, 'make');
  fill('#state', f.states, 'yard_state');
  fill('#damage', f.damages, 'damage');
  fill('#condition', f.conditions, 'condition');
}

function params(){
  const p = new URLSearchParams();
  p.set('page', state.page); p.set('per', state.per);
  p.set('sort', state.sort); p.set('dir', state.dir);
  const q = $('#q').value.trim(); if (q) p.set('q', q);
  for (const id of ['make','state','damage','condition','enriched']){
    const v = $('#'+id).value; if (v) p.set(id, v);
  }
  return p;
}

async function load(){
  renderHead();
  $('#rows').innerHTML = '<tr><td class="spin">Loading…</td></tr>';
  const r = await (await fetch('/api/lots?' + params())).json();
  if (r.error){ $('#rows').innerHTML =
    `<tr><td class="empty">${esc(r.error)}</td></tr>`; return; }
  if (!r.rows.length){
    $('#rows').innerHTML =
      '<tr><td class="empty">No lots match those filters.</td></tr>';
  } else {
    $('#rows').innerHTML = r.rows.map(x => `<tr data-lot="${esc(x.lot_number)}">
      <td>${esc(x.lot_number)}</td>
      <td>${esc(x.year)}</td>
      <td>${esc(x.make)}</td>
      <td>${esc(x.model)} ${x.trim ? '<span class="muted">'+esc(x.trim)+'</span>' : ''}</td>
      <td>${esc(x.damage || '—')}</td>
      <td>${esc(x.condition || '—')}</td>
      <td class="num">${num(x.odometer)}</td>
      <td class="num">${money(x.current_bid)}</td>
      <td class="num">${money(x.retail_value)}</td>
      <td>${date(x.auction_date)}</td>
      <td>${esc(x.yard_name || x.yard_state || '—')}</td>
      <td>${x.detail_enriched ? '<span class="pill ok">yes</span>'
            : '<span class="pill">no</span>'}</td>
    </tr>`).join('');
    $('#rows').querySelectorAll('tr[data-lot]').forEach(tr => {
      tr.onclick = () => openLot(tr.dataset.lot);
    });
  }
  $('#count').textContent = `${num(r.total)} lots · page ${r.page} of ${num(r.pages)}`;
  $('#pinfo').textContent = `${r.page} / ${num(r.pages)}`;
  $('#prev').disabled = r.page <= 1;
  $('#next').disabled = r.page >= r.pages;
  state.pages = r.pages;
}

async function openLot(id){
  $('#drawer').classList.add('on'); $('#scrim').classList.add('on');
  $('#dtitle').textContent = 'Lot ' + id;
  $('#dsub').textContent = '';
  $('#dbody').innerHTML = '<div class="spin">Loading…</div>';
  const d = await (await fetch('/api/lot/' + encodeURIComponent(id))).json();
  if (d.error){ $('#dbody').innerHTML =
    `<div class="empty">${esc(d.error)}</div>`; return; }
  const ex = d.extra || {};
  $('#dtitle').textContent =
    `${d.year || ''} ${d.make || ''} ${d.model || ''}`.trim() || ('Lot ' + id);
  $('#dsub').textContent = [d.lot_number,
    d.lot_description, d.condition].filter(Boolean).join(' · ');

  const field = (k, v) => v === null || v === undefined || v === ''
    ? '' : `<div class="f"><div class="k">${k}</div><div class="v">${esc(v)}</div></div>`;

  const imgs = (d.images || []).map(u =>
    `<img loading="lazy" src="${esc(u)}" referrerpolicy="no-referrer"
       onclick="window.open('${esc(u)}','_blank')">`).join('');

  const dmg = (ex.damage_details || []).map(x =>
    `<div class="dmg"><div>${esc(x.panel)}</div>
      <div class="sev">${esc(x.severity || '')}</div>
      <div class="area">${esc(x.area || '')}</div></div>`).join('');

  const ann = ex.announcements || {};
  const tags = [].concat(
    (ann.critical_announcements || []).map(t => [t, 'crit']),
    (ann.general_announcements || []).map(t => [t, ''])
  ).map(([t, c]) => `<span class="tag ${c}">${esc(t)}</span>`).join('');

  const vid = (ex.engine_video || [])[0];

  $('#dbody').innerHTML = `
    <div class="grid">
      ${field('Current bid', money(d.current_bid))}
      ${field('Buy now', money(d.buy_now))}
      ${field('Est. value', money(d.retail_value))}
      ${field('Min bid', money(d.min_bid))}
      ${field('Auction', date(d.auction_date))}
      ${field('Bid status', d.bid_status)}
      ${field('Yard', d.yard_name)}
      ${field('Yard state', d.yard_state)}
      ${field('Title state', d.title_state)}
      ${field('Title type', d.title_type)}
      ${field('Odometer', d.odometer ? num(d.odometer) + ' ' +
        (ex.odometer_uom || 'mi') : '')}
      ${field('Damage', d.damage)}
      ${field('Secondary damage', d.secondary_damage)}
      ${field('Condition', d.condition)}
      ${field('Keys', d.keys_present)}
      ${field('Engine', d.engine)}
      ${field('Cylinders', d.cylinders)}
      ${field('Drive', d.drive)}
      ${field('Transmission', d.transmission)}
      ${field('Fuel', d.fuel)}
      ${field('Exterior', d.exterior_color || d.color)}
      ${field('Interior', d.interior_color)}
      ${field('Body style', d.body_style)}
      ${field('Vehicle type', d.vehicle_type)}
      ${field('Seller', d.seller && d.seller.startsWith('http') ? '' : d.seller)}
      ${field('VIN', d.vin)}
      ${field('Sale status', d.sale_status)}
      ${field('Scraped', date(d.scraped_at))}
    </div>
    ${vid ? `<h3>Engine video</h3>
      <video controls preload="none" style="width:100%;border-radius:8px;
        border:1px solid var(--line)" src="${esc(vid)}"></video>` : ''}
    ${tags ? `<h3>Announcements</h3><div class="tags">${tags}</div>` : ''}
    ${dmg ? `<h3>Damage panels (${ex.damage_detail_count || 0})</h3>
      <div>${dmg}</div>` : ''}
    ${imgs ? `<h3>Images (${d.image_count || d.images.length})</h3>
      <div class="gal">${imgs}</div>` : ''}
    <h3>Links</h3>
    <div class="tags">
      <a class="tag" href="${esc(d.lot_url || 'https://www.copart.com/lot/'+d.lot_number)}"
         target="_blank" rel="noreferrer">Open on Copart ↗</a>
    </div>`;
}

$('#go').onclick = () => { state.page = 1; load(); };
$('#q').addEventListener('keydown', e => {
  if (e.key === 'Enter'){ state.page = 1; load(); }
});
['make','state','damage','condition','enriched'].forEach(id =>
  $('#'+id).onchange = () => { state.page = 1; load(); });
$('#reset').onclick = () => {
  $('#q').value = '';
  ['make','state','damage','condition','enriched']
    .forEach(id => $('#'+id).value = '');
  state = {page:1, per:50, sort:'auction_date', dir:'desc'};
  load();
};
$('#prev').onclick = () => { if (state.page > 1){ state.page--; load(); } };
$('#next').onclick = () => {
  if (state.page < (state.pages || 1)){ state.page++; load(); }
};
const closeDrawer = () => {
  $('#drawer').classList.remove('on'); $('#scrim').classList.remove('on');
};
$('#dclose').onclick = closeDrawer;
$('#scrim').onclick = closeDrawer;
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeDrawer();
});

loadStats(); loadFacets(); load();
</script>
</body>
</html>
"""


def main():
    ap = argparse.ArgumentParser(
        prog="copart.dashboard",
        description="Minimal read-only web dashboard for the Copart catalog.")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()
    if not DB.exists():
        raise SystemExit(f"database not found: {DB}")
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"dashboard: http://{args.host}:{args.port}  (db={DB})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
