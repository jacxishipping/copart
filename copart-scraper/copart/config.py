"""Configuration and runtime settings."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Any, Optional

BASE_DIR = Path(os.environ.get("COPART_HOME", Path(__file__).resolve().parent.parent))


class BrowserEngine(str, Enum):
    PATCHRIGHT = "patchright"      # recommended
    CAMOUFOX = "camoufox"
    VANILLA = "vanilla"            # playwright + manual stealth
    CF_CLEARANCE = "cf_clearance"  # FlareSolverr for managed challenge


@dataclass
class Settings:
    # --- runtime ---
    headless: bool = True
    engine: BrowserEngine = BrowserEngine.PATCHRIGHT
    nav_timeout_ms: int = 45_000
    act_timeout_ms: int = 20_000
    cf_wait_ms: int = 20_000          # max wait for managed-challenge solve

    # --- networking / anti-detect ---
    proxy_server: Optional[str] = None          # http://user:pass@host:port
    proxy_pool: list[str] = field(default_factory=list)
    rotate_proxy_every_n_requests: int = 120
    request_delay_s: tuple[float, float] = (0.3, 1.0)  # adaptive base jitter
    fingerprints: list[dict[str, Any]] = field(default_factory=list)

    # --- scraping behaviour ---
    sale_states: list[str] = field(default_factory=lambda: ["ALL"])
    sale_days_ahead: int = 14
    full_history_days: int = 365
    search_filter: str = ""           # optional text filter for make/model
    max_lot_workers: int = 8
    page_size: int = 100              # Copart Solr max page size (2x fewer calls)
    yard_page_concurrency: int = 3    # concurrent pages fetched within a single yard
    skip_existing_lots: bool = True   # skip already-fetched lots during catalog crawls (enrichment unaffected)
    enrich_details: bool = True       # phase-2 lot-page enrichment
    enrich_max_lots: int = 2000       # bound per run (resumable)
    enrich_workers: int = 8           # concurrent lot-detail fetches
    image_dl: bool = False            # download images too (big)
    export_json: bool = True
    export_sqlite: bool = True
    db_path: Path = BASE_DIR / "data" / "copart.db"
    data_dir: Path = BASE_DIR / "data"
    state_dir: Path = BASE_DIR / "data" / "state"
    images_dir: Path = BASE_DIR / "data" / "images"

    # --- resilience ---
    max_retries: int = 4
    cf_block_restarts: int = 6        # browser restarts before giving up a run
    log_level: str = "INFO"

    # --- optional FlareSolverr (engine=cf_clearance) ---
    flaresolverr_url: Optional[str] = None      # http://127.0.0.1:8191

    # --- remote browser (Browserless / Chrome-over-CDP) ---
    # When set, we connect to an existing Chromium instead of launching one.
    # Example: wss://chrome.browserless.io?token=XXXX
    cdp_url: Optional[str] = None

    @classmethod
    def load(cls, path: Optional[Path] = None) -> "Settings":
        path = path or BASE_DIR / "config.json"
        s = cls()
        if path.exists():
            raw = json.loads(path.read_text())
            if isinstance(raw.get("engine"), str):
                raw["engine"] = BrowserEngine(raw["engine"].lower())
            for k, v in raw.items():
                if hasattr(s, k):
                    if k in {"db_path", "data_dir", "state_dir", "images_dir"} and isinstance(v, str):
                        v = Path(v)
                    if k == "request_delay_s" and isinstance(v, list):
                        v = tuple(v)
                    setattr(s, k, v)
        for d in (s.data_dir, s.state_dir, s.images_dir, s.db_path.parent):
            d.mkdir(parents=True, exist_ok=True)
        # Allow worker sharding to isolate SQLite files per concurrent subprocess.
        env_db = os.environ.get("COPART_DB_PATH")
        if env_db:
            s.db_path = Path(env_db.strip())
            s.db_path.parent.mkdir(parents=True, exist_ok=True)
        # A remote endpoint from the environment makes container deploys work
        # without editing config.json.
        env_cdp = os.environ.get("BROWSERLESS_URL") or os.environ.get("CDP_URL")
        if env_cdp:
            s.cdp_url = env_cdp.strip()
        return s

    def save(self, path: Optional[Path] = None) -> None:
        path = path or BASE_DIR / "config.json"
        d = {}
        for k, v in self.__dict__.items():
            if isinstance(v, Path):
                v = str(v)
            elif isinstance(v, tuple):
                v = list(v)
            elif isinstance(v, BrowserEngine):
                v = v.value
            d[k] = v
        path.write_text(json.dumps(d, indent=2))
