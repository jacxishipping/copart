"""Proxy rotation with health scoring."""

from __future__ import annotations

import asyncio
import itertools
import logging
import random
import time
from typing import Optional

from .config import Settings

log = logging.getLogger("copart.proxy")


class ProxyRotator:
    """Round-robin with health memory. Score-based: proxies that produce
    challenges or time out get cooling-off penalties."""

    def __init__(self, settings: Settings):
        self.settings = settings
        self._pool = list(settings.proxy_pool) or ([settings.proxy_server] if settings.proxy_server else [])
        self._scores: dict[str, float] = {p: 1.0 for p in self._pool}
        self._last_used: dict[str, float] = {p: 0.0 for p in self._pool}
        self._cycle = itertools.cycle(self._pool) if self._pool else None
        self._lock = asyncio.Lock()

    @property
    def enabled(self) -> bool:
        return bool(self._pool)

    def current(self) -> Optional[str]:
        if not self._pool:
            return None
        healthy = [p for p in self._pool if self._scores[p] > 0.2]
        pool = healthy or self._pool
        return max(pool, key=lambda p: self._scores[p] / (1 + time.time() - self._last_used[p]))

    async def rotate(self) -> Optional[str]:
        async with self._lock:
            if not self._pool:
                return None
            p = next(self._cycle)
            self._last_used[p] = time.time()
            return p

    def penalize(self, proxy: Optional[str], amount: float = 0.25) -> None:
        if proxy and proxy in self._scores:
            self._scores[proxy] = max(0.0, self._scores[proxy] - amount)
            if self._scores[proxy] == 0.0:
                log.warning("proxy benched: %s", self._mask(proxy))

    def reward(self, proxy: Optional[str], amount: float = 0.1) -> None:
        if proxy and proxy in self._scores:
            self._scores[proxy] = min(1.0, self._scores[proxy] + amount)

    @staticmethod
    def _mask(p: str) -> str:
        try:
            head, _, tail = p.rpartition("@")
            return f"{head[:12]}...@{tail}" if head else p
        except Exception:
            return "***"

    def mark_used(self, proxy: Optional[str]) -> None:
        if proxy:
            self._last_used[proxy] = time.time()
