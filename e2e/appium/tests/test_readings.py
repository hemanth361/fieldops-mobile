import pytest

from framework.backend import work_order

pytestmark = pytest.mark.device


def _open_reading(ui, order_id):
    ui.today.open(order_id)
    ui.order.wait_loaded().record_reading()
    return ui.reading.wait_loaded()


@pytest.mark.smoke
def test_valid_reading_reaches_backend(ui, backend, signed_in):
    tech = signed_in()
    oid = tech.orders[0]["id"]
    r = _open_reading(ui, oid)
    r.enter("4790.5")
    assert r.issues() == []
    r.save()
    ui.order.wait_loaded()
    from framework.waits import until

    until(lambda: backend.readings_for(oid), "reading to reach the backend", 30)
    assert [x["value"] for x in backend.readings_for(oid)] == [4790.5]


@pytest.mark.parametrize(
    ("value", "issue"),
    [("4790.55", "too_many_decimals"), ("1000000", "exceeds_register"), ("abc", "not_a_number")],
)
def test_hard_errors_block_save(ui, signed_in, value, issue):
    tech = signed_in()
    r = _open_reading(ui, tech.orders[0]["id"])
    r.enter(value)
    assert issue in r.issues()
    assert not r.can_save()


def test_decimal_shift_needs_confirmation_and_reason(ui, backend, signed_in):
    tech = signed_in()
    oid = tech.orders[0]["id"]
    r = _open_reading(ui, oid)
    r.enter("47905")
    assert r.issues() == ["possible_decimal_shift"]
    assert not r.can_save()
    r.confirm("possible_decimal_shift")
    assert not r.can_save()
    r.reason("register checked twice, new meter")
    r.save()
    from framework.waits import until

    until(lambda: backend.readings_for(oid), "override reading to reach the backend", 30)
    assert backend.readings_for(oid)[0]["override_reason"] == "register checked twice, new meter"


def test_rollover_reading_is_accepted(ui, backend, signed_in):
    o = work_order(meter={**work_order()["meter"], "last_reading": 999900.0})
    tech = signed_in(o)
    r = _open_reading(ui, tech.orders[0]["id"])
    r.enter("139.5")
    assert r.issues() == ["rollover"]


@pytest.mark.android_only
def test_draft_survives_process_death(ui, device, signed_in):
    tech = signed_in()
    r = _open_reading(ui, tech.orders[0]["id"])
    r.enter("4700")
    device.background(-1)  # send to background indefinitely
    device.kill_and_relaunch()
    ui.today.wait_loaded()
    r = _open_reading(ui, tech.orders[0]["id"])
    assert r.current_value() == "4700"
