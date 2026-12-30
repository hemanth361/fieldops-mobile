"""Framework unit tests: run anywhere, no device. Device suites are only as reliable as this layer."""

import json
from datetime import date, timedelta

import pytest

from framework import locators
from framework.capabilities import build_capabilities, redact
from framework.config import Settings
from framework.device import Device, NotSupported
from framework.driver import create_driver
from framework.quarantine import Quarantine
from framework.screens import ReadingScreen, TodayScreen
from framework.waits import WaitTimeout, eventually_equal, until


# ------------------------------------------------------------------ config + capabilities
def test_settings_from_env_defaults_per_platform():
    a = Settings.from_env({})
    i = Settings.from_env({"E2E_PLATFORM": "iOS"})
    assert (a.platform, a.app_api_url, a.device_name) == ("android", "http://10.0.2.2:8000", "emulator-5554")
    assert (i.platform, i.app_api_url, i.device_name) == ("ios", "http://127.0.0.1:8000", "iPhone 15")


def test_settings_reject_unknown_platform():
    with pytest.raises(ValueError):
        Settings.from_env({"E2E_PLATFORM": "symbian"})


def test_cloud_key_never_in_repr():
    s = Settings.from_env({"E2E_CLOUD_KEY": "super-secret"})
    assert "super-secret" not in repr(s)


def test_android_caps_are_deterministic_and_safe():
    c = build_capabilities(Settings.from_env({"E2E_APP_PATH": "/b/app.apk"}), test_name="t")
    assert c["appium:automationName"] == "UiAutomator2"
    assert c["appium:autoGrantPermissions"] is False  # permissions are tested, not blanket-granted
    assert c["appium:disableWindowAnimation"] is True
    assert c["appium:app"] == "/b/app.apk"


def test_ios_caps():
    c = build_capabilities(Settings.from_env({"E2E_PLATFORM": "ios"}))
    assert c["appium:automationName"] == "XCUITest" and c["appium:bundleId"] == "com.example.fieldops"
    assert c["appium:autoAcceptAlerts"] is False


def test_browserstack_caps_and_redaction():
    s = Settings.from_env({"E2E_CLOUD": "browserstack", "E2E_CLOUD_USER": "u", "E2E_CLOUD_KEY": "k123"})
    c = build_capabilities(s, test_name="login")
    assert c["bstack:options"]["sessionName"] == "login"
    red = json.dumps(redact(c))
    assert "k123" not in red and '"accessKey": "***"' in red


# ------------------------------------------------------------------ locators share the app's ids
def test_locators_come_from_the_app_json():
    ids = json.loads(locators.TESTIDS.read_text(encoding="utf-8"))
    assert locators.tid("login.submit") == ids["login"]["submit"]
    assert locators.tid("today.row", "wo-1") == "today.row.wo-1"


def test_unknown_locator_fails_loudly():
    with pytest.raises(KeyError, match="add it to the app first"):
        locators.tid("login.forgotPassword")


def test_platform_strategies():
    assert locators.by("login.submit", "android") == (
        "-android uiautomator",
        'new UiSelector().resourceId("login.submit")',
    )
    assert locators.by("login.submit", "ios") == ("accessibility id", "login.submit")
    how, what = locators.by_prefix("today.row.", "android")
    assert how == "-android uiautomator" and 'resourceIdMatches("^today\\\\.row\\\\..*")' in what


def test_every_screen_object_key_exists_in_the_app():
    """Static check: every tid("x.y") used by screen objects and tests exists in testIDs.json."""
    import re
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    used = set()
    for f in [*root.glob("framework/screens/*.py"), *root.glob("tests/*.py")]:
        used |= set(re.findall(r'"((?:login|today|order|reading|sync)\.[a-zA-Z]+)"', f.read_text(encoding="utf-8")))
    missing = []
    for key in sorted(used):
        try:
            locators.tid(key)
        except KeyError:
            missing.append(key)
    assert missing == []


# ------------------------------------------------------------------ waits
class FakeTime:
    def __init__(self):
        self.t = 0.0

    def clock(self):
        return self.t

    def sleep(self, s):
        self.t += s


def test_until_retries_transient_errors():
    ft = FakeTime()
    calls = {"n": 0}

    class NoSuchElementException(Exception):
        pass

    def cond():
        calls["n"] += 1
        if calls["n"] < 3:
            raise NoSuchElementException("not yet")
        return "el"

    assert until(cond, "x", 5, clock=ft.clock, sleep=ft.sleep) == "el"
    assert calls["n"] == 3


def test_until_raises_real_errors_immediately():
    with pytest.raises(ZeroDivisionError):
        until(lambda: 1 / 0, "x", 5)


def test_until_timeout_message_names_the_condition_and_last_value():
    ft = FakeTime()
    with pytest.raises(WaitTimeout, match=r"waiting for sync badge.*last: 0"):
        until(lambda: 0, "sync badge", 1, clock=ft.clock, sleep=ft.sleep)


def test_eventually_equal_reports_last_value():
    ft = FakeTime()
    with pytest.raises(WaitTimeout, match="last value 'assigned'"):
        eventually_equal(lambda: "assigned", "completed", "status", timeout_s=1, clock=ft.clock, sleep=ft.sleep)


# ------------------------------------------------------------------ quarantine
class _M:
    def __init__(self, **kw):
        self.kwargs = kw


def test_quarantine_requires_all_fields_and_short_expiry():
    soon = (date.today() + timedelta(days=7)).isoformat()
    q = Quarantine.from_marker(_M(owner="hemanth", until=soon, issue="FO-12"))
    assert q.active()
    assert not q.active(date.today() + timedelta(days=8))
    with pytest.raises(pytest.UsageError):
        Quarantine.from_marker(_M(owner="x", until=soon))
    with pytest.raises(pytest.UsageError, match="skip in disguise"):
        Quarantine.from_marker(_M(owner="x", until=(date.today() + timedelta(days=90)).isoformat(), issue="i"))


# ------------------------------------------------------------------ driver factory
def test_driver_retries_transient_session_failures():
    attempts = []

    def factory(url, caps):
        attempts.append(caps)
        if len(attempts) < 3:
            raise RuntimeError("An unknown server-side error occurred: Could not start UiAutomator2")
        return "driver"

    assert create_driver(Settings.from_env({}), factory=factory, sleep=lambda s: None) == "driver"
    assert len(attempts) == 3


def test_driver_does_not_retry_config_errors():
    calls = []

    def factory(url, caps):
        calls.append(1)
        raise RuntimeError("Unable to find an active device or emulator with OS 99")

    with pytest.raises(RuntimeError, match="after 3 attempts"):
        create_driver(Settings.from_env({}), factory=factory, sleep=lambda s: None)
    assert calls == [1]


# ------------------------------------------------------------------ screen objects against a fake driver
class El:
    def __init__(self, rid, text="", enabled=True, label=""):
        self.label = label
        self.rid, self.text, self._enabled, self.clicked, self.keys = rid, text, enabled, 0, []

    def click(self):
        self.clicked += 1

    def is_enabled(self):
        return self._enabled

    def clear(self):
        self.keys.clear()

    def send_keys(self, k):
        self.keys.append(k)

    def get_attribute(self, name):
        return self.label if name == "content-desc" else self.rid


class FakeDriver:
    def __init__(self, elements):
        self.elements = {e.rid: e for e in elements}
        self.queries = []

    def _match(self, how, what):
        import re

        self.queries.append((how, what))
        m = re.search(r'resourceId\("([^"]+)"\)', what)
        if m:
            return [self.elements[m.group(1)]] if m.group(1) in self.elements else []
        m = re.search(r'resourceIdMatches\("\^(.+)\.\*"\)', what)
        if m:
            prefix = m.group(1).replace("\\\\", "")
            return [e for k, e in self.elements.items() if k.startswith(prefix)]
        return []

    def find_element(self, how, what):
        found = self._match(how, what)
        if not found:

            class NoSuchElementException(Exception):
                pass

            raise NoSuchElementException(what)
        return found[0]

    def find_elements(self, how, what):
        return self._match(how, what)


def test_today_screen_reads_rows_and_pending_badge():
    # as on a device: the badge is a pressable container, so its words are in content-desc and text is empty
    d = FakeDriver(
        [
            El("today.screen"),
            El("today.row.wo-2"),
            El("today.row.wo-1"),
            El("today.syncBadge", label="3 waiting to sync"),
        ]
    )
    t = TodayScreen(d, "android", timeout_s=0.5)
    assert t.wait_loaded() is t
    assert t.row_ids() == ["wo-2", "wo-1"]
    assert t.pending_count() == 3


def test_reading_screen_issues_and_typing():
    inp = El("reading.input")
    d = FakeDriver([El("reading.screen"), inp, El("reading.issue.rollover"), El("reading.submit", enabled=False)])
    r = ReadingScreen(d, "android", timeout_s=0.3)
    r.enter("139.5")
    assert inp.keys == ["139.5"]
    assert r.issues() == ["rollover"]
    assert not r.can_save()


def test_tap_waits_for_enabled_then_times_out_clearly():
    d = FakeDriver([El("reading.submit", enabled=False)])
    with pytest.raises(WaitTimeout, match="reading.submit to be enabled"):
        ReadingScreen(d, "android", timeout_s=0.3).tap("reading.submit")


def test_device_refuses_android_only_ops_on_ios():
    with pytest.raises(NotSupported, match="android_only"):
        Device(object(), "ios", "x").set_offline(True)


class _CameraDriver:
    """Camera app that opens late and swallows the first shutter tap, as the emulator does."""

    def __init__(self, clock, opens_at: float, swallow: int = 0, known_ids: bool = True):
        self.clock, self.opens_at, self.swallow, self.known = clock, opens_at, swallow, known_ids
        self.shot, self.accepted, self.keys_before_open = False, False, 0

    def find_elements(self, _how, rid):
        if self.clock[0] < self.opens_at:
            return []
        if rid == "com.android.camera2:id/shutter_button" and self.known and not self.shot:
            return [_El(self._shoot)]
        if rid == "com.android.camera2:id/done_button" and self.shot:
            return [_El(lambda: setattr(self, "accepted", True))]
        return []

    def _shoot(self):
        if self.swallow:
            self.swallow -= 1
        else:
            self.shot = True

    def press_keycode(self, _code):
        if self.clock[0] < self.opens_at:
            self.keys_before_open += 1
        else:
            self.shot = True


class _El:
    def __init__(self, fn):
        self.click = fn


@pytest.mark.parametrize(("swallow", "known_ids"), [(0, True), (1, True), (0, False)])
def test_camera_helper_waits_for_the_camera_app_and_retries(monkeypatch, swallow, known_ids):
    clock = [0.0]
    monkeypatch.setattr("framework.device.time.monotonic", lambda: clock[0])
    monkeypatch.setattr("framework.device.time.sleep", lambda s: clock.__setitem__(0, clock[0] + s))
    d = _CameraDriver(clock, opens_at=4, swallow=swallow, known_ids=known_ids)
    Device(d, "android", "app").take_photo_with_system_camera()
    assert d.accepted and d.keys_before_open == 0
