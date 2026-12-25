"""SQLite storage with upsert semantics and incremental queries."""

from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path
from typing import Iterable, Optional

from .models import Bid, Lot, Sale

SCHEMA = """
CREATE TABLE IF NOT EXISTS sales (
  sale_id TEXT PRIMARY KEY,
  sale_date TEXT,
  yard_number TEXT,
  yard_name TEXT,
  state TEXT,
  sale_status TEXT,
  inventory_count INTEGER,
  scraped_at TEXT
);
CREATE TABLE IF NOT EXISTS lots (
  lot_number TEXT PRIMARY KEY,
  sale_id TEXT,
  auction_date TEXT,
  yard TEXT,
  yard_name TEXT,
  yard_state TEXT,
  title_type TEXT,
  damage TEXT,
  odometer TEXT,
  year TEXT,
  make TEXT,
  model TEXT,
  trim TEXT,
  body_style TEXT,
  engine TEXT,
  drive TEXT,
  transmission TEXT,
  fuel TEXT,
  color TEXT,
  keys_present TEXT,
  current_bid REAL,
  buy_now REAL,
  retail_value REAL,
  min_bid REAL,
  special_bid REAL,
  bid_status TEXT,
  sale_status TEXT,
  image_count INTEGER,
  images TEXT,
  vin TEXT,
  lot_url TEXT,
  condition TEXT,
  secondary_damage TEXT,
  title_state TEXT,
  vehicle_type TEXT,
  slug TEXT,
  seller TEXT,
  cylinders TEXT,
  lot_description TEXT,
  exterior_color TEXT,
  interior_color TEXT,
  detail_enriched INTEGER DEFAULT 0,
  extra TEXT,
  scraped_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_lots_sale  ON lots(sale_id);
CREATE INDEX IF NOT EXISTS idx_lots_make  ON lots(make);
CREATE INDEX IF NOT EXISTS idx_lots_date  ON lots(auction_date);
CREATE INDEX IF NOT EXISTS idx_lots_state ON lots(yard_state);
CREATE TABLE IF NOT EXISTS bids (
  lot_number TEXT,
  ts TEXT,
  amount REAL,
  bidder_type TEXT,
  raw TEXT,
  PRIMARY KEY (lot_number, ts, amount)
);
CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT
);
"""


class Store:
    """Thread-safe thin wrapper over sqlite3."""

    def __init__(self, db_path: Path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA synchronous=NORMAL")
        with self._lock:
            self._conn.executescript(SCHEMA)
            self._migrate()
            self._conn.commit()
            try:
                self._conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            except sqlite3.OperationalError:
                pass

    # Columns added after the first schema; ALTERed in for existing DBs.
    MIGRATIONS = (
        ("yard_name", "TEXT"),
        ("condition", "TEXT"),
        ("secondary_damage", "TEXT"),
        ("title_state", "TEXT"),
        ("vehicle_type", "TEXT"),
        ("slug", "TEXT"),
        ("seller", "TEXT"),
        ("cylinders", "TEXT"),
        ("lot_description", "TEXT"),
        ("exterior_color", "TEXT"),
        ("interior_color", "TEXT"),
        ("detail_enriched", "INTEGER DEFAULT 0"),
    )

    def _migrate(self) -> None:
        cur = self._conn.execute("PRAGMA table_info(lots)")
        have = {r[1] for r in cur.fetchall()}
        for col, typ in self.MIGRATIONS:
            if col not in have:
                try:
                    self._conn.execute(f"ALTER TABLE lots ADD COLUMN {col} {typ}")
                except sqlite3.OperationalError:
                    pass
        try:
            self._conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_lots_enr ON lots(detail_enriched)")
        except sqlite3.OperationalError:
            pass

    _UPSERT_SALE_SQL = """INSERT INTO sales(sale_id,sale_date,yard_number,yard_name,state,sale_status,inventory_count,scraped_at)
                   VALUES(?,?,?,?,?,?,?,?)
                   ON CONFLICT(sale_id) DO UPDATE SET
                     sale_date=excluded.sale_date, yard_name=excluded.yard_name,
                     state=excluded.state, sale_status=excluded.sale_status,
                     inventory_count=excluded.inventory_count, scraped_at=excluded.scraped_at"""

    _UPSERT_LOT_SQL = """INSERT INTO lots(lot_number,sale_id,auction_date,yard,yard_name,yard_state,title_type,damage,odometer,
                       year,make,model,trim,body_style,engine,drive,transmission,fuel,color,keys_present,
                       current_bid,buy_now,retail_value,min_bid,special_bid,bid_status,sale_status,
                       image_count,images,vin,lot_url,condition,secondary_damage,title_state,vehicle_type,
                       slug,seller,cylinders,lot_description,exterior_color,interior_color,detail_enriched,
                       extra,scraped_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                   ON CONFLICT(lot_number) DO UPDATE SET
                     sale_id=excluded.sale_id, auction_date=excluded.auction_date,
                     yard=excluded.yard,
                     yard_name=COALESCE(NULLIF(excluded.yard_name,''), lots.yard_name),
                     yard_state=excluded.yard_state,
                     title_type=excluded.title_type, damage=excluded.damage,
                     odometer=excluded.odometer, year=excluded.year, make=excluded.make,
                     model=excluded.model, trim=excluded.trim, body_style=excluded.body_style,
                     engine=excluded.engine, drive=excluded.drive, transmission=excluded.transmission,
                     fuel=excluded.fuel, color=excluded.color, keys_present=excluded.keys_present,
                     current_bid=excluded.current_bid, buy_now=excluded.buy_now,
                     retail_value=excluded.retail_value, min_bid=excluded.min_bid,
                     special_bid=excluded.special_bid, bid_status=excluded.bid_status,
                     sale_status=excluded.sale_status, image_count=excluded.image_count,
                     images=excluded.images, vin=excluded.vin, lot_url=excluded.lot_url,
                     condition=COALESCE(NULLIF(excluded.condition,''), lots.condition),
                     secondary_damage=COALESCE(NULLIF(excluded.secondary_damage,''), lots.secondary_damage),
                     title_state=COALESCE(NULLIF(excluded.title_state,''), lots.title_state),
                     vehicle_type=COALESCE(NULLIF(excluded.vehicle_type,''), lots.vehicle_type),
                     slug=COALESCE(NULLIF(excluded.slug,''), lots.slug),
                     seller=COALESCE(NULLIF(excluded.seller,''), lots.seller),
                     cylinders=COALESCE(NULLIF(excluded.cylinders,''), lots.cylinders),
                     lot_description=COALESCE(NULLIF(excluded.lot_description,''), lots.lot_description),
                     exterior_color=COALESCE(NULLIF(excluded.exterior_color,''), lots.exterior_color),
                     interior_color=COALESCE(NULLIF(excluded.interior_color,''), lots.interior_color),
                     detail_enriched=MAX(lots.detail_enriched, excluded.detail_enriched),
                     extra=excluded.extra, scraped_at=excluded.scraped_at"""

    @staticmethod
    def _sale_params(s: Sale) -> tuple:
        return (
            s.sale_id, s.sale_date, s.yard_number, s.yard_name, s.state,
            s.sale_status, s.inventory_count, s.scraped_at,
        )

    @staticmethod
    def _lot_params(l: Lot) -> tuple:
        return (
            l.lot_number, l.sale_id, l.auction_date, l.yard, l.yard_name,
            l.yard_state,
            l.title_type, l.damage, l.odometer, l.year, l.make, l.model,
            l.trim, l.body_style, l.engine, l.drive, l.transmission,
            l.fuel, l.color, l.keys_present, l.current_bid, l.buy_now,
            l.retail_value, l.min_bid, l.special_bid, l.bid_status,
            l.sale_status, l.image_count, json.dumps(l.images), l.vin,
            l.lot_url, l.condition, l.secondary_damage, l.title_state,
            l.vehicle_type, l.slug, l.seller, l.cylinders,
            l.lot_description, l.exterior_color, l.interior_color,
            1 if (l.detail_enriched or l.extra.get("detail_enriched")) else 0,
            json.dumps(l.extra), l.scraped_at,
        )

    # ------------------------------------------------------------------
    def upsert_sale(self, s: Sale) -> None:
        with self._lock:
            self._conn.execute(self._UPSERT_SALE_SQL, self._sale_params(s))
            self._conn.commit()

    def upsert_sales_batch(self, sales: Iterable[Sale]) -> int:
        rows = [self._sale_params(s) for s in sales]
        if not rows:
            return 0
        with self._lock:
            self._conn.executemany(self._UPSERT_SALE_SQL, rows)
            self._conn.commit()
        return len(rows)

    def upsert_lot(self, l: Lot) -> None:
        with self._lock:
            self._conn.execute(self._UPSERT_LOT_SQL, self._lot_params(l))
            self._conn.commit()

    def upsert_lots_batch(self, lots: Iterable[Lot]) -> int:
        rows = [self._lot_params(l) for l in lots]
        if not rows:
            return 0
        with self._lock:
            self._conn.executemany(self._UPSERT_LOT_SQL, rows)
            self._conn.commit()
        return len(rows)

    def apply_bid_updates_batch(self, bids: Iterable[Bid], lots: Iterable[Lot]) -> int:
        bid_rows = [(b.lot_number, b.ts, b.amount, b.bidder_type, json.dumps(b.raw)) for b in bids]
        lot_rows = [
            (l.current_bid, l.buy_now, l.bid_status, l.sale_status, l.scraped_at, l.lot_number)
            for l in lots
        ]
        if not bid_rows and not lot_rows:
            return 0
        with self._lock:
            if bid_rows:
                self._conn.executemany(
                    "INSERT OR IGNORE INTO bids(lot_number,ts,amount,bidder_type,raw) VALUES(?,?,?,?,?)",
                    bid_rows,
                )
            if lot_rows:
                self._conn.executemany(
                    """UPDATE lots SET current_bid=?, buy_now=?, bid_status=?,
                           sale_status=?, scraped_at=?
                       WHERE lot_number=?""",
                    lot_rows,
                )
            self._conn.commit()
        return len(lot_rows)

    def add_bid(self, b: Bid) -> None:
        with self._lock:
            self._conn.execute(
                """INSERT OR IGNORE INTO bids(lot_number,ts,amount,bidder_type,raw)
                   VALUES(?,?,?,?,?)""",
                (b.lot_number, b.ts, b.amount, b.bidder_type, json.dumps(b.raw)),
            )
            self._conn.commit()

    # ------------------------------------------------------------------
    def known_lot_numbers(self) -> set[str]:
        with self._lock:
            return {r[0] for r in self._conn.execute("SELECT lot_number FROM lots")}

    def known_sales(self) -> set[str]:
        with self._lock:
            return {r[0] for r in self._conn.execute("SELECT sale_id FROM sales")}

    def lot_count(self) -> int:
        with self._lock:
            return self._conn.execute("SELECT COUNT(*) FROM lots").fetchone()[0]

    def current_bid(self, lot_number: str) -> float:
        with self._lock:
            r = self._conn.execute(
                "SELECT current_bid FROM lots WHERE lot_number=?",
                (lot_number,)).fetchone()
            return float(r[0] or 0) if r else 0.0

    def update_bid(self, lot: Lot) -> None:
        """Touch bid fields only — never clobbers enriched detail columns."""
        with self._lock:
            self._conn.execute(
                """UPDATE lots SET current_bid=?, buy_now=?, bid_status=?,
                       sale_status=?, scraped_at=?
                   WHERE lot_number=?""",
                (lot.current_bid, lot.buy_now, lot.bid_status, lot.sale_status,
                 lot.scraped_at, lot.lot_number))
            self._conn.commit()

    def export_json(self, path: Path, query: str = "SELECT * FROM lots") -> None:
        rows, cols = self._query(query)
        out = [dict(zip(cols, r)) for r in rows]
        path.write_text(json.dumps(out, indent=1, default=str))
        print(f"exported {len(out)} rows -> {path}")

    def export_csv(self, path: Path, query: str = "SELECT * FROM lots") -> None:
        import csv

        rows, cols = self._query(query)
        with open(path, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(cols)
            w.writerows(rows)
        print(f"exported {len(rows)} rows -> {path}")

    def _query(self, q: str, params: tuple = ()):
        with self._lock:
            cur = self._conn.execute(q, params)
            cols = [d[0] for d in cur.description]
            return cur.fetchall(), cols

    def get_meta(self, k: str) -> Optional[str]:
        with self._lock:
            r = self._conn.execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
            return r[0] if r else None

    def set_meta(self, k: str, v: str) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, v)
            )
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()
