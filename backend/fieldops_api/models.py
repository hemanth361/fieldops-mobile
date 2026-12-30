from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

MeterType = Literal["electric", "gas", "water"]
OrderType = Literal["read", "install", "replace", "inspect"]
Status = Literal["assigned", "en_route", "on_site", "completed", "unable_to_complete"]


class Meter(BaseModel):
    serial: str
    type: MeterType
    digits: int = Field(ge=4, le=9)  # register dial count, e.g. 6 -> rolls over at 999999
    decimals: int = Field(ge=0, le=3)
    last_reading: float = Field(ge=0)
    last_read_at: str
    avg_daily_use: float = Field(ge=0)


class WorkOrder(BaseModel):
    id: str
    version: int = 1
    technician: str
    type: OrderType
    status: Status = "assigned"
    priority: Literal["low", "normal", "high", "emergency"] = "normal"
    address: str
    scheduled_for: str
    meter: Meter
    notes: str = ""
    updated_at: str = ""


class LoginIn(BaseModel):
    username: str
    password: str


class RefreshIn(BaseModel):
    refresh_token: str


class OrderPatch(BaseModel):
    base_version: int
    changes: dict


class ReadingIn(BaseModel):
    work_order_id: str
    value: float = Field(ge=0)
    read_at: str
    photo_id: str | None = None
    override_reason: str | None = None  # technician confirmed an out-of-range reading


class SyncOp(BaseModel):
    op_id: str = Field(min_length=8)  # idempotency key, generated on device
    kind: Literal["reading", "order_patch"]
    payload: dict


class SyncBatch(BaseModel):
    ops: list[SyncOp] = Field(max_length=50)


class ChaosRule(BaseModel):
    path: str = "*"  # glob on URL path
    method: str = "*"
    fault: Literal["status", "latency", "drop"]
    status: int = 503
    ms: int = 0
    retry_after: int | None = None
    times: int | None = 1  # None = until cleared


class ChaosIn(BaseModel):
    rules: list[ChaosRule]
