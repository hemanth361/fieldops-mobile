"""Seeds and inspects the backend through its test control plane. Tests set up state here, never via the UI."""

from __future__ import annotations

import itertools
import os
import uuid
from dataclasses import dataclass, field
from typing import Any

import requests

_counter = itertools.count(1)


def unique(prefix: str) -> str:
    """xdist-safe unique id: worker + counter + random suffix."""
    worker = os.environ.get("PYTEST_XDIST_WORKER", "gw0")
    return f"{prefix}-{worker}-{next(_counter)}-{uuid.uuid4().hex[:6]}"


def work_order(order_id: str | None = None, **over: Any) -> dict[str, Any]:
    o = {
        "id": order_id or unique("wo"),
        "type": "read",
        "status": "on_site",
        "priority": "normal",
        "address": "14 Lake Rd, Sector 62, Noida",
        "scheduled_for": "2026-12-29T09:00:00+05:30",
        "meter": {
            "serial": "LG-E-000123",
            "type": "electric",
            "digits": 6,
            "decimals": 1,
            "last_reading": 4520.5,
            "last_read_at": "2026-11-29T10:00:00+05:30",
            "avg_daily_use": 8.0,
        },
    }
    o.update(over)
    return o


@dataclass
class Technician:
    username: str
    password: str
    orders: list[dict[str, Any]] = field(default_factory=list)


class Backend:
    def __init__(self, base_url: str, session: requests.Session | None = None, timeout_s: float = 10.0):
        self.base = base_url.rstrip("/")
        self.http = session or requests.Session()
        self.timeout = timeout_s

    def _post(self, path: str, body: Any = None) -> Any:
        r = self.http.post(self.base + path, json=body, timeout=self.timeout)
        r.raise_for_status()
        return r.json()

    def _get(self, path: str) -> Any:
        r = self.http.get(self.base + path, timeout=self.timeout)
        r.raise_for_status()
        return r.json()

    def healthy(self) -> bool:
        try:
            return self.http.get(self.base + "/health", timeout=2).ok
        except requests.RequestException:
            return False

    def technician(self, *orders: dict[str, Any], token_ttl_s: float | None = None) -> Technician:
        tech = Technician(unique("tech"), "pw-" + uuid.uuid4().hex[:10], list(orders) or [work_order()])
        body: dict[str, Any] = {"technician": tech.username, "password": tech.password, "orders": tech.orders}
        if token_ttl_s is not None:
            body["token_ttl_s"] = token_ttl_s
        self._post("/__test__/seed", body)
        return tech

    def chaos(self, *rules: dict[str, Any]) -> None:
        self._post("/__test__/chaos", {"rules": list(rules)})

    def clear_chaos(self) -> None:
        self._post("/__test__/chaos", {"rules": []})

    def dispatcher_edit(self, order_id: str, **changes: Any) -> dict[str, Any]:
        return self._post(f"/__test__/dispatcher-edit/{order_id}", changes)

    def state(self) -> dict[str, Any]:
        return self._get("/__test__/state")

    def readings_for(self, order_id: str) -> list[dict[str, Any]]:
        return [r for r in self.state()["readings"] if r["work_order_id"] == order_id]

    def photo(self, photo_id: str) -> dict[str, Any] | None:
        return next((p for p in self.state().get("photos", []) if p["photo_id"] == photo_id), None)

    def order(self, order_id: str) -> dict[str, Any]:
        return self.state()["orders"][order_id]

    def requests_log(self) -> list[dict[str, Any]]:
        return self._get("/__test__/requests")["requests"]
