"""Capability building, kept pure (no driver) so it is unit-tested."""

from __future__ import annotations

from typing import Any

from .config import Settings


def build_capabilities(s: Settings, *, test_name: str = "", extra: dict[str, Any] | None = None) -> dict[str, Any]:
    caps: dict[str, Any] = {
        "platformName": "Android" if s.is_android else "iOS",
        "appium:deviceName": s.device_name,
        "appium:newCommandTimeout": 240,
        # each test starts from a clean app: no state leaks between tests
        "appium:noReset": False,
        "appium:fullReset": False,
    }
    if s.platform_version:
        caps["appium:platformVersion"] = s.platform_version
    if s.app_path:
        caps["appium:app"] = s.app_path
    if s.is_android:
        caps.update(
            {
                "appium:automationName": "UiAutomator2",
                "appium:appPackage": s.app_id,
                "appium:appActivity": ".MainActivity",
                "appium:appWaitActivity": "*",
                # permissions are tested explicitly, not blanket-granted (see test_permissions.py)
                "appium:autoGrantPermissions": False,
                "appium:disableWindowAnimation": True,
                "appium:ignoreHiddenApiPolicyError": True,
                "appium:uiautomator2ServerLaunchTimeout": 120_000,
                "appium:adbExecTimeout": 60_000,
                "appium:enforceAppInstall": False,
            }
        )
    else:
        caps.update(
            {
                "appium:automationName": "XCUITest",
                "appium:bundleId": s.app_id,
                "appium:autoAcceptAlerts": False,
                "appium:wdaLaunchTimeout": 120_000,
                "appium:reduceMotion": True,
            }
        )
    if s.cloud == "browserstack":
        caps["bstack:options"] = {
            "userName": s.cloud_user,
            "accessKey": s.cloud_key,
            "sessionName": test_name,
            "buildName": "fieldops-e2e",
            "networkLogs": True,
            "deviceLogs": True,
        }
    elif s.cloud == "saucelabs":
        caps["sauce:options"] = {"username": s.cloud_user, "accessKey": s.cloud_key, "name": test_name}
    if extra:
        caps.update(extra)
    return caps


def redact(caps: dict[str, Any]) -> dict[str, Any]:
    """Caps are attached to reports: never leak cloud keys there."""
    out: dict[str, Any] = {}
    for k, v in caps.items():
        if isinstance(v, dict):
            out[k] = redact(v)
        elif any(w in k.lower() for w in ("key", "token", "password", "secret")):
            out[k] = "***"
        else:
            out[k] = v
    return out
