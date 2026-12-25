"""Orchestrator: the single owner of a full run.

Pipeline (automatic on start):
  start browser -> verify access (challenge checkpoint) ->
  discover all upcoming sales from the live calendar ->
  scrape lots per yard via the Solr search API (bounded workers) ->
  enrich key lots with lot-page detail -> persist -> export.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from pathlib import Path
from typing import Optional

from .browser import BrowserEngine2
from .challenges import ChallengeSolver
from .config import Settings
from .fetcher import Fetcher
from .images import ImageDownloader
from .models import Bid, Lot, Sale
from .proxy import ProxyRotator
from .scraper import BASE, CopartScraper
from .storage import Store

log = logging.getLogger("copart.orchestrator")


class Orchestrator:
    def __init__(self, settings: Settings):
        self.s = settings
        self.store = Store(settings.db_path)
        self.rotator = ProxyRotator(settings)
        self.browser = BrowserEngine2(settings, proxy_url=self.rotator.current())
        self.solver = ChallengeSolver(settings, self.browser, self.rotator)
        self.fetcher = Fetcher(settings, self.browser, self.solver, self.rotator)
        self.scraper = CopartScraper(self.fetcher, self.store, settings)
        self.images = ImageDownloader(settings, self.fetcher)
        self._stop = asyncio.Event()

    async def stop(self) -> None:
        self._stop.set()

    # ------------------------------------------------------------------
    async def verify_access(self) -> bool:
        try:
            await self.fetcher.html("https://www.copart.com/", checkpoint=True)
            return True
        except Exception as e:
            log.error("access verification failed: %s", e)
            return False

    def _load_known_lots(self) -> tuple[set[str], dict[str, int]]:
        """Load already-fetched lot numbers + per-yard counts from local SQLite
        and optional COPART_KNOWN_LOTS_FILE (exported from Postgres by the worker)."""
        known: set[str] = set()
        by_yard: dict[str, int] = {}

        rows, _ = self.store._query("SELECT lot_number, yard FROM lots")
        for ln, yn in rows:
            if not ln:
                continue
            s_ln = str(ln).strip()
            if s_ln and s_ln not in known:
                known.add(s_ln)
                s_yn = str(yn or "").strip()
                if s_yn:
                    by_yard[s_yn] = by_yard.get(s_yn, 0) + 1

        ext_file = (os.environ.get("COPART_KNOWN_LOTS_FILE") or "").strip()
        if ext_file:
            p = Path(ext_file)
            if p.exists():
                try:
                    with p.open("r", encoding="utf-8") as f:
                        for raw in f:
                            line = raw.strip()
                            if not line:
                                continue
                            parts = line.split("\t", 1)
                            s_ln = parts[0].strip()
                            if s_ln and s_ln not in known:
                                known.add(s_ln)
                                if len(parts) > 1:
                                    s_yn = parts[1].strip()
                                    if s_yn:
                                        by_yard[s_yn] = by_yard.get(s_yn, 0) + 1
                except Exception as e:
                    log.warning("could not read COPART_KNOWN_LOTS_FILE %s: %s", ext_file, e)

        return known, by_yard

    # ------------------------------------------------------------------
    async def full_run(
        self,
        max_yards: int | None = None,
        yards: list[str] | None = None,
        states: list[str] | None = None,
        skip_existing: bool | None = None,
    ) -> dict:
        t0 = time.time()
        await self.browser.start()
        if not await self.verify_access():
            raise RuntimeError("cannot reach copart.com (challenge unresolvable)")
        self.solver.reset_budget()

        # 1. discover all upcoming sales from the live calendar
        sales = await self.scraper.discover_sales()
        self.store.upsert_sales_batch(sales)

        yard_filter = {str(y).strip() for y in (yards or []) if str(y).strip()}
        state_filter = {str(st).strip().upper() for st in (states or []) if str(st).strip()}

        filtered_sales = sales
        if state_filter:
            filtered_sales = [
                s for s in filtered_sales
                if (s.state or "").strip().upper() in state_filter
                or any(
                    (s.yard_name or "").upper().startswith(f"{st} ")
                    or (s.yard_name or "").upper().startswith(f"{st}-")
                    for st in state_filter
                )
            ]
        target_yards = sorted({s.yard_number for s in filtered_sales if s.yard_number})
        if yard_filter:
            # Explicit yard numbers work even if not currently on the upcoming calendar
            target_yards = sorted(yard_filter)
        if max_yards:
            target_yards = target_yards[:max_yards]

        use_skip = (
            bool(getattr(self.s, "skip_existing_lots", True))
            if skip_existing is None
            else bool(skip_existing)
        )
        known_lots: Optional[set[str]] = None
        known_by_yard: dict[str, int] = {}
        if use_skip:
            known_lots, known_by_yard = self._load_known_lots()
            log.info(
                "skip_existing_lots=True: loaded %d already-fetched lots across %d yards",
                len(known_lots), len(known_by_yard),
            )

        log.info("scraping %d yards from %d sales", len(target_yards), len(sales))
        sem = asyncio.Semaphore(self.s.max_lot_workers)
        done = {"yards": 0, "new_lots": 0}

        async def one_yard(yn: str):
            async with sem:
                if self._stop.is_set():
                    return
                try:
                    # PHASE 1: fast catalog capture (lot list API only)
                    lots = await self.scraper.lots_for_yard(
                        yn,
                        known_lots=known_lots,
                        known_in_yard=known_by_yard.get(yn, 0),
                    )
                    if lots:
                        self.store.upsert_lots_batch(lots)
                        if known_lots is not None:
                            for lot in lots:
                                known_lots.add(lot.lot_number)
                    done["yards"] += 1
                    done["new_lots"] += len(lots)
                    log.info("yard %s captured: %d new lots (%d/%d yards)",
                             yn, len(lots), done["yards"], len(target_yards))
                except Exception as e:
                    log.error("yard %s failed: %s", yn, e)

        await asyncio.gather(*(one_yard(y) for y in target_yards))

        # PHASE 2: bounded enrichment pass over stored lots (resumable, always runs)
        if not self._stop.is_set() and self.s.enrich_details:
            await self._enrich_pass(max_lots=self.s.enrich_max_lots)

        await self.fetcher.stop()
        await self.browser.stop()

        return {
            "sales": len(sales),
            "yards": len(target_yards),
            "yards_completed": done["yards"],
            "new_lots": done["new_lots"],
            "skip_existing": use_skip,
            "lots_total": self.store.lot_count(),
            "elapsed_s": round(time.time() - t0, 1),
        }

    async def _enrich_pass(self, max_lots: int = 2000) -> int:
        """Enrich stored lots with the real detail APIs (bounded, resumable).

        Supports Postgres-exported target lot lists via COPART_ENRICH_LOTS_FILE
        so standalone enrichment works even on ephemeral container disks where
        local SQLite starts empty.
        """
        ext_file = (os.environ.get("COPART_ENRICH_LOTS_FILE") or "").strip()
        target_lns: list[str] = []
        if ext_file and Path(ext_file).exists():
            try:
                seen_ext: set[str] = set()
                with Path(ext_file).open("r", encoding="utf-8") as f:
                    for raw in f:
                        s_ln = raw.strip()
                        if s_ln.isdigit() and 5 <= len(s_ln) <= 12 and s_ln not in seen_ext:
                            seen_ext.add(s_ln)
                            target_lns.append(s_ln)
                            if len(target_lns) >= max_lots:
                                break
            except Exception as e:
                log.warning("could not read COPART_ENRICH_LOTS_FILE %s: %s", ext_file, e)

        sqlite_rows: dict[str, tuple] = {}
        if target_lns:
            # Hydrate any existing local rows for those Postgres-queued lot numbers.
            for idx in range(0, len(target_lns), 500):
                chunk = target_lns[idx : idx + 500]
                placeholders = ",".join("?" for _ in chunk)
                part, _ = self.store._query(
                    "SELECT lot_number, sale_id, auction_date, yard, yard_state, title_type,"
                    " damage, odometer, year, make, model, trim, body_style, engine, drive,"
                    " transmission, fuel, color, keys_present, current_bid, buy_now,"
                    " retail_value, min_bid, special_bid, bid_status, sale_status,"
                    " image_count, images, vin, lot_url, extra,"
                    " condition, secondary_damage, title_state, vehicle_type, slug,"
                    " seller, cylinders, lot_description, exterior_color, interior_color"
                    f" FROM lots WHERE lot_number IN ({placeholders})",
                    tuple(chunk),
                )
                for row in part:
                    sqlite_rows[str(row[0])] = row
            rows = [sqlite_rows.get(ln) or (ln,) for ln in target_lns]
        else:
            rows, _ = self.store._query(
                "SELECT lot_number, sale_id, auction_date, yard, yard_state, title_type,"
                " damage, odometer, year, make, model, trim, body_style, engine, drive,"
                " transmission, fuel, color, keys_present, current_bid, buy_now,"
                " retail_value, min_bid, special_bid, bid_status, sale_status,"
                " image_count, images, vin, lot_url, extra,"
                " condition, secondary_damage, title_state, vehicle_type, slug,"
                " seller, cylinders, lot_description, exterior_color, interior_color"
                " FROM lots WHERE COALESCE(detail_enriched,0)=0 LIMIT ?",
                (max_lots,),
            )
        log.info("enrichment pass: %d lots queued (source=%s)", len(rows), "postgres-file" if target_lns else "sqlite")
        if not rows:
            return 0

        n = 0
        lock = asyncio.Lock()
        sem = asyncio.Semaphore(max(1, int(self.s.enrich_workers)))
        done = {"i": 0}
        pending_flush: list[Lot] = []

        async def one(r) -> None:
            nonlocal n
            ln = str(r[0])
            async with sem:
                if self._stop.is_set():
                    return
                try:
                    if len(r) > 1:
                        lot = Lot(
                            lot_number=ln, sale_id=r[1] or "",
                            auction_date=r[2] or "", yard=r[3] or "",
                            yard_state=r[4] or "", title_type=r[5] or "",
                            damage=r[6] or "", odometer=r[7] or "",
                            year=r[8] or "", make=r[9] or "", model=r[10] or "",
                            trim=r[11] or "", body_style=r[12] or "",
                            engine=r[13] or "", drive=r[14] or "",
                            transmission=r[15] or "", fuel=r[16] or "",
                            color=r[17] or "", keys_present=r[18] or "",
                            current_bid=float(r[19] or 0), buy_now=float(r[20] or 0),
                            retail_value=float(r[21] or 0),
                            min_bid=float(r[22] or 0),
                            special_bid=float(r[23] or 0),
                            bid_status=r[24] or "", sale_status=r[25] or "",
                            image_count=int(r[26] or 0),
                            images=json.loads(r[27] or "[]"), vin=r[28] or "",
                            lot_url=r[29] or f"{BASE}/lot/{ln}",
                            extra=json.loads(r[30] or "{}"),
                            condition=r[31] or "",
                            secondary_damage=r[32] or "",
                            title_state=r[33] or "",
                            vehicle_type=r[34] or "", slug=r[35] or "",
                            seller=r[36] or "", cylinders=r[37] or "",
                            lot_description=r[38] or "",
                            exterior_color=r[39] or "",
                            interior_color=r[40] or "",
                        )
                    else:
                        lot = Lot(lot_number=ln, lot_url=f"{BASE}/lot/{ln}")
                    lot = await self.scraper.lot_detail(lot)
                    if self.s.image_dl and lot.images:
                        try:
                            lot.extra["images_downloaded"] = \
                                await self.images.download(lot)
                        except Exception as e:
                            log.debug("image dl %s: %s", ln, e)
                    to_write: list[Lot] = []
                    async with lock:
                        pending_flush.append(lot)
                        n += 1
                        done["i"] += 1
                        if len(pending_flush) >= 25:
                            to_write = pending_flush[:]
                            pending_flush.clear()
                        if done["i"] % 100 == 0:
                            log.info("enriched %d/%d", done["i"], len(rows))
                    if to_write:
                        self.store.upsert_lots_batch(to_write)
                    await self.fetcher.wait_jitter()
                except Exception as e:
                    log.debug("enrich %s failed: %s", ln, e)

        await asyncio.gather(*(one(r) for r in rows))
        if pending_flush:
            self.store.upsert_lots_batch(pending_flush)
        log.info("enrichment pass done: %d lots", n)
        return n

    async def incremental(
        self,
        max_yards: int | None = None,
        yards: list[str] | None = None,
        states: list[str] | None = None,
    ) -> dict:
        """Re-poll known yards for bid changes (cheap).

        Only bid columns are written, so phase-2 enrichment is preserved.
        """
        await self.browser.start()
        yard_filter = [str(y).strip() for y in (yards or []) if str(y).strip()]
        state_filter = {str(st).strip().upper() for st in (states or []) if str(st).strip()}
        if yard_filter:
            target_yards = sorted(set(yard_filter))
        elif state_filter:
            rows, _ = self.store._query(
                "SELECT DISTINCT yard, yard_state FROM lots WHERE yard<>''"
            )
            target_yards = sorted(
                {r[0] for r in rows if r[0] and (r[1] or "").strip().upper() in state_filter}
            )
        else:
            rows, _ = self.store._query("SELECT DISTINCT yard_number FROM sales")
            target_yards = [r[0] for r in rows if r[0]]
        if max_yards:
            target_yards = target_yards[:max_yards]
        t0 = time.time()
        changed = 0
        sem = asyncio.Semaphore(self.s.max_lot_workers)

        async def one(yn: str):
            nonlocal changed
            async with sem:
                try:
                    lots = await self.scraper.lots_for_yard(yn, max_lots=500)
                    new_bids: list[Bid] = []
                    changed_lots: list[Lot] = []
                    for lot in lots:
                        old = self.store.current_bid(lot.lot_number)
                        if lot.current_bid > old:
                            new_bids.append(Bid(
                                lot_number=lot.lot_number, ts=lot.scraped_at,
                                amount=lot.current_bid, bidder_type="incremental"))
                            changed_lots.append(lot)
                    if changed_lots:
                        self.store.apply_bid_updates_batch(new_bids, changed_lots)
                        changed += len(changed_lots)
                except Exception as e:
                    log.warning("incremental yard %s: %s", yn, e)

        await asyncio.gather(*(one(y) for y in target_yards))
        await self.fetcher.stop()
        await self.browser.stop()
        return {"yards": len(target_yards), "bid_updates": changed,
                "elapsed_s": round(time.time() - t0, 1)}

    async def refresh_lots(self, lot_numbers: list[str]) -> dict:
        """Fetch and enrich specific lot numbers on demand (even if not yet stored)."""
        t0 = time.time()
        clean: list[str] = []
        seen: set[str] = set()
        for raw in lot_numbers:
            s = str(raw or "").strip()
            if s.isdigit() and 5 <= len(s) <= 12 and s not in seen:
                seen.add(s)
                clean.append(s)

        if not clean:
            return {
                "requested": 0,
                "refreshed": 0,
                "failed": 0,
                "lot_numbers": [],
                "lots_total": self.store.lot_count(),
                "elapsed_s": 0.0,
            }

        await self.browser.start()
        if hasattr(self.fetcher, "html"):
            await self.verify_access()
        refreshed = 0
        failed = 0
        to_upsert: list[Lot] = []
        rsem = asyncio.Semaphore(min(len(clean), max(2, int(self.s.enrich_workers))))

        async def one_refresh(ln: str) -> None:
            nonlocal refreshed, failed
            async with rsem:
                if self._stop.is_set():
                    return
                try:
                    rows, _ = self.store._query(
                        "SELECT lot_number, sale_id, auction_date, yard, yard_state, title_type,"
                        " damage, odometer, year, make, model, trim, body_style, engine, drive,"
                        " transmission, fuel, color, keys_present, current_bid, buy_now,"
                        " retail_value, min_bid, special_bid, bid_status, sale_status,"
                        " image_count, images, vin, lot_url, extra,"
                        " condition, secondary_damage, title_state, vehicle_type, slug,"
                        " seller, cylinders, lot_description, exterior_color, interior_color"
                        " FROM lots WHERE lot_number=?",
                        (ln,),
                    )
                    if rows:
                        r = rows[0]
                        lot = Lot(
                            lot_number=ln, sale_id=r[1] or "",
                            auction_date=r[2] or "", yard=r[3] or "",
                            yard_state=r[4] or "", title_type=r[5] or "",
                            damage=r[6] or "", odometer=r[7] or "",
                            year=r[8] or "", make=r[9] or "", model=r[10] or "",
                            trim=r[11] or "", body_style=r[12] or "",
                            engine=r[13] or "", drive=r[14] or "",
                            transmission=r[15] or "", fuel=r[16] or "",
                            color=r[17] or "", keys_present=r[18] or "",
                            current_bid=float(r[19] or 0), buy_now=float(r[20] or 0),
                            retail_value=float(r[21] or 0),
                            min_bid=float(r[22] or 0),
                            special_bid=float(r[23] or 0),
                            bid_status=r[24] or "", sale_status=r[25] or "",
                            image_count=int(r[26] or 0),
                            images=json.loads(r[27] or "[]"), vin=r[28] or "",
                            lot_url=r[29] or f"{BASE}/lot/{ln}",
                            extra=json.loads(r[30] or "{}"),
                            condition=r[31] or "",
                            secondary_damage=r[32] or "",
                            title_state=r[33] or "",
                            vehicle_type=r[34] or "", slug=r[35] or "",
                            seller=r[36] or "", cylinders=r[37] or "",
                            lot_description=r[38] or "",
                            exterior_color=r[39] or "",
                            interior_color=r[40] or "",
                        )
                    else:
                        lot = Lot(lot_number=ln, lot_url=f"{BASE}/lot/{ln}")

                    lot = await self.scraper.lot_detail(lot)
                    if self.s.image_dl and lot.images:
                        try:
                            lot.extra["images_downloaded"] = await self.images.download(lot)
                        except Exception as e:
                            log.debug("image dl %s: %s", ln, e)
                    if lot.detail_enriched:
                        to_upsert.append(lot)
                        refreshed += 1
                    else:
                        failed += 1
                except Exception as e:
                    log.warning("refresh lot %s failed: %s", ln, e)
                    failed += 1

        try:
            await asyncio.gather(*(one_refresh(ln) for ln in clean))
            if to_upsert:
                self.store.upsert_lots_batch(to_upsert)
        finally:
            await self.fetcher.stop()
            await self.browser.stop()

        return {
            "requested": len(clean),
            "refreshed": refreshed,
            "failed": failed,
            "lot_numbers": clean,
            "lots_total": self.store.lot_count(),
            "elapsed_s": round(time.time() - t0, 1),
        }
