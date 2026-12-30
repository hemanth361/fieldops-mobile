from fieldops_api.store import Meter, plausibility

from .conftest import PW, TECH, order


def reading(value=4790.5, wo="wo-1", **kw):
    return {"work_order_id": wo, "value": value, "read_at": "2026-12-29T09:30:00+05:30", **kw}


# ------------------------------------------------------------------ auth
def test_login_bad_password(api):
    assert api.post("/auth/login", json={"username": TECH, "password": "nope"}).status_code == 401


def test_protected_routes_need_token(api):
    assert api.get("/work-orders").status_code == 401
    assert api.get("/work-orders", headers={"Authorization": "Bearer junk"}).status_code == 401


def test_refresh_rotates_and_is_single_use(api, auth):
    _, tokens = auth
    first = api.post("/auth/refresh", json={"refresh_token": tokens["refresh_token"]})
    assert first.status_code == 200 and first.json()["refresh_token"] != tokens["refresh_token"]
    replay = api.post("/auth/refresh", json={"refresh_token": tokens["refresh_token"]})
    assert replay.status_code == 401  # a stolen, already-used refresh token is useless


def test_expired_access_token(api):
    api.post("/__test__/seed", json={"technician": "t2", "password": PW, "orders": [], "token_ttl_s": -1})
    tok = api.post("/auth/login", json={"username": "t2", "password": PW}).json()["access_token"]
    assert api.get("/work-orders", headers={"Authorization": f"Bearer {tok}"}).status_code == 401


# ------------------------------------------------------------------ work orders
def test_lists_only_own_orders_sorted(api, auth):
    h, _ = auth
    api.post("/__test__/seed", json={"technician": "other", "password": PW, "orders": [order("wo-x")]})
    ids = [o["id"] for o in api.get("/work-orders", headers=h).json()["orders"]]
    assert ids == ["wo-1", "wo-2"]
    assert api.get("/work-orders/wo-x", headers=h).status_code == 404  # no cross-tenant reads


def test_patch_happy_path_bumps_version(api, auth):
    h, _ = auth
    r = api.patch("/work-orders/wo-1", headers=h, json={"base_version": 1, "changes": {"status": "en_route"}})
    assert r.status_code == 200 and r.json()["version"] == 2 and r.json()["status"] == "en_route"


def test_patch_conflict_returns_current(api, auth):
    h, _ = auth
    api.post("/__test__/dispatcher-edit/wo-1", json={"priority": "emergency"})
    r = api.patch("/work-orders/wo-1", headers=h, json={"base_version": 1, "changes": {"notes": "gate locked"}})
    assert (
        r.status_code == 409 and r.json()["current"]["priority"] == "emergency" and r.json()["current"]["version"] == 2
    )


def test_technician_cannot_edit_dispatcher_fields(api, auth):
    h, _ = auth
    r = api.patch("/work-orders/wo-1", headers=h, json={"base_version": 1, "changes": {"address": "elsewhere"}})
    assert r.status_code == 422


def test_illegal_status_transition(api, auth):
    h, _ = auth
    r = api.patch("/work-orders/wo-1", headers=h, json={"base_version": 1, "changes": {"status": "completed"}})
    assert r.status_code == 422 and "assigned to completed" in r.json()["detail"]


# ------------------------------------------------------------------ readings + idempotency
def test_reading_requires_idempotency_key(api, auth):
    h, _ = auth
    assert api.post("/readings", headers=h, json=reading()).status_code == 422


def test_reading_is_idempotent(api, auth):
    h, _ = auth
    hk = {**h, "Idempotency-Key": "op-0001-abcd"}
    first = api.post("/readings", headers=hk, json=reading())
    again = api.post("/readings", headers=hk, json=reading())
    assert first.status_code == 201 and again.status_code == 200 and again.json()["replayed"]
    assert len(api.get("/__test__/state").json()["readings"]) == 1


def test_key_reuse_with_different_body_rejected(api, auth):
    h, _ = auth
    hk = {**h, "Idempotency-Key": "op-0002-abcd"}
    api.post("/readings", headers=hk, json=reading())
    assert api.post("/readings", headers=hk, json=reading(4800.0)).status_code == 422


def test_reading_updates_meter_and_version(api, auth):
    h, _ = auth
    api.post("/readings", headers={**h, "Idempotency-Key": "op-0003-abcd"}, json=reading())
    wo = api.get("/work-orders/wo-1", headers=h).json()
    assert wo["meter"]["last_reading"] == 4790.5 and wo["version"] == 2


def test_lost_response_then_retry_does_not_duplicate(api, auth):
    """The case idempotency exists for: server commits, response is lost, client retries."""
    h, _ = auth
    api.post("/__test__/chaos", json={"rules": [{"path": "/readings", "fault": "drop", "times": 1}]})
    hk = {**h, "Idempotency-Key": "op-0004-abcd"}
    assert api.post("/readings", headers=hk, json=reading()).status_code == 599
    assert api.post("/readings", headers=hk, json=reading()).json()["replayed"] is True
    assert len(api.get("/__test__/state").json()["readings"]) == 1


# ------------------------------------------------------------------ plausibility (server mirror of app rules)
M = Meter(serial="s", type="electric", digits=6, decimals=1, last_reading=4520.5, last_read_at="x", avg_daily_use=8)


def test_plausibility_rules():
    assert plausibility(M, 4790.5, None) is None
    assert "decimal" in plausibility(M, 4790.55, None)
    assert "register" in plausibility(M, 1_000_000, None)
    assert "lower" in plausibility(M, 100.0, None)
    assert plausibility(M, 100.0, "meter replaced, new register") is None


def test_rollover_is_legitimate():
    near_max = M.model_copy(update={"last_reading": 999_950.0})
    assert plausibility(near_max, 30.0, None) is None  # wrapped past 999999.9: 80 units used


# ------------------------------------------------------------------ batched sync
def test_sync_batch_partial_success(api, auth):
    h, _ = auth
    api.post("/__test__/dispatcher-edit/wo-2", json={"priority": "high"})
    ops = [
        {"op_id": "op-a-000001", "kind": "reading", "payload": reading()},
        {
            "op_id": "op-b-000001",
            "kind": "order_patch",
            "payload": {"id": "wo-2", "base_version": 1, "changes": {"notes": "dog in yard"}},
        },
        {"op_id": "op-c-000001", "kind": "reading", "payload": {"work_order_id": "wo-1"}},  # malformed
    ]
    results = api.post("/sync", headers=h, json={"ops": ops}).json()["results"]
    assert [r["status"] for r in results] == [201, 409, 422]


def test_sync_batch_size_limit(api, auth):
    h, _ = auth
    ops = [{"op_id": f"op-{i:08d}", "kind": "reading", "payload": reading()} for i in range(51)]
    assert api.post("/sync", headers=h, json={"ops": ops}).status_code == 422


# ------------------------------------------------------------------ chaos control plane
def test_chaos_status_with_retry_after_then_clears(api, auth):
    h, _ = auth
    api.post(
        "/__test__/chaos",
        json={"rules": [{"path": "/work-orders", "fault": "status", "status": 429, "retry_after": 3, "times": 2}]},
    )
    r1, r2, r3 = (api.get("/work-orders", headers=h) for _ in range(3))
    assert (r1.status_code, r2.status_code, r3.status_code) == (429, 429, 200)
    assert r1.headers["Retry-After"] == "3"


def test_chaos_glob_and_method(api, auth):
    h, _ = auth
    api.post(
        "/__test__/chaos",
        json={
            "rules": [{"path": "/work-orders/*", "method": "PATCH", "fault": "status", "status": 503, "times": None}]
        },
    )
    assert api.get("/work-orders/wo-1", headers=h).status_code == 200
    for _ in range(3):
        assert api.patch("/work-orders/wo-1", headers=h, json={"base_version": 1, "changes": {}}).status_code == 503


def test_request_log_records_idempotency_keys(api, auth):
    h, _ = auth
    api.post("/readings", headers={**h, "Idempotency-Key": "op-0005-abcd"}, json=reading())
    log = api.get("/__test__/requests").json()["requests"]
    assert any(e["path"] == "/readings" and e["idempotency_key"] == "op-0005-abcd" for e in log)


def test_control_plane_is_never_faulted(api):
    api.post("/__test__/chaos", json={"rules": [{"path": "*", "fault": "status", "status": 500, "times": None}]})
    assert api.get("/__test__/state").status_code == 200
    assert api.get("/health").status_code == 500


def test_sync_failed_op_blocks_later_ops_for_same_order(api, auth):
    h, _ = auth
    ops = [
        {"op_id": "op-d-000001", "kind": "reading", "payload": reading(100.0)},  # rejected: lower than previous
        {"op_id": "op-d-000002", "kind": "reading", "payload": reading(4790.5)},  # same order: must not apply
        {"op_id": "op-d-000003", "kind": "reading", "payload": reading(4790.5, wo="wo-2")},  # other order: applies
    ]
    results = api.post("/sync", headers=h, json={"ops": ops}).json()["results"]
    assert [r["status"] for r in results] == [422, 424, 201]
    assert len(api.get("/__test__/state").json()["readings"]) == 1


def test_dispatcher_meter_edit_is_validated_and_used(api, auth):
    h, _ = auth
    meter = {**order()["meter"], "last_reading": 9000.0}
    api.post("/__test__/dispatcher-edit/wo-1", json={"meter": meter})
    r = api.post("/readings", headers={**h, "Idempotency-Key": "op-0006-abcd"}, json=reading(4790.5))
    assert r.status_code == 422 and "lower" in r.json()["detail"]
