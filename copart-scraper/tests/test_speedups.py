import asyncio
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from copart.config import Settings
from copart.fetcher import AdaptiveThrottle
from copart.models import Bid, Lot, Sale
from copart.scraper import CopartScraper
from copart.storage import Store


class FakeFetcher:
    def __init__(self, delay_s: float = 0.0):
        self.delay_s = delay_s
        self.calls: list[tuple[str, str, dict | None]] = []

    async def wait_jitter(self):
        return None

    async def page_post(self, url: str, body: dict, referer=None):
        self.calls.append(("POST", url, body))
        if self.delay_s:
            await asyncio.sleep(self.delay_s)
        if "vehicle-finder-search-results" in url:
            page = int(body.get("page", 0))
            size = int(body.get("size", 100))
            total = 250
            start = page * size
            count = max(0, min(size, total - start))
            content = [
                {
                    "lotNumberStr": str(70000000 + start + i),
                    "ynumb": "855",
                    "yn": "CA - LOS ANGELES",
                    "locState": "CA",
                    "mkn": "TOYOTA",
                    "lm": "CAMRY",
                    "lcy": 2022,
                    "dynamicLotDetails": {"currentBid": 1000 + i},
                }
                for i in range(count)
            ]
            return {"data": {"results": {"totalElements": total, "content": content}}}
        if "lot-images" in url:
            return {
                "data": {
                    "imagesList": {
                        "IMAGE": [{"fullUrl": "https://cs.copart.com/a.jpg", "thumbnailUrl": "https://cs.copart.com/t.jpg"}]
                    }
                }
            }
        return {}

    async def api_json(self, url: str, referer=None):
        self.calls.append(("GET", url, None))
        if self.delay_s:
            await asyncio.sleep(self.delay_s)
        if "lotdetails/solr/" in url:
            return {
                "data": {
                    "lotDetails": {
                        "mkn": "HONDA",
                        "lm": "CIVIC",
                        "lcy": 2023,
                        "dynamicLotDetails": {"currentBid": 4500},
                    }
                }
            }
        if "vehicleAnnouncements" in url:
            return {"data": {"vehicleAnnouncements": {"critical_announcements": ["ONE OWNER"]}}}
        return {}


class TestScraperSpeedups(unittest.TestCase):
    def test_adaptive_throttle_backs_off_and_recovers(self):
        th = AdaptiveThrottle((0.3, 0.9))
        self.assertEqual(th.scale, 1.0)
        th.on_throttle()
        self.assertGreaterEqual(th.scale, 2.0)
        high = th.scale
        for _ in range(15):
            th.on_success()
        self.assertLess(th.scale, high)

    def test_lots_for_yard_uses_page_size_100_and_parallel_pages(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Settings(db_path=Path(tmp) / "test.db", page_size=100, yard_page_concurrency=3)
            store = Store(s.db_path)
            try:
                f = FakeFetcher(delay_s=0.02)
                scraper = CopartScraper(f, store, s)
                lots = asyncio.run(scraper.lots_for_yard("855"))
                self.assertEqual(len(lots), 250)
                search_calls = [c for c in f.calls if "vehicle-finder-search-results" in c[1]]
                self.assertEqual(len(search_calls), 3)
                for _, _, body in search_calls:
                    self.assertEqual(body["size"], 100)
            finally:
                store.close()

    def test_lot_detail_fetches_three_endpoints_concurrently(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Settings(db_path=Path(tmp) / "test.db")
            store = Store(s.db_path)
            try:
                f = FakeFetcher(delay_s=0.08)
                scraper = CopartScraper(f, store, s)
                t0 = time.perf_counter()
                lot = asyncio.run(scraper.lot_detail(Lot(lot_number="77057916")))
                elapsed = time.perf_counter() - t0
                # Sequential would take >= 0.24s; parallel finishes near ~0.08s
                self.assertLess(elapsed, 0.20)
                self.assertTrue(lot.detail_enriched)
                self.assertEqual(lot.make, "HONDA")
                self.assertEqual(lot.image_count, 1)
                self.assertEqual(lot.extra.get("announcement_flags"), ["ONE OWNER"])
            finally:
                store.close()

    def test_store_batch_upserts_and_bid_updates(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "batch.db")
            try:
                sales = [
                    Sale(
                        sale_id=f"s{i}",
                        sale_date="2026-12-25",
                        yard_number=str(i),
                        yard_name=f"Yard {i}",
                        state="CA",
                    )
                    for i in range(10)
                ]
                self.assertEqual(store.upsert_sales_batch(sales), 10)
                lots = [Lot(lot_number=str(70000000 + i), make="FORD", current_bid=500.0) for i in range(50)]
                self.assertEqual(store.upsert_lots_batch(lots), 50)
                self.assertEqual(store.lot_count(), 50)

                updated = Lot(lot_number="70000000", make="FORD", current_bid=1250.0)
                bid = Bid(lot_number="70000000", ts="2026-12-25T00:00:00Z", amount=1250.0)
                self.assertEqual(store.apply_bid_updates_batch([bid], [updated]), 1)
                self.assertEqual(store.current_bid("70000000"), 1250.0)
            finally:
                store.close()

    def test_lots_for_yard_skips_already_fetched_and_fast_skips_full_yard(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Settings(db_path=Path(tmp) / "skip.db", page_size=100, yard_page_concurrency=3)
            store = Store(s.db_path)
            try:
                # Case 1: 200 of 250 lots already known -> returns only the 50 brand-new lots
                known_partial = {str(70000000 + i) for i in range(200)}
                f1 = FakeFetcher()
                scraper1 = CopartScraper(f1, store, s)
                new_lots = asyncio.run(
                    scraper1.lots_for_yard("855", known_lots=known_partial, known_in_yard=200)
                )
                self.assertEqual(len(new_lots), 50)
                self.assertTrue(all(l.lot_number not in known_partial for l in new_lots))

                # Case 2: All 250 lots already known -> fast-skips pages 1 and 2 (only 1 search call!)
                known_all = {str(70000000 + i) for i in range(250)}
                f2 = FakeFetcher()
                scraper2 = CopartScraper(f2, store, s)
                skipped_lots = asyncio.run(
                    scraper2.lots_for_yard("855", known_lots=known_all, known_in_yard=250)
                )
                self.assertEqual(len(skipped_lots), 0)
                search_calls = [c for c in f2.calls if "vehicle-finder-search-results" in c[1]]
                self.assertEqual(len(search_calls), 1)
            finally:
                store.close()

    def test_enrich_pass_works_from_postgres_file_when_sqlite_empty(self):
        import os
        from copart.orchestrator import Orchestrator

        with tempfile.TemporaryDirectory() as tmp:
            enrich_file = Path(tmp) / "enrich_lots.txt"
            enrich_file.write_text("77057916\n77057917\n", encoding="utf-8")
            s = Settings(db_path=Path(tmp) / "empty.db", enrich_workers=2)
            orch = Orchestrator(s)
            orch.fetcher = FakeFetcher()
            orch.scraper = CopartScraper(orch.fetcher, orch.store, s)
            prev = os.environ.get("COPART_ENRICH_LOTS_FILE")
            os.environ["COPART_ENRICH_LOTS_FILE"] = str(enrich_file)
            try:
                count = asyncio.run(orch._enrich_pass(max_lots=10))
                self.assertEqual(count, 2)
                self.assertEqual(orch.store.lot_count(), 2)
            finally:
                if prev is None:
                    os.environ.pop("COPART_ENRICH_LOTS_FILE", None)
                else:
                    os.environ["COPART_ENRICH_LOTS_FILE"] = prev
                orch.store.close()

    def test_parse_playwright_proxy_splits_credentials(self):
        from copart.browser import parse_playwright_proxy

        p1 = parse_playwright_proxy("http://myuser:myp%40ss@45.38.107.97:6014")
        self.assertEqual(
            p1,
            {"server": "http://45.38.107.97:6014", "username": "myuser", "password": "myp@ss"},
        )
        p2 = parse_playwright_proxy("45.38.107.97:6014:opigpuxr:secret123")
        self.assertEqual(
            p2,
            {"server": "http://45.38.107.97:6014", "username": "opigpuxr", "password": "secret123"},
        )
        p3 = parse_playwright_proxy("socks5://10.0.0.1:1080")
        self.assertEqual(p3, {"server": "socks5://10.0.0.1:1080"})
        self.assertIsNone(parse_playwright_proxy(""))

    def test_challenge_escalate_is_single_flight_and_deduplicated(self):
        from copart.challenges import ChallengeSolver

        class FakeBrowser:
            def __init__(self):
                self.restarts = 0

            async def restart(self, proxy_url=None):
                self.restarts += 1
                await asyncio.sleep(0.02)

        async def run():
            s = Settings(cf_block_restarts=6)
            b = FakeBrowser()
            solver = ChallengeSolver(s, browser=b)
            # Shorten cool-off in test by monkeypatching random.uniform? Instead just
            # test 24 concurrent callers — 1 runs, 23 deduplicate immediately.
            import unittest.mock as mock
            with mock.patch("copart.challenges.asyncio.sleep", new=mock.AsyncMock()):
                results = await asyncio.gather(
                    *(solver.escalate(f"api 403 lot-{i}") for i in range(24))
                )
            return results, solver.restarts, b.restarts

        results, solver_restarts, browser_restarts = asyncio.run(run())
        self.assertEqual(results.count(True), 1)
        self.assertEqual(results.count(False), 23)
        self.assertEqual(solver_restarts, 1)
        self.assertEqual(browser_restarts, 1)


if __name__ == "__main__":
    unittest.main()
