"""Fetch layer: human-like page fetch with challenge checkpoints + JSON API
fetch inside the trusted browser context."""

from __future__ import annotations

import asyncio
import json
import logging
import random
from typing import Any, Optional

from .browser import BrowserEngine2
from .challenges import (
    ChallengeSolver,
    looks_like_challenge,
    looks_like_challenge_body,
)
from .config import Settings
from .proxy import ProxyRotator

log = logging.getLogger("copart.fetch")

BASE = "https://www.copart.com"


class AdaptiveThrottle:
    """Dynamically scales request delay: fast on clean 200s, backs off on 429/challenges."""

    def __init__(self, base_delay_s: tuple[float, float] = (0.3, 1.0)):
        lo, hi = base_delay_s
        self.lo = max(0.05, float(min(lo, hi)))
        self.hi = max(self.lo, float(max(lo, hi)))
        self.scale: float = 1.0
        self._clean_streak: int = 0

    def on_success(self) -> None:
        self._clean_streak += 1
        if self._clean_streak >= 15:
            self._clean_streak = 0
            self.scale = max(0.5, round(self.scale * 0.9, 3))

    def on_throttle(self) -> None:
        self._clean_streak = 0
        self.scale = min(8.0, max(2.0, round(self.scale * 2.0, 3)))

    def next_delay(self) -> float:
        raw = random.uniform(self.lo, self.hi) * self.scale
        return max(0.1, min(20.0, raw))


class Fetcher:
    def __init__(self, settings: Settings, browser: BrowserEngine2,
                 solver: ChallengeSolver, rotator: ProxyRotator):
        self.s = settings
        self.browser = browser
        self.solver = solver
        self.rotator = rotator
        self._proxy_now = rotator.current()
        self._req_count = 0
        self._clean_since_reset = 0
        self._page: Optional[Any] = None
        self._page_lock = asyncio.Lock()
        self.throttle = AdaptiveThrottle(settings.request_delay_s)

    def _record_clean_response(self) -> None:
        self.throttle.on_success()
        self._clean_since_reset += 1
        if self._clean_since_reset >= 40:
            self._clean_since_reset = 0
            self.solver.reset_budget()

    async def _escalate(self, reason: str) -> None:
        self._clean_since_reset = 0
        restarted = await self.solver.escalate(reason)
        if restarted:
            async with self._page_lock:
                self._page = None

    # ------------------------------------------------------------------
    async def _get_page(self):
        async with self._page_lock:
            if self._page is None or self._page.is_closed():
                self._page = await self.browser.new_page()
            return self._page

    def _jitter(self) -> float:
        return self.throttle.next_delay()

    async def wait_jitter(self) -> None:
        await asyncio.sleep(self._jitter())

    # ------------------------------------------------------------------
    async def _check_rotation(self):
        self._req_count += 1
        if self._req_count % self.s.rotate_proxy_every_n_requests == 0 and self.rotator.enabled:
            self._proxy_now = await self.rotator.rotate()
            await self.browser.restart(proxy_url=self._proxy_now)
            async with self._page_lock:
                self._page = None

    # ------------------------------------------------------------------
    async def html(self, url: str, checkpoint: bool = True) -> str:
        """Fetch rendered HTML; auto-pass managed challenges."""
        for attempt in range(self.s.max_retries):
            try:
                await self._check_rotation()
                page = await self._get_page()
                await page.goto(url, wait_until="domcontentloaded")
                await page.wait_for_timeout(random.randint(600, 1800))
                if checkpoint:
                    ok = await self.solver.wait_out(page)
                    if not ok:
                        await self._escalate(f"challenge loop on {url}")
                        continue
                html = await page.content()
                if looks_like_challenge(await page.title(), html):
                    await self._escalate(f"post-html challenge on {url}")
                    continue
                return html
            except Exception as e:
                detail = str(e).splitlines()[0][:140]
                log.warning(
                    "html attempt=%d %s err=%s (%s)",
                    attempt + 1,
                    url,
                    type(e).__name__,
                    detail,
                )
                if self.rotator.enabled and any(
                    tok in detail for tok in ("ERR_PROXY", "ERR_TUNNEL", "ERR_CONNECTION", "ERR_TIMED_OUT")
                ):
                    self.rotator.penalize(self._proxy_now)
                    self._proxy_now = await self.rotator.rotate()
                    await self.browser.restart(proxy_url=self._proxy_now)
                    async with self._page_lock:
                        self._page = None
                await asyncio.sleep(2 + attempt * 2)
        raise RuntimeError(f"html fetch failed after retries: {url}")

    # ------------------------------------------------------------------
    async def _ensure_site_page(self, referer: Optional[str] = None):
        """Make sure the current page is on the Copart origin so in-page
        fetch() is same-origin (about:blank fetch = guaranteed CORS fail).

        Guarded by _page_lock so concurrent workers (e.g. 8 enrich workers x 3
        parallel lot_detail calls) never race multiple page.goto() navigations
        on the same tab and abort each other.
        """
        async with self._page_lock:
            if self._page is None or self._page.is_closed():
                self._page = await self.browser.new_page()
            page = self._page
            url = page.url or ""
            if not url.startswith(f"{BASE}/"):
                target = referer or f"{BASE}/"
                await page.goto(target, wait_until="domcontentloaded")
                await self.solver.wait_out(page)
            return page

    # ------------------------------------------------------------------
    async def api_json(self, url: str, referer: Optional[str] = None) -> Any:
        """Fire fetch() from inside the page — inherits cookies, TLS,
        fingerprint, cf_clearance. Best for Copart's JSON APIs."""
        last_err: Optional[Exception] = None
        for attempt in range(self.s.max_retries):
            try:
                page = await self._ensure_site_page(referer)
                args = json.dumps({
                    "u": url,
                    "r": referer or f"{BASE}/",
                })
                result = await page.evaluate(
                    """async ({u, r}) => {
                        const res = await fetch(u, {
                            headers: { 'accept': 'application/json',
                                       'referer': r },
                            credentials: 'include'
                        });
                        const status = res.status;
                        const text = await res.text();
                        return { status, text: text.slice(0, 2000000) };
                    }""",
                    json.loads(args),
                )
                status = result.get("status")
                text = result.get("text", "")
                if status == 403 or "cf-mitigated" in text.lower():
                    self.throttle.on_throttle()
                    await self._escalate(f"api 403 {url}")
                    continue
                if status == 429:
                    self.throttle.on_throttle()
                    await asyncio.sleep(random.uniform(4, 9))
                    continue
                # A block can arrive as 200 + challenge HTML. Parsing that as
                # JSON fails silently and the lot is stored empty, so treat it
                # as a hard rate-limit and back off instead of retrying hot.
                if looks_like_challenge_body(text):
                    self.throttle.on_throttle()
                    log.warning("api challenged status=%s len=%d %s", status, len(text), url)
                    await asyncio.sleep(random.uniform(8, 15))
                    await self._escalate(f"api challenge body {url}")
                    continue
                try:
                    parsed = json.loads(text)
                    self._record_clean_response()
                    return parsed
                except json.JSONDecodeError:
                    log.warning("api non-json status=%s len=%d", status, len(text))
                    last_err = RuntimeError("non-json response")
                    continue
            except Exception as e:
                last_err = e
                detail = str(e).splitlines()[0][:140]
                if any(tok in detail for tok in ("Failed to fetch", "Target closed", "Execution context was destroyed")):
                    async with self._page_lock:
                        if self._page is not None and self._page.is_closed():
                            self._page = None
                    log.debug("api attempt=%d transient mid-restart %s (%s)", attempt + 1, url, detail)
                    await asyncio.sleep(random.uniform(1.5, 3.5))
                    continue
                log.warning("api attempt=%d %s err=%s (%s)", attempt + 1, url, type(e).__name__, detail)
                await asyncio.sleep(2 + attempt * 2)
        raise RuntimeError(f"api fetch failed: {url}: {last_err}")

    async def stop(self):
        async with self._page_lock:
            if self._page and not self._page.is_closed():
                try:
                    await self._page.close()
                except Exception:
                    pass
                self._page = None

    # ------------------------------------------------------------------
    async def page_post(self, url: str, body: dict, referer: Optional[str] = None) -> Any:
        """POST JSON from inside the page (same-origin, cookies, TLS)."""
        last_err: Optional[Exception] = None
        for attempt in range(self.s.max_retries):
            try:
                page = await self._ensure_site_page(referer)
                result = await page.evaluate(
                    """async ({u, b}) => {
                        const res = await fetch(u, {
                            method: 'POST',
                            headers: { 'accept': 'application/json',
                                       'content-type': 'application/json' },
                            credentials: 'include',
                            body: JSON.stringify(b)
                        });
                        const status = res.status;
                        const text = await res.text();
                        return { status, text: text.slice(0, 2000000) };
                    }""",
                    {"u": url, "b": body},
                )
                status = result.get("status")
                text = result.get("text", "")
                if status == 403:
                    self.throttle.on_throttle()
                    await self._escalate(f"post 403 {url}")
                    continue
                if status == 429:
                    self.throttle.on_throttle()
                    await asyncio.sleep(random.uniform(4, 9))
                    continue
                if looks_like_challenge_body(text):
                    self.throttle.on_throttle()
                    log.warning("post challenged status=%s len=%d %s", status, len(text), url)
                    await asyncio.sleep(random.uniform(8, 15))
                    await self._escalate(f"post challenge body {url}")
                    continue
                try:
                    parsed = json.loads(text)
                    self._record_clean_response()
                    return parsed
                except json.JSONDecodeError:
                    log.warning("post non-json status=%s len=%d", status, len(text))
                    last_err = RuntimeError("non-json")
                    continue
            except Exception as e:
                last_err = e
                detail = str(e).splitlines()[0][:140]
                if any(tok in detail for tok in ("Failed to fetch", "Target closed", "Execution context was destroyed")):
                    async with self._page_lock:
                        if self._page is not None and self._page.is_closed():
                            self._page = None
                    log.debug("post attempt=%d transient mid-restart %s (%s)", attempt + 1, url, detail)
                    await asyncio.sleep(random.uniform(1.5, 3.5))
                    continue
                log.warning("post attempt=%d %s err=%s (%s)", attempt + 1, url, type(e).__name__, detail)
                await asyncio.sleep(2 + attempt * 2)
        raise RuntimeError(f"page_post failed: {url}: {last_err}")
