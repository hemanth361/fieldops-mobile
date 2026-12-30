"""Photo evidence on a real device: system camera -> durable copy -> upload -> reading references the server id."""

import pytest

from framework.waits import until

pytestmark = [pytest.mark.device, pytest.mark.android_only, pytest.mark.camera]

CAMERA = "android.permission.CAMERA"


def _reading_with_photo(ui, device, order_id: str, value: str = "4790.5"):
    ui.today.open(order_id)
    ui.order.wait_loaded().record_reading()
    r = ui.reading.wait_loaded()
    r.take_photo(device)
    r.enter(value)
    r.save()
    ui.order.wait_loaded()


@pytest.mark.smoke
def test_photo_is_uploaded_and_linked_to_the_reading(ui, device, backend, signed_in):
    tech = signed_in()
    device.set_permission(CAMERA, True)
    order_id = tech.orders[0]["id"]
    _reading_with_photo(ui, device, order_id)
    readings = until(lambda: backend.readings_for(order_id), timeout_s=30, reason="reading reaches the backend")
    pid = readings[0]["photo_id"]
    assert pid and pid.startswith("ph_"), f"reading carried {pid!r}, not a server photo id"
    photo = backend.photo(pid)
    assert photo and photo["content_type"] == "image/jpeg" and photo["bytes"] > 1000


def test_photo_taken_offline_uploads_when_signal_returns(ui, device, backend, signed_in):
    tech = signed_in()
    device.set_permission(CAMERA, True)
    order_id = tech.orders[0]["id"]
    device.set_offline(True)
    try:
        _reading_with_photo(ui, device, order_id)
        assert backend.readings_for(order_id) == []
    finally:
        device.set_offline(False)
    readings = until(lambda: backend.readings_for(order_id), timeout_s=60, reason="queued reading syncs")
    assert backend.photo(readings[0]["photo_id"]) is not None
    assert len(readings) == 1


def test_photo_survives_process_death_before_save(ui, device, signed_in):
    """The camera writes to cache; the app must have copied it before the OS kills us."""
    tech = signed_in()
    device.set_permission(CAMERA, True)
    ui.today.open(tech.orders[0]["id"])
    ui.order.wait_loaded().record_reading()
    r = ui.reading.wait_loaded()
    r.take_photo(device)
    r.enter("4790.5")
    device.d.press_keycode(3)  # HOME, so `am kill` is allowed to kill the backgrounded process
    device.kill_and_relaunch()
    ui.today.open(tech.orders[0]["id"])
    ui.order.wait_loaded().record_reading()
    r = ui.reading.wait_loaded()
    assert r.current_value() == "4790.5"
    assert r.has_photo()


def test_upload_outage_holds_reading_then_recovers(ui, device, backend, signed_in):
    tech = signed_in()
    device.set_permission(CAMERA, True)
    order_id = tech.orders[0]["id"]
    start = len(backend.requests_log())  # the log is shared across tests: look only at ours
    backend.chaos({"path": "/photos", "fault": "status", "status": 503, "times": 2})
    _reading_with_photo(ui, device, order_id)
    readings = until(lambda: backend.readings_for(order_id), timeout_s=90, reason="reading lands after photo retries")
    assert readings[0]["photo_id"].startswith("ph_")
    log = backend.requests_log()[start:]
    photo_idx = [i for i, r in enumerate(log) if r["path"] == "/photos"]
    sync_idx = [i for i, r in enumerate(log) if r["path"] == "/sync"]
    assert len(photo_idx) >= 3, "expected two failed uploads and one success"
    # invariant 5: the reading was not sent while its photo was failing
    assert min(sync_idx) > max(photo_idx)
