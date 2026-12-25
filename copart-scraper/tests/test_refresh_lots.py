import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock

import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from copart.config import Settings
from copart.models import Lot
from copart.orchestrator import Orchestrator


class TestRefreshLots(unittest.IsolatedAsyncioTestCase):
    async def test_refresh_lots_fetches_and_upserts_new_and_existing_lots(self):
        with tempfile.TemporaryDirectory() as tmp:
            settings = Settings(db_path=str(Path(tmp) / "test.db"))
            orch = Orchestrator(settings)
            orch.browser.start = AsyncMock()
            orch.browser.stop = AsyncMock()
            orch.fetcher.stop = AsyncMock()

            async def fake_lot_detail(lot: Lot) -> Lot:
                lot.make = "TOYOTA"
                lot.model = "CAMRY"
                lot.year = "2022"
                lot.current_bid = 5500.0
                lot.detail_enriched = True
                return lot

            orch.scraper.lot_detail = AsyncMock(side_effect=fake_lot_detail)

            try:
                res = await orch.refresh_lots(["77057916", "bad-id!", "77057916", "67277156"])

                self.assertEqual(res["requested"], 2)
                self.assertEqual(res["refreshed"], 2)
                self.assertEqual(res["failed"], 0)
                self.assertEqual(res["lots_total"], 2)
                self.assertEqual(orch.store.lot_count(), 2)
                orch.browser.start.assert_awaited_once()
                orch.browser.stop.assert_awaited_once()
                orch.fetcher.stop.assert_awaited_once()
            finally:
                orch.store._conn.close()


if __name__ == "__main__":
    unittest.main()
