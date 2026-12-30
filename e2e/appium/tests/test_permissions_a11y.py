import pytest

pytestmark = [pytest.mark.device, pytest.mark.android_only]


def test_camera_denied_still_allows_saving(ui, device, backend, signed_in):
    tech = signed_in()
    device.set_permission("android.permission.CAMERA", False)
    ui.today.open(tech.orders[0]["id"])
    ui.order.wait_loaded().record_reading()
    r = ui.reading.wait_loaded()
    r.tap("reading.photo")
    device.d.back()  # dismiss the system permission dialog if one appears
    r.find("reading.cameraDenied")
    assert not r.exists("reading.openSettings")  # the OS can still ask: no detour to Settings
    r.enter("4790.5")
    assert r.can_save()


def test_camera_blocked_offers_settings(ui, device, signed_in):
    tech = signed_in()
    device.block_permission("android.permission.CAMERA")
    try:
        ui.today.open(tech.orders[0]["id"])
        ui.order.wait_loaded().record_reading()
        r = ui.reading.wait_loaded()
        r.tap("reading.photo")
        r.find("reading.openSettings")
    finally:
        device.reset_permission_flags("android.permission.CAMERA")


def test_large_font_keeps_primary_action_reachable(ui, device, signed_in):
    device.font_scale(1.3)
    try:
        tech = signed_in()
        ui.today.open(tech.orders[0]["id"])
        ui.order.wait_loaded().record_reading()
        r = ui.reading.wait_loaded()
        r.enter("4790.5")
        r.scroll_to("reading.submit")
        assert r.can_save()
    finally:
        device.font_scale(1.0)


def test_rows_have_spoken_labels(ui, signed_in):
    tech = signed_in()
    row = ui.today.find("today.row", tech.orders[0]["id"])
    label = row.get_attribute("content-desc") or ""
    assert "read at" in label and "on site" in label
