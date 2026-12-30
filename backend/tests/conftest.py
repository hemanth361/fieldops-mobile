import pytest
from fastapi.testclient import TestClient

from fieldops_api.app import app

TECH, PW = "tech.asha", "s3cret-test"


def order(i="wo-1", **over):
    base = {
        "id": i,
        "type": "read",
        "address": "14 Lake Rd, Sector 62",
        "scheduled_for": "2026-12-29T09:00:00+05:30",
        "meter": {
            "serial": "LG-E-000123",
            "type": "electric",
            "digits": 6,
            "decimals": 1,
            "last_reading": 4520.5,
            "last_read_at": "2026-11-29T10:00:00+05:30",
            "avg_daily_use": 8.0,
        },
    }
    return {**base, **over}


@pytest.fixture
def api():
    c = TestClient(app, raise_server_exceptions=True)
    c.post("/__test__/reset")
    c.post("/__test__/seed", json={"technician": TECH, "password": PW, "orders": [order("wo-1"), order("wo-2")]})
    return c


@pytest.fixture
def auth(api):
    tokens = api.post("/auth/login", json={"username": TECH, "password": PW}).json()
    return {"Authorization": f"Bearer {tokens['access_token']}"}, tokens
