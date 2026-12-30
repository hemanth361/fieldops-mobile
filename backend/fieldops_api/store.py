"""In-memory store. Thread-safe enough for a test backend (one uvicorn worker)."""

from __future__ import annotations

import copy
import hashlib
import json
import secrets
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone

from .models import Meter, WorkOrder

DISPATCHER_FIELDS = {"address", "scheduled_for", "priority"}
TECHNICIAN_FIELDS = {"status", "notes"}
ALLOWED_TRANSITIONS = {
    "assigned": {"en_route", "on_site", "unable_to_complete"},
    "en_route": {"on_site", "unable_to_complete"},
    "on_site": {"completed", "unable_to_complete"},
    "completed": set(),
    "unable_to_complete": {"assigned"},
}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def fingerprint(payload: dict) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


@dataclass
class Session:
    username: str
    expires_at: float


@dataclass
class Store:
    users: dict[str, str] = field(default_factory=dict)
    orders: dict[str, WorkOrder] = field(default_factory=dict)
    readings: list[dict] = field(default_factory=list)
    idempotency: dict[str, tuple[str, dict]] = field(default_factory=dict)  # key -> (fingerprint, result)
    access: dict[str, Session] = field(default_factory=dict)
    refresh: dict[str, str] = field(default_factory=dict)
    photos: dict[str, dict] = field(default_factory=dict)  # photo_id -> metadata (bytes are not kept)
    token_ttl_s: float = 900.0
    lock: threading.RLock = field(default_factory=threading.RLock)

    # ------------------------------------------------------------ auth
    def login(self, username: str, password: str) -> dict | None:
        with self.lock:
            if self.users.get(username) != password:
                return None
            return self._issue(username)

    def _issue(self, username: str) -> dict:
        access, refresh = secrets.token_urlsafe(24), secrets.token_urlsafe(32)
        self.access[access] = Session(username, time.monotonic() + self.token_ttl_s)
        self.refresh[refresh] = username
        return {
            "access_token": access,
            "refresh_token": refresh,
            "expires_in": self.token_ttl_s,
            "technician": username,
        }

    def rotate(self, refresh_token: str) -> dict | None:
        with self.lock:
            user = self.refresh.pop(refresh_token, None)  # refresh tokens are single use
            return self._issue(user) if user else None

    def who(self, access_token: str) -> str | None:
        s = self.access.get(access_token)
        if not s or s.expires_at < time.monotonic():
            return None
        return s.username

    # ------------------------------------------------------------ orders
    def orders_for(self, user: str) -> list[WorkOrder]:
        return sorted((o for o in self.orders.values() if o.technician == user), key=lambda o: o.scheduled_for)

    def patch_order(self, user: str, order_id: str, base_version: int, changes: dict) -> tuple[int, dict]:
        with self.lock:
            order = self.orders.get(order_id)
            if not order or order.technician != user:
                return 404, {"detail": "work order not found"}
            bad = set(changes) - TECHNICIAN_FIELDS
            if bad:
                return 422, {"detail": f"technicians cannot change {sorted(bad)}"}
            if base_version != order.version:
                return 409, {"detail": "version conflict", "current": order.model_dump()}
            new_status = changes.get("status", order.status)
            if new_status != order.status and new_status not in ALLOWED_TRANSITIONS[order.status]:
                return 422, {"detail": f"cannot go from {order.status} to {changes['status']}"}
            updated = order.model_copy(update={**changes, "version": order.version + 1, "updated_at": now_iso()})
            self.orders[order_id] = updated
            return 200, updated.model_dump()

    def dispatcher_edit(self, order_id: str, changes: dict) -> WorkOrder:
        with self.lock:
            order = self.orders[order_id]
            # re-validate: model_copy(update=...) would store raw dicts (e.g. a meter) unvalidated
            updated = WorkOrder(
                **{**order.model_dump(), **changes, "version": order.version + 1, "updated_at": now_iso()}
            )
            self.orders[order_id] = updated
            return updated

    # ------------------------------------------------------------ readings
    def add_reading(self, user: str, key: str, payload: dict) -> tuple[int, dict]:
        """Idempotent by key: same key + same body -> original result; same key + different body -> 422."""
        with self.lock:
            fp = fingerprint(payload)
            if key in self.idempotency:
                seen_fp, result = self.idempotency[key]
                if seen_fp != fp:
                    return 422, {"detail": "idempotency key reused with a different body"}
                return 200, {**result, "replayed": True}
            order = self.orders.get(payload["work_order_id"])
            if not order or order.technician != user:
                return 404, {"detail": "work order not found"}
            photo_id = payload.get("photo_id")
            if photo_id is not None and self.photos.get(photo_id, {}).get("owner") != user:
                # a device path ("file:///...") or someone else's photo is never a valid reference
                return 422, {"detail": f"unknown photo_id {photo_id!r}: upload the photo first"}
            problem = plausibility(order.meter, payload["value"], payload.get("override_reason"))
            if problem:
                return 422, {"detail": problem}
            reading = {"id": f"r{len(self.readings) + 1}", **payload, "technician": user, "received_at": now_iso()}
            self.readings.append(reading)
            meter = order.meter.model_copy(
                update={"last_reading": payload["value"], "last_read_at": payload["read_at"]}
            )
            self.orders[order.id] = order.model_copy(
                update={"meter": meter, "version": order.version + 1, "updated_at": now_iso()}
            )
            self.idempotency[key] = (fp, reading)
            return 201, reading

    # ------------------------------------------------------------ photos
    def add_photo(self, user: str, key: str, data: bytes, content_type: str) -> tuple[int, dict]:
        """Content-addressed per user, so a retried upload (lost response) maps to the same photo_id."""
        with self.lock:
            problem = check_photo(data, content_type)
            if problem:
                return problem
            digest = hashlib.sha256(data).hexdigest()
            if key in self.idempotency:
                seen_fp, result = self.idempotency[key]
                if seen_fp != digest:
                    return 422, {"detail": "idempotency key reused with a different photo"}
                return 200, {**result, "replayed": True}
            photo_id = "ph_" + hashlib.sha256(f"{user}:{digest}".encode()).hexdigest()[:24]
            meta = {
                "photo_id": photo_id,
                "sha256": digest,
                "bytes": len(data),
                "content_type": content_type,
                "owner": user,
            }
            status = 200 if photo_id in self.photos else 201
            self.photos[photo_id] = meta
            result = {k: v for k, v in meta.items() if k != "owner"}
            self.idempotency[key] = (digest, result)
            return status, result

    # ------------------------------------------------------------ test support
    def seed(self, technician: str, password: str, orders: list[dict]) -> list[WorkOrder]:
        with self.lock:
            self.users[technician] = password
            made = []
            for o in orders:
                wo = WorkOrder(**{"technician": technician, "updated_at": now_iso(), **o})
                self.orders[wo.id] = wo
                made.append(wo)
            return made

    def snapshot(self) -> dict:
        with self.lock:
            return copy.deepcopy(
                {
                    "orders": {k: v.model_dump() for k, v in self.orders.items()},
                    "readings": self.readings,
                    "photos": list(self.photos.values()),
                }
            )


MAX_PHOTO_BYTES = 5 * 1024 * 1024
MAGIC = {"image/jpeg": (b"\xff\xd8\xff",), "image/png": (b"\x89PNG\r\n\x1a\n",)}


def check_photo(data: bytes, content_type: str) -> tuple[int, dict] | None:
    ctype = content_type.split(";")[0].strip().lower()
    if ctype not in MAGIC:
        return 415, {"detail": f"unsupported photo type {ctype or 'none'}; send image/jpeg or image/png"}
    if not data:
        return 400, {"detail": "empty photo"}
    if len(data) > MAX_PHOTO_BYTES:
        return 413, {"detail": f"photo is {len(data)} bytes; limit is {MAX_PHOTO_BYTES}"}
    if not data.startswith(MAGIC[ctype]):
        # e.g. an iPhone HEIC renamed .jpg, or a truncated file: the declared type must match the bytes
        return 415, {"detail": f"photo bytes do not match {ctype}"}
    return None


def plausibility(meter: Meter, value: float, override_reason: str | None) -> str | None:
    """Server-side mirror of the app's hard rules. Soft rules (spikes) can be overridden with a reason."""
    if round(value, meter.decimals) != value:
        return f"reading has more than {meter.decimals} decimal places"
    limit = 10**meter.digits
    if value >= limit:
        return f"reading exceeds the {meter.digits}-digit register"
    if value < meter.last_reading:
        # a rollover is legitimate only if the register wrapped past its maximum
        consumed = value + limit - meter.last_reading
        if consumed > limit * 0.5 and not override_reason:
            return "reading is lower than the previous reading"
    return None


STORE = Store()
