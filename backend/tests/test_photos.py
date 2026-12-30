"""Photo evidence: upload first, then reference the returned photo_id from the reading."""

import pytest

from fieldops_api.store import MAX_PHOTO_BYTES

from .conftest import PW, order

JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64 + b"meter-register" + b"\xff\xd9"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


def upload(api, h, data=JPEG, ctype="image/jpeg", key="ph-key-0001"):
    return api.post("/photos", headers={**h, "Idempotency-Key": key, "Content-Type": ctype}, content=data)


def reading(**kw):
    return {"work_order_id": "wo-1", "value": 4790.5, "read_at": "2026-12-29T09:30:00+05:30", **kw}


def test_upload_returns_content_addressed_id(api, auth):
    h, _ = auth
    r = upload(api, h)
    assert r.status_code == 201
    body = r.json()
    assert body["photo_id"].startswith("ph_") and body["bytes"] == len(JPEG)
    assert "owner" not in body


def test_same_bytes_new_key_maps_to_same_photo(api, auth):
    """A lost response followed by a retry with a *new* key (app reinstalled) must not duplicate evidence."""
    h, _ = auth
    a = upload(api, h, key="ph-key-0001").json()["photo_id"]
    r = upload(api, h, key="ph-key-0002")
    assert r.status_code == 200 and r.json()["photo_id"] == a
    assert len(api.get("/__test__/state").json()["photos"]) == 1


def test_lost_response_retry_is_replayed(api, auth):
    h, _ = auth
    api.post("/__test__/chaos", json={"rules": [{"path": "/photos", "fault": "drop", "times": 1}]})
    assert upload(api, h).status_code == 599
    r = upload(api, h)
    assert r.json()["replayed"] is True


def test_key_reuse_with_different_photo(api, auth):
    h, _ = auth
    upload(api, h)
    r = upload(api, h, data=PNG, ctype="image/png")
    assert r.status_code == 422 and "different photo" in r.json()["detail"]


@pytest.mark.parametrize(
    "data,ctype,status",
    [
        (JPEG, "image/heic", 415),  # iPhone default format: must be converted on device
        (JPEG, "", 415),
        (b"", "image/jpeg", 400),
        (PNG, "image/jpeg", 415),  # declared type does not match the bytes
        (b"<html>captive portal</html>", "image/png", 415),
        (PNG, "image/png; charset=binary", 201),
    ],
)
def test_photo_validation(api, auth, data, ctype, status):
    h, _ = auth
    assert upload(api, h, data=data, ctype=ctype).status_code == status


def test_oversize_photo_rejected(api, auth):
    h, _ = auth
    r = upload(api, h, data=b"\xff\xd8\xff" + b"\x00" * MAX_PHOTO_BYTES)
    assert r.status_code == 413


def test_photo_needs_auth_and_key(api, auth):
    h, _ = auth
    assert (
        api.post(
            "/photos", headers={"Content-Type": "image/jpeg", "Idempotency-Key": "k" * 8}, content=JPEG
        ).status_code
        == 401
    )
    assert api.post("/photos", headers={**h, "Content-Type": "image/jpeg"}, content=JPEG).status_code == 422


def test_reading_with_device_path_is_rejected(api, auth):
    """Regression for the bug found in M8: the app sent its local file URI as photo_id."""
    h, _ = auth
    r = api.post(
        "/readings", headers={**h, "Idempotency-Key": "rd-key-0001"}, json=reading(photo_id="file:///data/user/0/x.jpg")
    )
    assert r.status_code == 422 and "upload the photo first" in r.json()["detail"]


def test_reading_with_uploaded_photo(api, auth):
    h, _ = auth
    pid = upload(api, h).json()["photo_id"]
    r = api.post("/readings", headers={**h, "Idempotency-Key": "rd-key-0002"}, json=reading(photo_id=pid))
    assert r.status_code == 201 and r.json()["photo_id"] == pid


def test_cannot_reference_another_technicians_photo(api, auth):
    h, _ = auth
    pid = upload(api, h).json()["photo_id"]
    api.post("/__test__/seed", json={"technician": "tech.ravi", "password": PW, "orders": [order("wo-9")]})
    t = api.post("/auth/login", json={"username": "tech.ravi", "password": PW}).json()["access_token"]
    other = {"Authorization": f"Bearer {t}", "Idempotency-Key": "rd-key-0003"}
    r = api.post("/readings", headers=other, json=reading(work_order_id="wo-9", photo_id=pid))
    assert r.status_code == 422


def test_sync_reading_with_unknown_photo_fails_per_op(api, auth):
    h, _ = auth
    ops = [{"op_id": "op-0000-0001", "kind": "reading", "payload": reading(photo_id="ph_nope")}]
    res = api.post("/sync", headers=h, json={"ops": ops}).json()["results"]
    assert res[0]["status"] == 422
