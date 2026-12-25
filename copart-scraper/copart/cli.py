"""CLI entry points."""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import signal
import sys
from pathlib import Path

from .config import Settings
from .orchestrator import Orchestrator
from .storage import Store


def _setup_logging(level: str):
    logging.basicConfig(
        level=getattr(logging, level.upper(), logging.INFO),
        format="%(asctime)s %(levelname)-7s %(name)-18s %(message)s",
        datefmt="%H:%M:%S",
    )


def _build(settings: Settings) -> Orchestrator:
    return Orchestrator(settings)


def _split_csv(val: str | None) -> list[str] | None:
    if not val:
        return None
    parts = [p.strip() for p in val.split(",") if p.strip()]
    return parts or None


async def _run_full(
    s: Settings,
    once: bool,
    max_yards: int | None = None,
    yards: list[str] | None = None,
    states: list[str] | None = None,
    skip_existing: bool | None = None,
):
    orch = _build(s)
    loop = asyncio.get_running_loop()
    stop_ev = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_ev.set)
        except NotImplementedError:
            pass

    while True:
        try:
            stats = await orch.full_run(
                max_yards=max_yards,
                yards=yards,
                states=states,
                skip_existing=skip_existing,
            )
            print(json.dumps({"mode": "full", **stats}, indent=2))
        except Exception as e:
            logging.getLogger("cli").error("full run failed: %s", e)
        if once:
            break
        print("full cycle done; sleeping 6h")
        try:
            await asyncio.wait_for(stop_ev.wait(), timeout=6 * 3600)
            break
        except asyncio.TimeoutError:
            pass
    await orch.stop()


async def _run_incremental(
    s: Settings,
    interval_s: int,
    once: bool,
    max_yards: int | None = None,
    yards: list[str] | None = None,
    states: list[str] | None = None,
):
    orch = _build(s)
    while True:
        try:
            stats = await orch.incremental(max_yards=max_yards, yards=yards, states=states)
            # lot_count is the catalog size the run saw; the worker reads it
            # to report progress in the admin panel.
            print(json.dumps(
                {"mode": "incremental", **stats,
                 "lots_total": orch.store.lot_count()},
                indent=2))
        except Exception as e:
            logging.getLogger("cli").error("incremental failed: %s", e)
        if once:
            break
        await asyncio.sleep(interval_s)
    await orch.stop()


async def _run_enrich(s: Settings, max_lots: int, loop: bool):
    orch = _build(s)
    await orch.browser.start()
    if not await orch.verify_access():
        await orch.fetcher.stop()
        await orch.browser.stop()
        raise RuntimeError("cannot reach copart.com before enrichment")
    orch.solver.reset_budget()
    total = 0
    while True:
        try:
            n = await orch._enrich_pass(max_lots=max_lots)
            total += n
            print(json.dumps({"mode": "enrich", "pass_lots": n,
                              "total_lots": total}, indent=2))
        except Exception as e:
            logging.getLogger("cli").error("enrich pass failed: %s", e)
            break
        if not loop or n == 0:
            break
    await orch.fetcher.stop()
    await orch.browser.stop()
    print(json.dumps({"enriched": total, "lots_total": orch.store.lot_count()}, indent=2))


async def _run_lot(s: Settings, lot_numbers: list[str]):
    orch = _build(s)
    stats = await orch.refresh_lots(lot_numbers)
    print(json.dumps({"mode": "lot", **stats}, indent=2))


def _stats(s: Settings) -> None:
    """Coverage + progress report over the stored DB."""
    st = Store(s.db_path)
    q = st._query
    total = st.lot_count()
    yards = q("SELECT COUNT(DISTINCT yard) FROM lots WHERE yard<>''")[0][0][0]
    sales = q("SELECT COUNT(*) FROM sales")[0][0][0]
    enriched = q("SELECT COUNT(*) FROM lots WHERE COALESCE(detail_enriched,0)=1")[0][0][0]
    bids = q("SELECT COUNT(*) FROM bids")[0][0][0]

    def cov(col):
        n = q(f"SELECT COUNT(*) FROM lots WHERE {col} IS NOT NULL AND {col}<>''")[0][0][0]
        return n, (round(100.0 * n / total, 1) if total else 0.0)

    fields = ["vin", "year", "make", "model", "damage", "title_type",
              "odometer", "auction_date", "yard", "condition",
              "secondary_damage", "image_count"]
    report = {
        "db": str(s.db_path),
        "lots": total,
        "yards": yards,
        "sales": sales,
        "enriched": enriched,
        "enriched_pct": round(100.0 * enriched / total, 2) if total else 0.0,
        "bid_history_rows": bids,
        "fields": {f: {"count": c, "pct": p}
                   for f in fields for c, p in [cov(f)]},
        "top_makes": [
            {"make": r[0], "lots": r[1]} for r in
            q("SELECT make, COUNT(*) c FROM lots WHERE make<>'' "
              "GROUP BY make ORDER BY c DESC LIMIT 10")[0]],
        "top_states": [
            {"state": r[0], "lots": r[1]} for r in
            q("SELECT yard_state, COUNT(*) c FROM lots WHERE yard_state<>'' "
              "GROUP BY yard_state ORDER BY c DESC LIMIT 10")[0]],
    }
    print(json.dumps(report, indent=2))


async def _export(s: Settings, fmt: str, out: str, query: str):
    store = Store(s.db_path)
    p = Path(out)
    if fmt == "json":
        store.export_json(p, query)
    elif fmt == "csv":
        store.export_csv(p, query)
    elif fmt == "sqlite":
        import shutil

        shutil.copy(s.db_path, p)
        print(f"copied db -> {p}")


def main():
    ap = argparse.ArgumentParser(prog="copart-scraper")
    ap.add_argument("--config", default=None)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_full = sub.add_parser("full", help="discover everything + scrape all lots")
    p_full.add_argument("--once", action="store_true")
    p_full.add_argument("--max-yards", type=int, default=None)
    p_full.add_argument("--yards", default=None, help="comma-separated yard numbers")
    p_full.add_argument("--states", default=None, help="comma-separated 2-letter states")
    p_full.add_argument(
        "--skip-existing",
        dest="skip_existing",
        action="store_true",
        default=None,
        help="skip already-fetched lots during catalog crawl (enrichment unaffected)",
    )
    p_full.add_argument(
        "--no-skip-existing",
        dest="skip_existing",
        action="store_false",
        help="re-fetch all lots including already-stored ones",
    )

    p_inc = sub.add_parser("incremental", help="cheap bid-update poll on known sales")
    p_inc.add_argument("--interval", type=int, default=600)
    p_inc.add_argument("--once", action="store_true")
    p_inc.add_argument("--max-yards", type=int, default=None)
    p_inc.add_argument("--yards", default=None, help="comma-separated yard numbers")
    p_inc.add_argument("--states", default=None, help="comma-separated 2-letter states")

    p_enr = sub.add_parser("enrich", help="phase-2 detail enrichment over stored lots")
    p_enr.add_argument("--max-lots", type=int, default=None)
    p_enr.add_argument("--loop", action="store_true",
                       help="keep enriching until no unenriched lots remain")

    p_lot = sub.add_parser("lot", help="fetch and enrich specific lot numbers on demand")
    p_lot.add_argument("lots", nargs="+", help="one or more numeric Copart lot numbers")

    p_exp = sub.add_parser("export")
    p_exp.add_argument("--format", choices=["json", "csv", "sqlite"], default="json")
    p_exp.add_argument("--out", required=True)
    p_exp.add_argument("--query", default="SELECT * FROM lots")

    sub.add_parser("stats", help="coverage + progress report")

    p_dash = sub.add_parser("dashboard", help="serve the read-only web UI")
    p_dash.add_argument("--port", type=int, default=8765)
    p_dash.add_argument("--host", default="127.0.0.1")

    args = ap.parse_args()
    s = Settings.load(Path(args.config) if args.config else None)
    _setup_logging(s.log_level)

    if args.cmd == "full":
        asyncio.run(
            _run_full(
                s,
                args.once,
                max_yards=args.max_yards,
                yards=_split_csv(args.yards),
                states=_split_csv(args.states),
                skip_existing=args.skip_existing,
            )
        )
    elif args.cmd == "incremental":
        asyncio.run(
            _run_incremental(
                s,
                args.interval,
                args.once,
                max_yards=args.max_yards,
                yards=_split_csv(args.yards),
                states=_split_csv(args.states),
            )
        )
    elif args.cmd == "enrich":
        asyncio.run(_run_enrich(s, args.max_lots or s.enrich_max_lots, args.loop))
    elif args.cmd == "lot":
        asyncio.run(_run_lot(s, args.lots))
    elif args.cmd == "stats":
        _stats(s)
    elif args.cmd == "export":
        asyncio.run(_export(s, args.format, args.out, args.query))
    elif args.cmd == "dashboard":
        from .dashboard import main as dash_main
        import sys as _sys
        _sys.argv = ["copart.dashboard", "--port", str(args.port),
                     "--host", args.host]
        dash_main()


if __name__ == "__main__":
    main()
