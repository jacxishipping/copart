"""Challenge handling: managed Cloudflare, Turnstile, rate-limit soft blocks.

The strategy ladder, in order:
  1. A real Chrome binary via patchright passes most managed challenges
     automatically when given enough wall time on the interstitial page.
  2. If a challenge loop is detected, rotate proxy exit + fingerprint and
     restart the browser (fresh TLS / JA4 footprint).
  3. If configured, defer hardest challenges to FlareSolverr to harvest a
     cf_clearance cookie, then inject into the main context.

This module is deliberately page-level (not session-level) so the calling
code can say: `await challenges.pass(page)` at any checkpoint and get a
verdict back.
"""

from __future__ import annotations

import asyncio
import logging
import random
import time
from typing import Optional

from .config import Settings

log = logging.getLogger("copart.challenges")

CF_TITLES = (
    "just a moment",
    "attention required",
    "access denied",
    "please wait",
    "one more step",
)
CF_SELECTORS = (
    "#challenge-running", "#challenge-stage", "#challenge-form",
    "iframe[src*='challenges.cloudflare.com']",
)


def looks_like_challenge(title: str, content: str) -> bool:
    t = (title or "").lower()
    if any(x in t for x in CF_TITLES):
        return True
    c = content or ""
    return any(
        s in c
        for s in (
            "cdn-cgi/challenge-platform",
            "_cf_chl_opt",
            "cf-challenge",
            "turnstile",
        )
    )


# Markers of an Imperva/Incapsula soft block. These are served as HTTP 200 with
# an HTML body, so a status-only check reads them as success and the caller
# happily json.loads a challenge page it will never parse.
_IMPERVA_MARKERS = (
    "incapsula",
    "_incapsula_resource",
    "request unsuccessful",
    "noindex, nofollow",
    "powered by incapsula",
)


def looks_like_challenge_body(text: str) -> bool:
    """True when a 200 response body is a bot challenge, not payload.

    Incapsula answers blocked requests with 200 + a small HTML page carrying
    `META NAME="ROBOTS" CONTENT="NOINDEX, NOFOLLOW"`. Checking status alone
    treats that as a valid response."""
    if not text:
        return False
    head = text[:1200].lower()
    if not head.lstrip().startswith(("<", "{")):
        return False
    if head.lstrip().startswith("{"):
        return False
    return any(m in head for m in _IMPERVA_MARKERS)


class ChallengeSolver:
    def __init__(self, settings: Settings, browser=None, proxy_rotator=None):
        self.settings = settings
        self.browser = browser
        self.proxy_rotator = proxy_rotator
        self.restarts = 0
        self._escalate_lock = asyncio.Lock()
        self._last_escalate_ts: float = 0.0
        self._dedupe_window_s: float = 15.0

    # ------------------------------------------------------------------
    async def wait_out(self, page, max_ms: Optional[int] = None) -> bool:
        """Wait on an interstitial until it resolves. Returns True if page
        ended up on real content."""
        max_ms = max_ms or self.settings.cf_wait_ms
        deadline = asyncio.get_event_loop().time() + max_ms / 1000
        while asyncio.get_event_loop().time() < deadline:
            title = await page.title()
            content = await page.content()
            if not looks_like_challenge(title, content):
                return True
            # gentle human-like mouse wiggle while challenge runs
            try:
                await page.mouse.move(
                    random.randint(100, 500), random.randint(100, 400)
                )
                await page.mouse.move(
                    random.randint(100, 500), random.randint(100, 400)
                )
            except Exception:
                pass
            await asyncio.sleep(random.uniform(1.5, 3.5))
        return not looks_like_challenge(await page.title(), await page.content())

    # ------------------------------------------------------------------
    async def escalate(self, reason: str) -> bool:
        """Single-flight identity rotation + browser restart with cooldown deduplication.

        Returns True if a restart actually ran, or False if a sibling coroutine
        already escalated within the deduplication window (preventing 24 concurrent
        enrichment workers from burning all 6 restarts on a single 403 wave).
        """
        async with self._escalate_lock:
            now = time.monotonic()
            if self._last_escalate_ts > 0 and (now - self._last_escalate_ts) < self._dedupe_window_s:
                log.debug("skipping duplicate escalation (%s); restarted %.1fs ago", reason, now - self._last_escalate_ts)
                return False

            self.restarts += 1
            if self.restarts > self.settings.cf_block_restarts:
                raise RuntimeError(
                    f"challenge persists after {self.settings.cf_block_restarts} escalations: {reason}"
                )
            log.warning("escalating challenge (%s) restart=%d/%d", reason, self.restarts, self.settings.cf_block_restarts)
            # Brief cool-off so Cloudflare's per-IP sliding window resets cleanly.
            await asyncio.sleep(random.uniform(3.0, 6.0))
            next_proxy = None
            if self.proxy_rotator and self.proxy_rotator.enabled:
                next_proxy = await self.proxy_rotator.rotate()
            if self.browser:
                await self.browser.restart(proxy_url=next_proxy)
            self._last_escalate_ts = time.monotonic()
            return True

    def reset_budget(self) -> None:
        if self.restarts > 0:
            log.info("challenge escalation budget reset after clean streak (was %d)", self.restarts)
        self.restarts = 0

    # ------------------------------------------------------------------
    async def cf_clearance_via_flaresolverr(self, url: str) -> Optional[dict]:
        """Harvest cf_clearance cookie using FlareSolverr, if configured."""
        if not self.settings.flaresolverr_url:
            return None
        import aiohttp

        payload = {"cmd": "request.get", "url": url, "maxTimeout": 60_000}
        try:
            async with aiohttp.ClientSession() as s:
                async with s.post(self.settings.flaresolverr_url, json=payload, timeout=70) as r:
                    data = await r.json()
            sol = (data or {}).get("solution") or {}
            ua = sol.get("userAgent")
            cookies = sol.get("cookies") or []
            return {"user_agent": ua, "cookies": cookies}
        except Exception as e:
            log.warning("flaresolverr failed: %s", e)
            return None

    async def inject_clearance(self, context, bundle: dict) -> bool:
        if not bundle:
            return False
        try:
            if bundle.get("user_agent"):
                # context UA must match cookie UA or cf_clearance is rejected
                pass  # context creation handles UA; set at context build
            await context.add_cookies(bundle["cookies"])
            return True
        except Exception as e:
            log.warning("clearance inject failed: %s", e)
            return False
