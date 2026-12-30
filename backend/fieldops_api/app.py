from __future__ import annotations

import asyncio
import os
import time

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse

from .chaos import CHAOS, ChaosMiddleware
from .models import ChaosIn, LoginIn, OrderPatch, ReadingIn, RefreshIn, SyncBatch
from .store import STORE, Store, now_iso

app = FastAPI(title="FieldOps API", version="0.1.0")
TEST_MODE = os.environ.get("FIELDOPS_TEST_MODE", "1") == "1"
if TEST_MODE:
    app.add_middleware(ChaosMiddleware)


def store() -> Store:
    return STORE


def current_user(authorization: str = Header(default=""), s: Store = Depends(store)) -> str:
    token = authorization.removeprefix("Bearer ").strip()
    user = s.who(token) if token else None
    if not user:
        raise HTTPException(401, "token missing or expired", headers={"WWW-Authenticate": "Bearer"})
    return user


@app.get("/health")
def health() -> dict:
    return {"ok": True}


# ------------------------------------------------------------------ auth
@app.post("/auth/login")
def login(body: LoginIn, s: Store = Depends(store)) -> dict:
    tokens = s.login(body.username, body.password)
    if not tokens:
        raise HTTPException(401, "invalid username or password")
    return tokens


@app.post("/auth/refresh")
def refresh(body: RefreshIn, s: Store = Depends(store)) -> dict:
    tokens = s.rotate(body.refresh_token)
    if not tokens:
        raise HTTPException(401, "refresh token invalid or already used")
    return tokens


# ------------------------------------------------------------------ work orders
@app.get("/work-orders")
def list_orders(response: Response, since_version: int = 0, user: str = Depends(current_user)) -> dict:
    orders = [o.model_dump() for o in STORE.orders_for(user)]
    response.headers["Cache-Control"] = "no-store"
    return {"orders": orders, "server_time": now_iso()}


@app.get("/work-orders/{order_id}")
def get_order(order_id: str, user: str = Depends(current_user)) -> dict:
    order = STORE.orders.get(order_id)
    if not order or order.technician != user:
        raise HTTPException(404, "work order not found")
    return order.model_dump()


@app.patch("/work-orders/{order_id}")
def patch_order(order_id: str, body: OrderPatch, user: str = Depends(current_user)):
    status, payload = STORE.patch_order(user, order_id, body.base_version, body.changes)
    return JSONResponse(payload, status_code=status)


@app.post("/readings")
def post_reading(body: ReadingIn, idempotency_key: str = Header(min_length=8), user: str = Depends(current_user)):
    status, payload = STORE.add_reading(user, idempotency_key, body.model_dump())
    return JSONResponse(payload, status_code=status)


@app.post("/photos")
async def post_photo(
    request: Request,
    idempotency_key: str = Header(min_length=8),
    content_type: str = Header(default=""),
    content_length: int | None = Header(default=None),
    user: str = Depends(current_user),
):
    """Raw image body (not multipart): resumable-friendly and trivial to hash. Upload before the reading that
    references it; the reading carries the returned photo_id."""
    from .store import MAX_PHOTO_BYTES

    if content_length is not None and content_length > MAX_PHOTO_BYTES:
        # refuse before reading the body: a 40 MB RAW photo over 2G must not tie up the worker
        return JSONResponse({"detail": f"photo is {content_length} bytes; limit is {MAX_PHOTO_BYTES}"}, status_code=413)
    data = await request.body()
    status, payload = STORE.add_photo(user, idempotency_key, data, content_type)
    return JSONResponse(payload, status_code=status)


# ------------------------------------------------------------------ batched sync
@app.post("/sync")
def sync(batch: SyncBatch, user: str = Depends(current_user)) -> dict:
    """Apply an outbox batch in order. Each op reports its own outcome so one conflict
    does not block the rest; the client retries only ops with retryable outcomes."""
    results = []
    failed_orders: set[str] = set()
    for op in batch.ops:
        order_id = op.payload.get("work_order_id") or op.payload.get("id") or ""
        if order_id in failed_orders:
            # keep per-order ordering: never apply a later edit after an earlier one for the same order failed
            results.append(
                {"op_id": op.op_id, "status": 424, "body": {"detail": "an earlier op for this order failed"}}
            )
            continue
        if op.kind == "reading":
            try:
                body = ReadingIn(**op.payload).model_dump()
            except Exception as e:  # noqa: BLE001 - report validation errors per op
                results.append({"op_id": op.op_id, "status": 422, "body": {"detail": str(e)}})
                continue
            status, payload = STORE.add_reading(user, op.op_id, body)
        else:
            p = op.payload
            status, payload = STORE.patch_order(
                user, p.get("id", ""), int(p.get("base_version", -1)), p.get("changes", {})
            )
        if status >= 300:
            failed_orders.add(order_id)
        results.append({"op_id": op.op_id, "status": status, "body": payload})
    return {"results": results}


# ------------------------------------------------------------------ test control plane
if TEST_MODE:

    @app.post("/__test__/reset")
    def reset() -> dict:
        fresh = Store()
        STORE.__dict__.update(fresh.__dict__)
        CHAOS.clear()
        return {"ok": True}

    @app.post("/__test__/seed")
    def seed(body: dict) -> dict:
        made = STORE.seed(body["technician"], body["password"], body.get("orders", []))
        if "token_ttl_s" in body:
            STORE.token_ttl_s = float(body["token_ttl_s"])
        return {"orders": [o.id for o in made]}

    @app.post("/__test__/dispatcher-edit/{order_id}")
    def dispatcher_edit(order_id: str, changes: dict) -> dict:
        return STORE.dispatcher_edit(order_id, changes).model_dump()

    @app.post("/__test__/chaos")
    def set_chaos(body: ChaosIn) -> dict:
        CHAOS.set(body.rules)
        return {"rules": len(body.rules)}

    @app.get("/__test__/requests")
    def requests_log() -> dict:
        return {"requests": list(CHAOS.log)}

    @app.get("/__test__/readings/{order_id}")
    async def wait_for_reading(order_id: str, wait_s: float = 0) -> dict:
        """Long poll: Maestro's JS sandbox has HTTP but no sleep, so the wait lives here."""
        deadline = time.monotonic() + min(wait_s, 5)
        while True:
            found = [r for r in STORE.snapshot()["readings"] if r["work_order_id"] == order_id]
            if found or time.monotonic() >= deadline:
                return {"readings": found}
            await asyncio.sleep(0.1)

    @app.get("/__test__/state")
    def state() -> dict:
        return STORE.snapshot()
