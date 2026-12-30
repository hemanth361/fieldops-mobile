import pytest

from framework.waits import until

pytestmark = pytest.mark.device


def test_dispatcher_change_during_edit_is_merged_and_shown(ui, backend, signed_in):
    tech = signed_in()
    oid = tech.orders[0]["id"]
    ui.today.open(oid)
    order = ui.order.wait_loaded()
    backend.dispatcher_edit(oid, priority="emergency")  # server version moves on underneath the app
    order.save_notes("Gate code 4411")
    until(lambda: backend.order(oid)["notes"] == "Gate code 4411", "notes to merge and sync", 30)
    assert backend.order(oid)["priority"] == "emergency"  # dispatcher's change kept
    assert "priority" in (order.dispatch_banner() or "")


def test_both_edited_notes_keeps_both(ui, backend, signed_in):
    tech = signed_in()
    oid = tech.orders[0]["id"]
    ui.today.open(oid)
    order = ui.order.wait_loaded()
    backend.dispatcher_edit(oid, notes="Call customer before entering")
    order.save_notes("Dog in yard")
    until(lambda: "Dog in yard" in backend.order(oid)["notes"], "merged notes", 30)
    assert "Call customer before entering" in backend.order(oid)["notes"]


def test_illegal_transition_after_conflict_is_dropped(ui, backend, signed_in):
    tech = signed_in()
    oid = tech.orders[0]["id"]
    ui.today.open(oid)
    order = ui.order.wait_loaded()
    backend.dispatcher_edit(oid, status="completed")  # closed by the office
    order.advance("unable_to_complete")
    until(lambda: backend.order(oid)["version"] >= 2, "server processed the conflict", 30)
    assert backend.order(oid)["status"] == "completed"
