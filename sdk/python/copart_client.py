"""Zero-dependency Python client for the Copart REST API (/api/v1).

Usage:
    client = CopartApiClient("https://copart-api-fpr3.onrender.com", api_key="cpk_live_...")
    lots = client.search_lots(make="TOYOTA", perPage=25)
    est = client.estimate_lot("77057916", shipping=650)
"""

from __future__ import annotations

import json
from typing import Any
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen


class CopartApiError(RuntimeError):
    def __init__(self, status: int, code: str, message: str, request_id: str | None = None):
        super().__init__(f"[{status} {code}] {message}")
        self.status = status
        self.code = code
        self.request_id = request_id


class CopartApiClient:
    def __init__(self, base_url: str, api_key: str, timeout: float = 15.0):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        body: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        url = f"{self.base_url}{path}"
        if params:
            clean = {k: v for k, v in params.items() if v is not None and v != ""}
            if clean:
                url = f"{url}?{urlencode(clean, doseq=True)}"

        headers = {"Authorization": f"Bearer {self.api_key}", "Accept": "application/json"}
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode("utf-8")

        req = Request(url, data=data, headers=headers, method=method)
        try:
            with urlopen(req, timeout=self.timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except HTTPError as err:
            raw = err.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(raw)
                e = parsed.get("error") or {}
                raise CopartApiError(
                    err.code,
                    str(e.get("code") or "HTTP_ERROR"),
                    str(e.get("message") or raw),
                    parsed.get("requestId"),
                ) from err
            except json.JSONDecodeError:
                raise CopartApiError(err.code, "HTTP_ERROR", raw) from err

    def health(self) -> dict[str, Any]:
        return self._request("GET", "/api/v1/health")

    def search_lots(self, **filters: Any) -> dict[str, Any]:
        return self._request("GET", "/api/v1/lots", params=filters)

    def batch_lots(self, lot_numbers: list[str], fields: str = "summary") -> dict[str, Any]:
        return self._request("POST", "/api/v1/lots/batch", body={"lotNumbers": lot_numbers, "fields": fields})

    def get_lot(self, lot_number: str) -> dict[str, Any]:
        return self._request("GET", f"/api/v1/lots/{quote(str(lot_number))}")

    def estimate_lot(self, lot_number: str, **params: Any) -> dict[str, Any]:
        return self._request("GET", f"/api/v1/lots/{quote(str(lot_number))}/estimate", params=params)

    def refresh_lot(self, lot_number: str) -> dict[str, Any]:
        return self._request("POST", f"/api/v1/lots/{quote(str(lot_number))}/refresh")

    def lookup_vin(self, vin: str, fields: str = "summary") -> dict[str, Any]:
        return self._request("GET", f"/api/v1/vin/{quote(vin)}", params={"fields": fields})

    def decode_vin(self, vin: str, refresh: bool = False) -> dict[str, Any]:
        return self._request("GET", f"/api/v1/vin/{quote(vin)}/decode", params={"refresh": "1" if refresh else None})

    def find_deals(self, **params: Any) -> dict[str, Any]:
        return self._request("GET", "/api/v1/deals", params=params)

    def market_comps(self, make: str, model: str, **params: Any) -> dict[str, Any]:
        return self._request("GET", "/api/v1/market/comps", params={"make": make, "model": model, **params})

    def list_sales(self, **params: Any) -> dict[str, Any]:
        return self._request("GET", "/api/v1/sales", params=params)

    def list_yards(self, **params: Any) -> dict[str, Any]:
        return self._request("GET", "/api/v1/yards", params=params)

    def trigger_job(self, job: str, **cfg: Any) -> dict[str, Any]:
        return self._request("POST", "/api/v1/jobs", body={"job": job, **cfg})

    def get_job(self, run_id: str) -> dict[str, Any]:
        return self._request("GET", f"/api/v1/jobs/{quote(run_id)}")

    def graphql(self, query: str, variables: dict[str, Any] | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {"query": query}
        if variables is not None:
            payload["variables"] = variables
        return self._request("POST", "/api/graphql", body=payload)
