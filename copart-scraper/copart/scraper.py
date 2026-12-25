"""Scraper core — built against Copart's live public API surface
(verified by network capture on 2026-12-06).

Real endpoints (all public, no auth, same-origin fetch from a real page):
  POST /public/lots/vehicle-finder-search-results   -> Solr-backed lot search
        body: {"query":["*"],"filter":{"YARD_NUMBER":["yard_number:<n>"]},
               "page":N,"size":50,...}
        response.data.results = {totalElements, content:[lot...] }
  GET  /public/data/auctionsCalendarList            -> all upcoming sales
        response.data.saleList = [{auctionId, saleName, auctionDate.date,
               yards:[{number,name}], saleType, isLive, ...}]
  GET  /lot/<id>                                    -> __NEXT_DATA__ detail

Lot content fields (Solr short codes — verified):
  ln lot id, lotNumberStr, mkn make, lm model, ltd trim, lcy year,
  fv VIN(masked), ord odometer reading, odr?, od odometer, dd damage,
  td title, tgd title group, stt title state, ts yard state code,
  ynumb yard number, yn yard name, ad auction date epoch ms, at time,
  clr color, bstl body style, egn engine, cy cylinders, ft fuel,
  tsmn transmission, drv drive, hk keys, locCity/locState/locCountry,
  dynamicLotDetails.{currentBid, buyTodayBid, bidStatus, saleStatus,
  lotSold, sellerReserveMet}, tims thumbnail URL
"""

from __future__ import annotations

import asyncio
import json
import logging
import random
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from .fetcher import Fetcher
from .models import Bid, Lot, Sale, iso
from .storage import Store

log = logging.getLogger("copart.scraper")

BASE = "https://www.copart.com"
SEARCH_URL = f"{BASE}/public/lots/vehicle-finder-search-results"
CAL_URL = f"{BASE}/public/data/auctionsCalendarList"


# --- field guards -------------------------------------------------------
# Both arrive as floats from Solr but are unreliable: `la` is sometimes ~100x
# the real value and sometimes -1, and lotPlugAcv is occasionally 0. Clamp
# them to plausible ranges instead of trusting the raw number.
_ACV_MAX = 500_000.0
_BID_MAX = 500_000.0


def _acv(v) -> float:
    try:
        f = float(v or 0)
    except (TypeError, ValueError):
        return 0.0
    return f if 0 < f <= _ACV_MAX else 0.0


def _start_bid(v) -> float:
    try:
        f = float(v or 0)
    except (TypeError, ValueError):
        return 0.0
    return f if 0 <= f <= _BID_MAX else 0.0


class CopartScraper:
    def __init__(self, fetcher: Fetcher, store: Store, settings):
        self.f = fetcher
        self.store = store
        self.s = settings

    # ==================================================================
    # LOW-LEVEL SEARCH
    # ==================================================================
    async def _search(self, filters: dict, page: int = 0, size: int = 50) -> dict:
        body = {
            "query": ["*"],
            "filter": filters,
            "exclusions": [],
            "sort": ["salelight_priority asc", "auction_date_utc asc"],
            "page": page,
            "size": size,
            "start": page * size,
            "watchListOnly": False,
            "bidEligibleVehiclesOnly": False,
            "bidStatus": "ALL",
            "freeFormSearch": False,
            "hideImages": False,
            "defaultSort": True,
            "vanityKeyword": False,
            "specificRowProvided": False,
            "displayName": "",
            "searchName": "",
            "backUrl": "",
            "includeTagByField": {},
            "rawParams": {},
        }
        result = await self.f.page_post(SEARCH_URL, body, referer=f"{BASE}/en/search")
        data = (result or {}).get("data") or {}
        return data.get("results") or {}

    # ==================================================================
    # DISCOVERY — all upcoming sales from the live auction calendar
    # ==================================================================
    async def discover_sales(self) -> list[Sale]:
        cal = await self.f.api_json(CAL_URL, referer=f"{BASE}/")
        sale_list = (cal.get("data") or {}).get("saleList") or []
        sales: list[Sale] = []
        for row in sale_list:
            ad = row.get("auctionDate") or {}
            epoch = ad.get("date")
            date_int = str(ad.get("dateAsInt") or "")
            yards = row.get("yards") or []
            y0 = yards[0] if yards else {}
            sale_id = str(row.get("auctionId") or "")
            yard_number = str(row.get("yardNumber") or y0.get("number") or "")
            if not sale_id or not yard_number:
                continue
            when = ""
            if epoch:
                when = datetime.fromtimestamp(epoch / 1000, tz=timezone.utc).isoformat()
            sales.append(Sale(
                sale_id=sale_id,
                sale_date=when or date_int,
                yard_number=yard_number,
                yard_name=str(row.get("saleName") or y0.get("name") or ""),
                state=str(row.get("regionName") or ""),
                sale_status="LIVE" if row.get("isLive") else "Future",
                inventory_count=0,
            ))
        log.info("discovered %d upcoming sales from calendar", len(sales))
        return sales

    async def _sleep_jitter(self) -> None:
        if hasattr(self.f, "wait_jitter"):
            await self.f.wait_jitter()
        else:
            await asyncio.sleep(random.uniform(*self.s.request_delay_s))

    # ==================================================================
    # LOT LISTING — per yard via the Solr search API
    # ==================================================================
    async def lots_for_yard(
        self,
        yard_number: str,
        max_lots: Optional[int] = None,
        known_lots: Optional[set[str]] = None,
        known_in_yard: int = 0,
    ) -> list[Lot]:
        page_size = max(50, min(100, int(getattr(self.s, "page_size", 100))))
        page_conc = max(1, min(6, int(getattr(self.s, "yard_page_concurrency", 3))))
        filters = {"YARD_NUMBER": [f"yard_number:{yard_number}"]}

        # Page 0 tells us totalElements so remaining pages can be fetched in parallel.
        res0 = await self._search(filters, page=0, size=page_size)
        content0 = res0.get("content") or []
        total = int(res0.get("totalElements") or 0)
        log.info("yard %s total lots: %d (page_size=%d)", yard_number, total, page_size)
        if not content0:
            return []

        lots: list[Lot] = []
        skipped = 0
        for row in content0:
            lot = self._solr_to_lot(row)
            if not lot:
                continue
            if known_lots is not None and lot.lot_number in known_lots:
                skipped += 1
                continue
            lots.append(lot)

        target_total = min(total, max_lots) if max_lots else total
        total_pages = (target_total + page_size - 1) // page_size

        # Fast-skip remaining pages when this yard is already fully captured in DB
        # and page 0 contained zero new lots.
        if (
            known_lots is not None
            and total_pages > 1
            and known_in_yard >= total > 0
            and len(lots) == 0
        ):
            log.info(
                "yard %s: all %d lots already fetched (known=%d) — skipping %d remaining pages",
                yard_number, total, known_in_yard, total_pages - 1,
            )
            return []

        if (len(lots) + skipped) >= target_total or target_total <= page_size:
            if known_lots is not None and skipped:
                log.info("yard %s: %d new lots (%d already fetched skipped)", yard_number, len(lots), skipped)
            return lots[:max_lots] if max_lots else lots

        remaining_pages = list(range(1, total_pages))

        if page_conc == 1 or len(remaining_pages) == 1:
            for p in remaining_pages:
                await self._sleep_jitter()
                res = await self._search(filters, page=p, size=page_size)
                content = res.get("content") or []
                if not content:
                    break
                for row in content:
                    lot = self._solr_to_lot(row)
                    if not lot:
                        continue
                    if known_lots is not None and lot.lot_number in known_lots:
                        skipped += 1
                        continue
                    lots.append(lot)
                if max_lots and (len(lots) + skipped) >= max_lots:
                    break
        else:
            psem = asyncio.Semaphore(page_conc)
            page_results: dict[int, tuple[list[Lot], int]] = {}

            async def fetch_page(p: int) -> None:
                async with psem:
                    await self._sleep_jitter()
                    res = await self._search(filters, page=p, size=page_size)
                    content = res.get("content") or []
                    parsed: list[Lot] = []
                    page_skipped = 0
                    for row in content:
                        lot = self._solr_to_lot(row)
                        if not lot:
                            continue
                        if known_lots is not None and lot.lot_number in known_lots:
                            page_skipped += 1
                            continue
                        parsed.append(lot)
                    page_results[p] = (parsed, page_skipped)

            await asyncio.gather(*(fetch_page(p) for p in remaining_pages))
            for p in remaining_pages:
                p_lots, p_skip = page_results.get(p, ([], 0))
                lots.extend(p_lots)
                skipped += p_skip

        if known_lots is not None and skipped:
            log.info("yard %s: %d new lots (%d already fetched skipped)", yard_number, len(lots), skipped)

        return lots[:max_lots] if max_lots else lots

    async def lots_for_sale_window(self, days_ahead: int = 7) -> list[Lot]:
        """All lots auctioning within the next N days (any yard)."""
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        end_ms = now_ms + days_ahead * 86_400_000
        lo = f"auction_date_utc:[{now_ms} TO {end_ms}]"
        lots: list[Lot] = []
        page_size = max(50, min(100, int(getattr(self.s, "page_size", 100))))
        page = 0
        while True:
            res = await self._search({"AUCTION_DATE": [lo]}, page=page, size=page_size)
            content = res.get("content") or []
            if not content:
                break
            for row in content:
                lot = self._solr_to_lot(row)
                if lot:
                    lots.append(lot)
            total = int(res.get("totalElements") or len(lots))
            page += 1
            if page * page_size >= total:
                break
            await self._sleep_jitter()
        log.info("window %dd: %d lots", days_ahead, len(lots))
        return lots

    # ------------------------------------------------------------------
    def _solr_to_lot(self, c: dict) -> Optional[Lot]:
        ln = str(c.get("lotNumberStr") or c.get("ln") or "")
        if not ln:
            return None
        dd = c.get("dynamicLotDetails") or {}
        # `ad` is absent on lots not yet scheduled; `lad` always carries the
        # last/known auction date. `at` is the local time of day.
        ad_epoch = c.get("ad") or c.get("lad")
        when = ""
        if ad_epoch:
            try:
                when = datetime.fromtimestamp(ad_epoch / 1000, tz=timezone.utc).isoformat()
            except Exception:
                when = ""
        # `ord` is the odometer unit flag (ACTUAL/EXEMPT/NOT_ACTUAL);
        # `orr` is the numeric reading.
        odo_read = c.get("orr")
        odo = "" if odo_read in (None, "") else str(int(float(odo_read)))
        odo_flag = str(c.get("ord") or "")
        odo_uom = str(c.get("odometerUOM") or "")
        odo_str = ""
        if odo:
            unit = {"A": "mi", "K": "km", "E": "mi", "": ""}.get(odo_uom, "")
            odo_str = f"{int(odo):,}" + (f" {unit}" if unit else "")
            if odo_flag and odo_flag not in ("ACTUAL", ""):
                odo_str = f"{odo_str} ({odo_flag})"
        img = c.get("tims") or ""
        lot = Lot(
            lot_number=ln,
            sale_id=str(c.get("aan") or ""),
            auction_date=when,
            yard=str(c.get("ynumb") or ""),
            yard_name=str(c.get("yn") or ""),
            yard_state=str(c.get("locState") or c.get("ts") or ""),
            title_type=str(c.get("td") or c.get("tgd") or ""),
            title_state=str(c.get("ts") or ""),
            damage=str(c.get("dd") or ""),
            odometer=odo_str,
            year=str(c.get("lcy") or ""),
            make=str(c.get("mkn") or ""),
            model=str(c.get("lm") or c.get("lmg") or ""),
            trim=str(c.get("ltd") or ""),
            body_style=str(c.get("bstl") or ""),
            engine=str(c.get("egn") or ""),
            drive=str(c.get("drv") or ""),
            transmission=str(c.get("tsmn") or ""),
            fuel=str(c.get("ft") or ""),
            color=str(c.get("clr") or ""),
            keys_present=str(c.get("hk") or ""),
            current_bid=float(dd.get("currentBid") or 0),
            buy_now=float(dd.get("buyTodayBid") or c.get("bnp") or 0),
            # `la` is the starting/minimum bid, NOT retail value (verified
            # live: lot 67277156 has la=4,773,304 but lotPlugAcv=43,725).
            retail_value=_acv(c.get("lotPlugAcv")),
            min_bid=_start_bid(c.get("la") or c.get("hb")),
            special_bid=float(c.get("ahb") or 0),
            bid_status=str(dd.get("bidStatus") or ""),
            sale_status=str(dd.get("saleStatus") or ""),
            image_count=1 if img else 0,
            images=[img] if img else [],
            vin=str(c.get("fv") or ""),
            lot_url=f"{BASE}/lot/{ln}",
        )
        lot.extra = {
            "loc_city": c.get("locCity"),
            "loc_state": c.get("locState"),
            "zip": c.get("zip"),
            "currency": c.get("cuc"),
            "lot_plug_acv": c.get("lotPlugAcv"),
            "reserve_met": dd.get("sellerReserveMet"),
            "lot_sold": dd.get("lotSold"),
            "time_zone": c.get("tz"),
            "auction_time": c.get("at"),
            "odometer_uom": c.get("odometerUOM"),
            "odometer_flag": odo_flag,
            "odometer_raw": odo_read,
            "auction_date_epoch": ad_epoch,
            "vehicle_type": c.get("memberVehicleType"),
            "sdd": c.get("sdd"),
            "lcd": c.get("lcd"),
        }
        return lot

    # ==================================================================
    # LOT DETAIL — real detail APIs (verified by live capture)
    #   POST /public/data/lotdetails/solr/lot-images/  {"lotNumber": n}
    #   GET  /public/data/lot/<n>/vehicleAnnouncements
    #   POST /public/data/lotdetails/damageDetails/<n>
    # No __NEXT_DATA__ exists; the lot page is a SPA fed by these.
    # ==================================================================
    IMAGES_URL = f"{BASE}/public/data/lotdetails/solr/lot-images/"

    # Field map for /public/data/lotdetails/solr/<lot>
    SOLR_MAP = {
        "mkn": "make", "lm": "model", "myl": "year", "lmc": "make",
        "lmg": "model", "lcy": "year", "bstl": "body_style",
        "egn": "engine", "drv": "drive", "tsmn": "transmission",
        "ft": "fuel", "clr": "color", "td": "title_type",
        "dd": "damage", "lcd": "condition", "sdd": "secondary_damage",
        "hk": "keys_present", "vin": "vin", "ld": "lot_description",
        "ldu": "slug", "yn": "yard_name", "ynumb": "yard",
        "stt": "title_state", "st": "title_state", "lt": "title_type",
        "cy": "cylinders", "tgd": "transmission_detail",
        "tgc": "transmission_code", "ext_color": "exterior_color",
        "int_color": "interior_color", "vehTypDesc": "vehicle_type",
        "ess": "bid_status", "lic": "title_brands", "scl": "seller",
    }

    async def lot_detail(self, lot: Lot) -> Lot:
        ln = lot.lot_number
        # Only the primary record proves the lot was really enriched. Images,
        # announcements and damage detail are all optional extras: marking the
        # lot enriched on those alone wrote rows with empty spec fields and
        # excluded them from every later pass, because the queue only selects
        # detail_enriched=0.
        primary_ok = False
        cr_damages = None

        # Steps 1, 2, and 3 are independent API calls — fire them in parallel (~3x faster).
        referer = f"{BASE}/lot/{ln}"
        detail_res, img_res, ann_res = await asyncio.gather(
            self.f.api_json(f"{BASE}/public/data/lotdetails/solr/{ln}", referer=referer),
            self.f.page_post(self.IMAGES_URL, {"lotNumber": int(ln)}, referer=referer),
            self.f.api_json(f"{BASE}/public/data/lot/{ln}/vehicleAnnouncements", referer=referer),
            return_exceptions=True,
        )

        # 1) primary detail record (all spec fields + cr_damages)
        if isinstance(detail_res, Exception):
            log.debug("lotdetail api failed %s: %s", ln, detail_res)
        else:
            ld = ((detail_res or {}).get("data") or {}).get("lotDetails") or {}
            if ld:
                primary_ok = True
                cr_damages = ld.get("cr_damages")
                for src, dst in self.SOLR_MAP.items():
                    v = ld.get(src)
                    if v in (None, "", [], 0, 0.0, False):
                        continue
                    if isinstance(v, list):
                        v = ", ".join(str(x) for x in v)
                    cur = getattr(lot, dst, None)
                    if cur in (None, "", 0) or dst in (
                            "condition", "secondary_damage", "title_state",
                            "vehicle_type", "slug", "seller", "cylinders",
                            "lot_description", "exterior_color", "interior_color"):
                        try:
                            setattr(lot, dst, v if not isinstance(
                                v, (int, float)) else str(v))
                        except Exception:
                            pass
                # odometer: orr = reading, ord = unit flag
                if ld.get("orr") not in (None, "", 0, 0.0):
                    try:
                        lot.odometer = str(int(float(ld["orr"])))
                        lot.extra["odometer_uom"] = ld.get("ord") or ""
                    except Exception:
                        pass
                # auction date: ad often null, lad carries it
                ms = ld.get("ad") or ld.get("lad")
                if ms:
                    try:
                        from datetime import datetime, timezone
                        lot.auction_date = datetime.fromtimestamp(
                            float(ms) / 1000, tz=timezone.utc
                        ).strftime("%Y-%m-%d %H:%M")
                    except Exception:
                        pass
                dyn = ld.get("dynamicLotDetails") or {}
                if dyn:
                    lot.bid_status = dyn.get("bidStatus") or lot.bid_status
                    lot.sale_status = dyn.get("saleStatus") or lot.sale_status
                    for k, attr in (("currentBid", "current_bid"),
                                    ("buyTodayBid", "buy_now")):
                        try:
                            val = float(dyn.get(k) or 0)
                            if val:
                                setattr(lot, attr, val)
                        except Exception:
                            pass
                acv = _acv(ld.get("lotPlugAcv"))
                if acv:
                    lot.retail_value = acv
                start = _start_bid(ld.get("la"))
                if start:
                    lot.min_bid = start
                lot.extra.setdefault("vehicle_type", ld.get("vehTypDesc"))
                lot.extra["reserve_met"] = bool(dyn.get("sellerReserveMet"))
                lot.extra["lot_sold"] = bool(dyn.get("lotSold"))

        # 2) images (full gallery + engine video, thumbnail, hi-res)
        if isinstance(img_res, Exception):
            log.debug("images api failed %s: %s", ln, img_res)
        else:
            il = ((img_res or {}).get("data") or {}).get("imagesList") or {}
            imgs = il.get("IMAGE") or []
            if imgs:
                urls, thumbs, hires, types = [], [], [], []
                for i in imgs:
                    if not isinstance(i, dict):
                        continue
                    full = i.get("fullUrl") or i.get("highResUrl")
                    if full:
                        urls.append(str(full))
                    if i.get("thumbnailUrl"):
                        thumbs.append(str(i["thumbnailUrl"]))
                    if i.get("highResUrl"):
                        hires.append(str(i["highResUrl"]))
                    if i.get("imageTypeDescription"):
                        types.append(str(i["imageTypeDescription"]))
                lot.images = urls
                lot.image_count = len(urls)
                lot.extra["image_thumbs"] = thumbs
                lot.extra["image_hires"] = hires
                lot.extra["image_types"] = types
                vids = il.get("ENGINE_VIDEO_SOUND") or []
                if vids:
                    lot.extra["engine_video"] = [
                        v.get("highResUrl") or v.get("fullUrl")
                        for v in vids if isinstance(v, dict)]

        # 3) vehicle announcements (one owner, fleet vehicle, etc.)
        if isinstance(ann_res, Exception):
            log.debug("announcements api failed %s: %s", ln, ann_res)
        else:
            ann = ((ann_res or {}).get("data") or {}).get("vehicleAnnouncements") or {}
            if ann:
                lot.extra["announcements"] = ann
                crit = ann.get("critical_announcements") or []
                if crit:
                    lot.extra["announcement_flags"] = crit

        # 4) condition-report damage detail — needs real crDamages from step 1
        if cr_damages:
            try:
                slim = [{
                    "aasc_item_description": d.get("aasc_item_description"),
                    "aasc_damage_description": d.get("aasc_damage_description"),
                    "aasc_severity_description": d.get("aasc_severity_description"),
                    "image_file_url": d.get("image_file_url"),
                    "image_thumbnail_url": d.get("image_thumbnail_url"),
                    "damage_area": d.get("damage_area"),
                    "detection_area": d.get("detection_area"),
                    "damageDescription": d.get("damageDescription"),
                } for d in cr_damages if isinstance(d, dict)]
                d = await self.f.page_post(
                    f"{BASE}/public/data/lotdetails/damageDetails/{ln}",
                    {"crDamages": json.dumps(slim)}, referer=f"{BASE}/lot/{ln}")
                det = (d or {}).get("damageDetails") or {}
                if det:
                    groups, flat = {}, []
                    for group, items in det.items():
                        if not isinstance(items, list):
                            continue
                        groups[group] = len(items)
                        for it in items:
                            if isinstance(it, dict) and it.get("damageDescription"):
                                flat.append({
                                    "panel": it.get("damageDescription"),
                                    "severity": it.get("damageSeverityDescription"),
                                    "area": group,
                                    "source": it.get("damageSource"),
                                })
                    if flat:
                        lot.extra["damage_details"] = flat
                        lot.extra["damage_detail_count"] = len(flat)
                        lot.extra["damage_groups"] = groups
                        ok = True
            except Exception as e:
                log.debug("damage api failed %s: %s", ln, e)

        if cr_damages:
            lot.extra["cr_damages"] = [
                {k: d.get(k) for k in (
                    "aasc_item_description", "aasc_damage_description",
                    "aasc_severity_description", "damage_area",
                    "image_file_url", "damageDescription")}
                for d in cr_damages if isinstance(d, dict)]

        if primary_ok:
            lot.detail_enriched = True
            lot.extra["detail_enriched"] = True
        else:
            lot.extra["detail_enriched"] = False
        return lot

    # ==================================================================
    # BID POLLING
    # ==================================================================
    async def poll_bid_updates(self, yard_number: str, duration_s: int = 0,
                               interval_s: float = 12.0) -> int:
        """Poll one yard repeatedly, recording every upward bid movement."""
        added = 0
        start = asyncio.get_event_loop().time()
        while True:
            lots = await self.lots_for_yard(yard_number, max_lots=400)
            for lot in lots:
                cur = self.store._conn.execute(
                    "SELECT current_bid FROM lots WHERE lot_number=?",
                    (lot.lot_number,))
                r = cur.fetchone()
                old = float(r[0] or 0) if r else 0.0
                if lot.current_bid > old:
                    self.store.add_bid(Bid(
                        lot_number=lot.lot_number, ts=iso(),
                        amount=lot.current_bid, bidder_type="poll",
                    ))
                    self.store.upsert_lot(lot)
                    added += 1
            if duration_s and asyncio.get_event_loop().time() - start >= duration_s:
                break
            await asyncio.sleep(interval_s)
        return added
