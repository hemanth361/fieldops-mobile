"""The seeding client against the real backend over real HTTP (uvicorn on a free port)."""

import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
import requests

from framework.backend import Backend, unique, work_order

BACKEND = Path(__file__).resolve().parents[3] / "backend"


@pytest.fixture(scope="module")
def live():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "fieldops_api.app:app", "--port", str(port), "--log-level", "warning"],
        cwd=BACKEND,
    )
    b = Backend(f"http://127.0.0.1:{port}")
    deadline = time.monotonic() + 20
    while not b.healthy():
        if time.monotonic() > deadline or proc.poll() is not None:
            proc.kill()
            pytest.fail("backend did not start")
        time.sleep(0.2)
    yield b
    proc.terminate()
    proc.wait(10)


def test_unique_ids_do_not_collide():
    assert len({unique("tech") for _ in range(1000)}) == 1000


def test_seed_login_and_state(live):
    tech = live.technician(work_order("wo-seed-1"), work_order("wo-seed-2", priority="high"))
    r = requests.post(live.base + "/auth/login", json={"username": tech.username, "password": tech.password}, timeout=5)
    assert r.ok
    orders = requests.get(
        live.base + "/work-orders", headers={"Authorization": "Bearer " + r.json()["access_token"]}, timeout=5
    ).json()
    assert {o["id"] for o in orders["orders"]} == {"wo-seed-1", "wo-seed-2"}
    assert live.order("wo-seed-2")["priority"] == "high"


def test_chaos_through_client(live):
    live.chaos({"path": "/health", "fault": "status", "status": 503, "times": 1})
    assert not live.healthy()
    assert live.healthy()
    assert [r["status"] for r in live.requests_log() if r["path"] == "/health"][-2:] == [503, 200]


def test_dispatcher_edit_bumps_version(live):
    o = work_order()
    live.technician(o)
    assert live.dispatcher_edit(o["id"], priority="emergency")["version"] == 2


def _login(live, tech):
    body = {"username": tech.username, "password": tech.password}
    return requests.post(live.base + "/auth/login", json=body, timeout=5).json()


def test_reset_clears_what_would_leak_between_device_tests(live):
    tech = live.technician(token_ttl_s=1)
    assert _login(live, tech)["expires_in"] == 1
    live.chaos({"path": "/health", "fault": "status", "status": 503, "times": 9})
    live.reset()
    assert live.requests_log() == []
    assert live.healthy()
    assert live.state()["orders"] == {}
    assert _login(live, live.technician())["expires_in"] > 60


def test_wait_for_reading_blocks_until_it_arrives_or_times_out(live):
    o = work_order()
    token = _login(live, live.technician(o))["access_token"]
    url = f"{live.base}/__test__/readings/{o['id']}"
    t0 = time.monotonic()
    assert requests.get(url, params={"wait_s": 0.5}, timeout=5).json() == {"readings": []}
    assert time.monotonic() - t0 >= 0.5
    reading = {"work_order_id": o["id"], "value": 4790.5, "read_at": "2026-12-30T10:00:00Z"}
    headers = {"Authorization": "Bearer " + token, "Idempotency-Key": "key-wait-1"}

    def post_late():
        time.sleep(0.4)
        requests.post(live.base + "/readings", json=reading, headers=headers, timeout=5)

    t = threading.Thread(target=post_late)
    t.start()
    got = requests.get(url, params={"wait_s": 5}, timeout=8).json()["readings"]
    t.join()
    assert [r["value"] for r in got] == [4790.5]
