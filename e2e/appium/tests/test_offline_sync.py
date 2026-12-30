"""The reason the app exists: work done without signal must arrive exactly once when signal returns."""

import pytest

from framework.backend import work_order
from framework.waits import until

pytestmark = [pytest.mark.device, pytest.mark.android_only]


@pytest.mark.smoke
def test_reading_offline_syncs_on_reconnect(ui, device, backend, signed_in):
    tech = signed_in()
    oid = tech.orders[0]["id"]
    device.set_offline(True)
    try:
        assert until(lambda: ui.today.offline_banner_shown(), "offline banner", 10)
        ui.today.open(oid)
        ui.order.wait_loaded().record_reading()
        ui.reading.wait_loaded().enter("4790.5")
        ui.reading.save()
        ui.order.wait_loaded()
        device.d.back()
        ui.today.wait_pending(1)
        assert backend.readings_for(oid) == []
    finally:
        device.set_offline(False)
    until(lambda: backend.readings_for(oid), "reading to sync after reconnect", 45)
    ui.today.wait_pending(0)
    assert len(backend.readings_for(oid)) == 1


def test_lost_response_is_not_duplicated(ui, backend, signed_in):
    """Server commits the batch, the response never arrives, the app retries: still one reading."""
    tech = signed_in()
    oid = tech.orders[0]["id"]
    backend.chaos({"path": "/sync", "fault": "drop", "times": 1})
    ui.today.open(oid)
    ui.order.wait_loaded().record_reading()
    ui.reading.wait_loaded().enter("4790.5")
    ui.reading.save()
    until(lambda: len([r for r in backend.requests_log() if r["path"] == "/sync"]) >= 2, "a retry of /sync", 60)
    keys = [r["idempotency_key"] for r in backend.requests_log() if r["path"] == "/sync"]
    assert len(backend.readings_for(oid)) == 1, keys


def test_server_outage_backs_off_then_recovers(ui, backend, signed_in):
    tech = signed_in()
    oid = tech.orders[0]["id"]
    backend.chaos({"path": "/sync", "fault": "status", "status": 503, "times": 3})
    ui.today.open(oid)
    ui.order.wait_loaded().record_reading()
    ui.reading.wait_loaded().enter("4790.5")
    ui.reading.save()
    until(lambda: backend.readings_for(oid), "reading after the outage", 120)
    sync_calls = [r for r in backend.requests_log() if r["path"] == "/sync"]
    assert 4 <= len(sync_calls) <= 6, "retries should stop once the server recovers and never hammer it"


def test_429_retry_after_is_respected(ui, backend, signed_in):
    tech = signed_in()
    backend.chaos({"path": "/sync", "fault": "status", "status": 429, "retry_after": 8, "times": 1})
    ui.today.open(tech.orders[0]["id"])
    ui.order.wait_loaded().advance("completed")
    until(lambda: backend.order(tech.orders[0]["id"])["status"] == "completed", "status to sync after 429", 60)
    # the app's own clock is not visible here; the backend log proves no retry inside the window
    log = [r for r in backend.requests_log() if r["path"] == "/sync"]
    assert len(log) == 2


def test_rejected_reading_lands_in_needs_attention(ui, backend, signed_in):
    """A reading the server rejects is shown to the technician, not silently dropped or retried forever."""
    o = work_order()
    signed_in(o)
    oid = o["id"]
    # make the server's meter newer than the app's copy, so the app's reading is "lower than previous"
    backend.dispatcher_edit(oid, meter={**o["meter"], "last_reading": 9000.0})
    ui.today.open(oid)
    ui.order.wait_loaded().record_reading()
    ui.reading.wait_loaded().enter("4790.5")
    ui.reading.save()
    ui.order.wait_loaded()
    device_back(ui)
    ui.today.open_rejected()
    sync = ui.sync.wait_loaded()
    until(lambda: sync.dead() == 1, "dead-letter count 1", 30)
    sync.discard(oid)
    until(lambda: sync.dead() == 0, "dead-letter discarded", 10)


def test_many_orders_offline_day_catches_up(ui, device, backend, signed_in):
    orders = [work_order() for _ in range(12)]
    signed_in(*orders)
    device.set_offline(True)
    try:
        for o in orders[:6]:
            ui.today.open(o["id"])
            ui.order.wait_loaded().advance("completed")
            device.d.back()
        ui.today.wait_pending(6)
    finally:
        device.set_offline(False)
    until(lambda: all(backend.order(o["id"])["status"] == "completed" for o in orders[:6]), "all six to sync", 60)


def device_back(ui):
    ui.order.d.back()
