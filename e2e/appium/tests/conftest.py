"""Device-test fixtures. Each test gets: a fresh app session, a backend with unique seeded data, screen objects,
device control, and automatic artifacts on failure. Nothing here sleeps."""

from __future__ import annotations

import contextlib
from typing import Any

import pytest

from framework import screens
from framework.backend import Backend
from framework.config import Settings
from framework.device import Device
from framework.driver import create_driver
from framework.plugin import collect_artifacts, failed

pytest_plugins = ["framework.plugin"]


@pytest.fixture(scope="session")
def settings() -> Settings:
    return Settings.from_env()


@pytest.fixture(scope="session")
def backend(settings: Settings) -> Backend:
    b = Backend(settings.api_url)
    if not b.healthy():
        pytest.exit(f"backend not reachable at {settings.api_url}; start it with `uvicorn fieldops_api.app:app`", 3)
    return b


@pytest.fixture
def driver(settings: Settings, backend: Backend, request: pytest.FixtureRequest):
    if settings.platform == "ios" and request.node.get_closest_marker("android_only"):
        pytest.skip("android_only")
    d = create_driver(settings, request.node.nodeid)
    # after the session starts (the app is cleared, so nothing from the last test can still call in): the request
    # log and token TTL are server-wide, and a 1 s TTL or an old /sync call must not leak into this test (D12)
    backend.reset()
    if settings.record_video:
        with contextlib.suppress(Exception):  # not every driver/cloud supports recording
            d.start_recording_screen(timeLimit="300", bitRate="2000000")
    yield d
    video = None
    if settings.record_video:
        with contextlib.suppress(Exception):
            video = d.stop_recording_screen()
    if failed(request.node):
        paths = collect_artifacts(request.node, d, backend, settings.artifacts_dir, video)
        request.node.user_properties.append(("artifacts", str(paths[0].parent) if paths else ""))
    backend.clear_chaos()  # chaos never leaks into the next test
    d.quit()


@pytest.fixture
def device(driver: Any, settings: Settings) -> Device:
    return Device(driver, settings.platform, settings.app_id)


@pytest.fixture
def ui(driver: Any, settings: Settings):
    """ui.login, ui.today, ... constructed lazily, all sharing the driver."""

    class UI:
        def __getattr__(self, name: str):
            cls = {
                "login": screens.LoginScreen,
                "today": screens.TodayScreen,
                "order": screens.OrderScreen,
                "reading": screens.ReadingScreen,
                "sync": screens.SyncScreen,
            }[name]
            return cls(driver, settings.platform, settings.default_timeout_s)

    return UI()


@pytest.fixture
def signed_in(ui, backend: Backend):
    """Seed a technician and sign in through the UI once; returns the technician."""

    def go(*orders: dict[str, Any], **kw: Any):
        tech = backend.technician(*orders, **kw)
        ui.login.wait_loaded().sign_in(tech.username, tech.password)
        ui.today.wait_loaded()
        return tech

    return go
