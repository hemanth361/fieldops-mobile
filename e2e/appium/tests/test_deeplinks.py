import pytest

pytestmark = pytest.mark.device


@pytest.mark.parametrize("scheme", ["fieldops://order/{id}", "https://fieldops.example.com/orders/{id}"])
def test_link_opens_order_warm_start(ui, device, signed_in, scheme):
    tech = signed_in()
    oid = tech.orders[0]["id"]
    device.open_link(scheme.format(id=oid))
    assert oid in ui.order.wait_loaded().text("order.address") or ui.order.exists("order.screen")


def test_link_cold_start(ui, device, signed_in):
    tech = signed_in()
    device.terminate()
    device.open_link(f"fieldops://order/{tech.orders[0]['id']}")
    ui.order.wait_loaded()


def test_link_while_signed_out_goes_to_login(ui, device, backend):
    tech = backend.technician()
    device.open_link(f"fieldops://order/{tech.orders[0]['id']}")
    ui.login.wait_loaded()


def test_link_to_someone_elses_order_is_refused(ui, device, backend, signed_in):
    other = backend.technician()
    signed_in()
    device.open_link(f"fieldops://order/{other.orders[0]['id']}")
    ui.order.find("order.notFound")


@pytest.mark.parametrize("url", ["fieldops://order/../../etc", "fieldops://order/123", "fieldops://admin"])
def test_malformed_links_do_not_crash(ui, device, signed_in, url):
    signed_in()
    device.open_link(url)
    ui.today.wait_loaded()  # still alive, on a safe screen
