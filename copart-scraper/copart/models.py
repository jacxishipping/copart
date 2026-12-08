"""Typed data models for Copart entities."""

from __future__ import annotations

from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone
from typing import Any, Optional


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: Optional[datetime] = None) -> Optional[str]:
    dt = dt or utcnow()
    return dt.isoformat()


@dataclass
class Sale:
    sale_id: str                     # e.g. "20261206-22147"
    sale_date: str                   # ISO date of auction
    yard_number: str
    yard_name: str
    state: str
    sale_status: str = ""            # Future / Live Now / Completed
    inventory_count: int = 0
    scraped_at: str = field(default_factory=lambda: iso())

    def key(self) -> tuple:
        return (self.sale_id,)


@dataclass
class Lot:
    lot_number: str                  # Copart lot id, e.g. "67812345"
    sale_id: str = ""
    auction_date: str = ""
    yard: str = ""
    yard_name: str = ""
    yard_state: str = ""
    title_type: str = ""
    damage: str = ""
    odometer: str = ""
    year: str = ""
    make: str = ""
    model: str = ""
    trim: str = ""
    body_style: str = ""
    engine: str = ""
    drive: str = ""
    transmission: str = ""
    fuel: str = ""
    color: str = ""
    keys_present: str = ""
    current_bid: float = 0.0
    buy_now: float = 0.0
    retail_value: float = 0.0
    min_bid: float = 0.0
    special_bid: float = 0.0
    bid_status: str = ""
    sale_status: str = ""            # "On Minimum Bid" / "Approved for sale" ...
    image_count: int = 0
    images: list[str] = field(default_factory=list)
    vin: str = ""
    lot_url: str = ""
    # detail-enrichment fields (phase 2)
    condition: str = ""               # "RUNS AND DRIVES" / "ENHANCED VEHICLES"
    secondary_damage: str = ""
    title_state: str = ""
    vehicle_type: str = ""
    slug: str = ""                    # human-readable lot URL slug
    seller: str = ""
    cylinders: str = ""
    lot_description: str = ""
    exterior_color: str = ""
    interior_color: str = ""
    detail_enriched: bool = False
    extra: dict[str, Any] = field(default_factory=dict)
    scraped_at: str = field(default_factory=lambda: iso())

    def key(self) -> tuple:
        return (self.lot_number,)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class Bid:
    lot_number: str
    ts: str
    amount: float
    bidder_type: str = ""            # "public" / "live" / unknown
    raw: dict[str, Any] = field(default_factory=dict)
