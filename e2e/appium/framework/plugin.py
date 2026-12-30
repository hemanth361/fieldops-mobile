"""pytest plugin: quarantine handling, failure artifacts, run metadata."""

from __future__ import annotations

import base64
import json
import time
from pathlib import Path
from typing import Any

import pytest

from . import quarantine


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    for item in items:
        quarantine.apply(item)


@pytest.fixture
def _quarantine_expired(request: pytest.FixtureRequest) -> None:
    info = dict(request.node.user_properties).get("quarantine_expired", "")
    pytest.fail(
        f"quarantine expired: {info}. Fix the test or remove it; extending needs a new decision.", pytrace=False
    )


@pytest.hookimpl(wrapper=True)
def pytest_runtest_makereport(item: pytest.Item, call: pytest.CallInfo[Any]):
    report = yield
    if report.when == "call" or (report.when == "setup" and report.failed):
        item.stash[_REPORT_KEY] = report
    return report


_REPORT_KEY = pytest.StashKey[pytest.TestReport]()


def collect_artifacts(item: pytest.Item, driver: Any, backend: Any, out_dir: Path, video: str | None) -> list[Path]:
    """Everything needed to debug a device failure without re-running it."""
    out = out_dir / _safe(item.nodeid)
    out.mkdir(parents=True, exist_ok=True)
    saved: list[Path] = []

    def save(name: str, data: bytes | str) -> None:
        p = out / name
        p.write_bytes(data if isinstance(data, bytes) else data.encode("utf-8"))
        saved.append(p)

    for name, fn in (
        ("screenshot.png", lambda: driver.get_screenshot_as_png()),
        ("page_source.xml", lambda: driver.page_source),
        (
            "device.log",
            lambda: "\n".join(e["message"] for e in driver.get_log("logcat" if _android(driver) else "syslog")[-2000:]),
        ),
        ("backend_requests.json", lambda: json.dumps(backend.requests_log()[-200:], indent=2)),
        ("backend_state.json", lambda: json.dumps(backend.state(), indent=2)),
    ):
        try:
            save(name, fn())
        except Exception as e:  # noqa: BLE001 - one broken collector must not hide the others
            save(name + ".error.txt", repr(e))
    if video:
        save("recording.mp4", base64.b64decode(video))
    save("meta.json", json.dumps({"test": item.nodeid, "time": time.strftime("%Y-%m-%dT%H:%M:%S")}, indent=2))
    return saved


def failed(item: pytest.Item) -> bool:
    r = item.stash.get(_REPORT_KEY, None)
    return bool(r and r.failed)


def _android(driver: Any) -> bool:
    return str(driver.capabilities.get("platformName", "")).lower() == "android"


def _safe(nodeid: str) -> str:
    return "".join(c if c.isalnum() or c in "-_." else "_" for c in nodeid)[-150:]
