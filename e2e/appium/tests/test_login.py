import pytest

pytestmark = pytest.mark.device


@pytest.mark.smoke
def test_sign_in_shows_todays_orders(ui, backend):
    tech = backend.technician()
    ui.login.wait_loaded().sign_in(tech.username, tech.password)
    ui.today.wait_loaded().wait_for_row(tech.orders[0]["id"])


def test_wrong_password_shows_error_and_stays(ui, backend):
    tech = backend.technician()
    ui.login.wait_loaded().sign_in(tech.username, "wrong-password")
    assert "Wrong technician ID" in ui.login.error()
    assert ui.login.exists("login.screen")


def test_session_survives_app_restart(ui, device, signed_in):
    tech = signed_in()
    device.kill_and_relaunch()
    ui.today.wait_loaded().wait_for_row(tech.orders[0]["id"])


def test_expired_access_token_is_refreshed_transparently(ui, backend, signed_in):
    """Token TTL of 1s: the next request 401s, the app refreshes once and carries on."""
    tech = signed_in(token_ttl_s=1)
    ui.today.refresh()
    ui.today.wait_for_row(tech.orders[0]["id"])
    refreshes = [r for r in backend.requests_log() if r["path"] == "/auth/refresh"]
    assert 1 <= len(refreshes) <= 2  # one per expiry, never a storm


def test_sign_out_returns_to_login(ui, signed_in):
    signed_in()
    ui.today.sign_out()
    ui.login.wait_loaded()
