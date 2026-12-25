"""Anti-detect browser engine.

Base browser layer. Configurable engine:
  - patchright (recommended)  — patched Playwright with stealth baked in
  - camoufox  — anti-detect Firefox (fonts, screen, math noise)
  - vanilla playwright  — last resort with manual stealth scripts

The engine is chosen by config; everything above this layer only ever
sees a plain `page` and `context` object, so engines stay swappable.

Key anti-detect properties enforced here:
  - real Chrome / Chromium fingerprint data (not hardcoded headless values)
  - WebGL vendor/renderer spoofed on vanilla engines
  - consistent timezone / locale / geolocation per proxy exit
  - no navigator.webdriver, no CDP runtime leak (patchright)
"""

from __future__ import annotations

import asyncio
import json
import logging
import random
from typing import Any, Optional
from urllib.parse import unquote, urlparse

from .config import BrowserEngine, Settings

log = logging.getLogger("copart.browser")

STEALTH_INIT_SCRIPT = r"""
// Minimal stealth for vanilla engines (patchright/camoufox need far less).
(() => {
  const over = (obj, prop, value) => {
    try {
      Object.defineProperty(obj, prop, { get: () => value, configurable: true });
    } catch (_) {}
  };
  over(navigator, 'webdriver', undefined);
  // chrome object present in real Chrome
  if (!window.chrome) { window.chrome = { runtime: {} }; }
  // permissions query consistent with notifications
  const origQuery = window.navigator.permissions && window.navigator.permissions.query;
  if (origQuery) {
    window.navigator.permissions.query = (p) =>
      p && p.name === 'notifications'
        ? Promise.resolve({ state: Notification.permission })
        : origQuery(p);
  }
  // plugins / mimeTypes non-empty
  over(navigator, 'plugins', [1, 2, 3, 4, 5]);
  over(navigator, 'languages', ['en-US', 'en']);
  // WebGL spoof (vendor/renderer like common Intel UHD)
  const spoof = (proto) => {
    const getParam = proto.getParameter;
    proto.getParameter = function (p) {
      if (p === 37445) return 'Intel Inc.';
      if (p === 37446) return 'Intel Iris OpenGL Engine';
      return getParam.apply(this, arguments);
    };
  };
  try { spoof(HTMLCanvasElement.prototype.getContext('webgl').__proto__); } catch (_) {}
  try { spoof(HTMLCanvasElement.prototype.getContext('webgl2').__proto__); } catch (_) {}
})();
"""


# Per-page stealth, applied to every page we create. The remote browser runs
# on Linux, so without this an attached context reports platform=Linux x86_64
# next to a Windows user-agent: a contradiction detectors look for.
STEALTH_PAGE_SCRIPT = r"""
(() => {
  try {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined, configurable: true });
  } catch (_) {}
  try {
    Object.defineProperty(navigator, 'platform', { get: () => 'Win32', configurable: true });
  } catch (_) {}
  try {
    Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'], configurable: true });
  } catch (_) {}
  try {
    Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8, configurable: true });
  } catch (_) {}
  if (!window.chrome) { window.chrome = { runtime: {} }; }
})();
"""


def parse_playwright_proxy(raw: Optional[str]) -> Optional[dict[str, str]]:
    """Convert a proxy string into Playwright/Patchright's required proxy dict.

    Chromium rejects credentials embedded inside `proxy["server"]` with
    ERR_NO_SUPPORTED_PROXIES; username and password MUST be passed separately.
    Supports both `http://user:pass@host:port` and Webshare `host:port:user:pass`.
    """
    if not raw or not str(raw).strip():
        return None
    s = str(raw).strip()
    if "://" not in s:
        parts = s.split(":")
        if len(parts) == 4 and parts[1].isdigit():
            host, port, user, pwd = parts
            return {
                "server": f"http://{host}:{port}",
                "username": user,
                "password": pwd,
            }
        s = f"http://{s}"

    u = urlparse(s)
    if not u.hostname:
        return None
    scheme = (u.scheme or "http").lower()
    host_port = f"{u.hostname}:{u.port}" if u.port else u.hostname
    out: dict[str, str] = {"server": f"{scheme}://{host_port}"}
    if u.username:
        out["username"] = unquote(u.username)
    if u.password:
        out["password"] = unquote(u.password)
    return out


class BrowserEngine2:
    """Owns one persistent anti-detect browser context with fingerprint
    consistent per proxy exit."""

    def __init__(self, settings: Settings, proxy_url: Optional[str] = None):
        self.settings = settings
        self.proxy_url = proxy_url
        self._pw = None
        self._browser = None
        self._context = None
        self._lock = asyncio.Lock()
        self._fp = self._pick_fingerprint()

    # ------------------------------------------------------------------
    def _pick_fingerprint(self) -> dict[str, Any]:
        fps = self.settings.fingerprints
        if fps:
            return dict(random.choice(fps))
        return {
            "viewport": {"width": random.randint(1280, 1920), "height": random.randint(720, 1080)},
            "locale": "en-US",
            "timezone_id": "America/New_York",
            "user_agent": None,  # engine default (real UA from binary)
        }

    # ------------------------------------------------------------------
    async def start(self) -> None:
        async with self._lock:
            if self._browser is not None:
                return
            # Remote/containerized Chromium (Browserless or any CDP endpoint).
            # Must be checked before the engine branches: when we connect to an
            # existing browser we do not launch or proxy it ourselves.
            if self.settings.cdp_url:
                from playwright.async_api import async_playwright

                self._pw = await async_playwright().start()
                self._browser = await self._pw.chromium.connect_over_cdp(
                    self.settings.cdp_url,
                    timeout=self.settings.nav_timeout_ms,
                )
                log.info(
                    "browser connected over CDP endpoint=%s",
                    # Never log the token in the query string.
                    self.settings.cdp_url.split("?")[0],
                )
                return
            engine = self.settings.engine
            proxy = parse_playwright_proxy(self.proxy_url or self.settings.proxy_server)
            if engine is BrowserEngine.PATCHRIGHT:
                from patchright.async_api import async_playwright

                self._pw = await async_playwright().start()
                launch_args = [
                    "--disable-blink-features=AutomationControlled",
                    "--no-sandbox",
                    "--disable-dev-shm-usage",
                ]
                try:
                    self._browser = await self._pw.chromium.launch(
                        headless=self.settings.headless,
                        channel="chrome",  # real Chrome binary when installed
                        proxy=proxy,
                        args=launch_args,
                    )
                except Exception as exc:
                    log.warning(
                        "chrome channel unavailable (%s); falling back to bundled chromium",
                        exc,
                    )
                    self._browser = await self._pw.chromium.launch(
                        headless=self.settings.headless,
                        proxy=proxy,
                        args=launch_args,
                    )
            elif engine is BrowserEngine.CAMOUFOX:
                from camoufox.async_api import AsyncCamoufox

                self._camoufox_cm = AsyncCamoufox(
                    headless="virtual" if self.settings.headless else False,
                    proxy=self.proxy_url or self.settings.proxy_server,
                    geoip=True,
                    humanize=True,
                )
                self._browser = await self._camoufox_cm.__aenter__()
                self._pw = None
            else:
                from playwright.async_api import async_playwright

                self._pw = await async_playwright().start()
                self._browser = await self._pw.chromium.launch(
                    headless=self.settings.headless,
                    proxy=proxy,
                    args=[
                        "--disable-blink-features=AutomationControlled",
                        "--no-sandbox",
                    ],
                )
            log.info("browser started engine=%s proxy=%s", engine.value, bool(proxy))

    # ------------------------------------------------------------------
    async def context(self):
        """Persistent storage context; survives restarts via user_data_dir
        semantics handled by SessionManager (cookies persisted separately)."""
        async with self._lock:
            if self._context is None:
                if self.settings.cdp_url:
                    # A CDP-attached browser's default context reports
                    # `HeadlessChrome/...` and leaves navigator.webdriver=true.
                    # Reusing it handed Copart an obvious bot fingerprint, so
                    # build a fresh context that looks like desktop Chrome.
                    self._context = await self._cdp_context()
                    self._context.set_default_timeout(self.settings.nav_timeout_ms)
                    self._context.set_default_navigation_timeout(
                        self.settings.nav_timeout_ms
                    )
                    return self._context
                kw: dict[str, Any] = {
                    "viewport": self._fp["viewport"],
                    "locale": self._fp.get("locale", "en-US"),
                    "timezone_id": self._fp.get("timezone_id", "America/New_York"),
                    "color_scheme": "light",
                    "device_scale_factor": random.choice([1, 1, 2]),
                }
                if self._fp.get("user_agent"):
                    kw["user_agent"] = self._fp["user_agent"]
                if self.settings.engine is not BrowserEngine.CAMOUFOX:
                    kw["java_script_enabled"] = True
                self._context = await self._browser.new_context(**kw)
                if self.settings.engine is BrowserEngine.VANILLA:
                    await self._context.add_init_script(STEALTH_INIT_SCRIPT)
                self._context.set_default_timeout(self.settings.nav_timeout_ms)
                self._context.set_default_navigation_timeout(self.settings.nav_timeout_ms)
            return self._context

    async def new_page(self):
        ctx = await self.context()
        page = await ctx.new_page()
        try:
            await page.add_init_script(STEALTH_PAGE_SCRIPT)
        except Exception:
            pass
        return page

    # ------------------------------------------------------------------
    async def _cdp_context(self):
        """Build a desktop-Chrome-looking context on a remote CDP browser.

        Falls back to the endpoint's default context only if creating one
        fails: a wrong UA still fetches better than no page at all.
        """
        fp = self._fp or {}
        ua = fp.get("user_agent") or self._desktop_ua()
        kw: dict[str, Any] = {
            "user_agent": ua,
            "viewport": fp.get("viewport") or {"width": 1366, "height": 768},
            "locale": fp.get("locale", "en-US"),
            "timezone_id": fp.get("timezone_id", "America/New_York"),
            "color_scheme": "light",
            "device_scale_factor": 1,
            "java_script_enabled": True,
        }
        try:
            ctx = await self._browser.new_context(**kw)
            log.info("CDP context created ua=%s", ua[:48])
            return ctx
        except Exception as e:
            log.warning("CDP new_context failed (%s); using default context", e)
            if self._browser.contexts:
                return self._browser.contexts[0]
            raise

    def _desktop_ua(self) -> str:
        """Real-looking desktop Chrome UA matching the remote binary's major
        version, so the UA does not contradict the browser it runs on."""
        major = "131"
        try:
            ver = str(self._browser.version or "")
            if ver:
                major = ver.split(".")[0]
        except Exception:
            pass
        return (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            f"(KHTML, like Gecko) Chrome/{major}.0.0.0 Safari/537.36"
        )

    # ------------------------------------------------------------------
    async def stop(self) -> None:
        async with self._lock:
            for closer in (
                lambda: self._context.close() if self._context else None,
                lambda: self._browser.close() if self._browser else None,
            ):
                try:
                    r = closer()
                    if r is not None:
                        await r
                except Exception:
                    pass
            if self._pw is not None:
                try:
                    await self._pw.stop()
                except Exception:
                    pass
            if getattr(self, "_camoufox_cm", None) is not None:
                try:
                    await self._camoufox_cm.__aexit__(None, None, None)
                except Exception:
                    pass
            self._context = None
            self._browser = None
            self._pw = None
            log.info("browser stopped")

    async def restart(self, proxy_url: Optional[str] = None) -> None:
        if proxy_url is not None:
            self.proxy_url = proxy_url
        await self.stop()
        await self.start()

    # ------------------------------------------------------------------
    def export_state(self) -> Optional[dict[str, Any]]:
        """Storage state (cookies + localStorage) for persistence."""
        if self._context is None:
            return None
        try:
            return json.loads(json.dumps(self._context.storage_state(), default=str)) if not asyncio.iscoroutinefunction(getattr(self._context, 'storage_state', None)) else None
        except Exception:
            return None

    async def export_state_async(self) -> Optional[dict[str, Any]]:
        if self._context is None:
            return None
        try:
            return await self._context.storage_state()
        except Exception:
            return None
