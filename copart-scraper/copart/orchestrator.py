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
import time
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

    # ------------------------------------------------------------------
    async def full_run(
        self,
        max_yards: int | None = None,
        yards: list[str] | None = None,
        states: list[str] | None = None,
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

        log.info("scraping %d yards from %d sales", len(target_yards), len(sales))
        sem = asyncio.Semaphore(self.s.max_lot_workers)
        done = {"yards": 0}

        async def one_yard(yn: str):
            async with sem:
                if self._stop.is_set():
                    return
                try:
                    # PHASE 1: fast catalog capture (lot list API only)
                    lots = await self.scraper.lots_for_yard(yn)
                    self.store.upsert_lots_batch(lots)
                    done["yards"] += 1
                    log.info("yard %s captured: %d lots (%d/%d yards)",
                             yn, len(lots), done["yards"], len(target_yards))
                except Exception as e:
                    log.error("yard %s failed: %s", yn, e)

        await asyncio.gather(*(one_yard(y) for y in target_yards))

        # PHASE 2: bounded enrichment pass over stored lots (resumable)
        if not self._stop.is_set() and self.s.enrich_details:
            await self._enrich_pass(max_lots=self.s.enrich_max_lots)

        await self.fetcher.stop()
        await self.browser.stop()

        return {
            "sales": len(sales),
            "yards": len(target_yards),
            "yards_completed": done["yards"],
            "lots_total": self.store.lot_count(),
            "elapsed_s": round(time.time() - t0, 1),
        }

    async def _enrich_pass(self, max_lots: int = 2000) -> int:
        """Enrich stored lots with the real detail APIs (bounded, resumable).

        Each lot needs 3-4 requests. Concurrency is bounded by
        enrich_workers so the site never sees a burst.
        """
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
        log.info("enrichment pass: %d lots queued", len(rows))
        if not rows:
            return 0

        n = 0
        lock = asyncio.Lock()
        sem = asyncio.Semaphore(max(1, int(self.s.enrich_workers)))
        done = {"i": 0}
        pending_flush: list[Lot] = []

        async def one(r) -> None:
            nonlocal n
            ln = r[0]
            async with sem:
                if self._stop.is_set():
                    return
                try:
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
