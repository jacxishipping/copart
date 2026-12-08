"""Image downloader (optional; huge)."""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path

log = logging.getLogger("copart.images")


class ImageDownloader:
    def __init__(self, settings, fetcher):
        self.s = settings
        self.f = fetcher

    async def download(self, lot) -> int:
        d = self.s.images_dir / lot.lot_number
        d.mkdir(parents=True, exist_ok=True)
        n = 0
        for i, url in enumerate((lot.images or [])[:60]):
            ext = ".jpg"
            if ".png" in url:
                ext = ".png"
            elif ".webp" in url:
                ext = ".webp"
            path = d / f"{i}{ext}"
            if path.exists():
                continue
            try:
                page = await self.f._get_page()
                res = await page.request.get(url)
                body = await res.body()
                path.write_bytes(body)
                n += 1
            except Exception as e:
                log.debug("img %s/%d failed: %s", lot.lot_number, i, e)
        return n
