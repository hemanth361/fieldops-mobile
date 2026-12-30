"""Device control that tests need beyond tapping: network, lifecycle, deep links, permissions, font scale.

Each method documents its platform support; Android-only operations raise NotSupported on iOS instead of
silently passing, so a test never "passes" without exercising what it claims to."""

from __future__ import annotations

import time
from typing import Any

from .waits import until


class NotSupported(RuntimeError):
    pass


class Device:
    def __init__(self, driver: Any, platform: str, app_id: str):
        self.d = driver
        self.platform = platform
        self.app_id = app_id

    @property
    def android(self) -> bool:
        return self.platform == "android"

    def shell(self, command: str, *args: str) -> str:
        """adb shell via Appium (server must run with --allow-insecure=adb_shell)."""
        self._android_only("shell")
        return self.d.execute_script("mobile: shell", {"command": command, "args": list(args), "timeout": 20000})

    # ------------------------------------------------------------ network
    def set_offline(self, offline: bool) -> None:
        """Airplane mode is the honest offline: wifi AND cellular down, NetInfo sees a real change.
        Emulator note: toggling airplane mode via `cmd connectivity` needs API 30+."""
        self._android_only("set_offline")
        self.shell("cmd", "connectivity", "airplane-mode", "enable" if offline else "disable")
        # NetInfo listens to CONNECTIVITY_ACTION; give the OS a moment to broadcast before asserting UI
        time.sleep(1.5)

    # ------------------------------------------------------------ lifecycle
    def background(self, seconds: float = 3) -> None:
        self.d.background_app(seconds)

    def terminate(self) -> None:
        self.d.terminate_app(self.app_id)

    def launch(self) -> None:
        self.d.activate_app(self.app_id)

    def kill_and_relaunch(self) -> None:
        """Process death, the way the OS does it under memory pressure (not a graceful close)."""
        if self.android:
            self.shell("am", "kill", self.app_id)  # only kills if backgrounded: go home first
        self.terminate()
        self.launch()

    def restart_clean(self) -> None:
        """Clear app data, then launch: a first-install state without reinstalling."""
        if self.android:
            self.shell("pm", "clear", self.app_id)
        else:
            self.d.remove_app(self.app_id)
            raise NotSupported("iOS clean restart needs reinstall; use noReset=false sessions instead")
        self.launch()

    # ------------------------------------------------------------ deep links
    def open_link(self, url: str) -> None:
        if self.android:
            self.d.execute_script("mobile: deepLink", {"url": url, "package": self.app_id})
        else:
            self.d.execute_script("mobile: deepLink", {"url": url, "bundleId": self.app_id})

    # ------------------------------------------------------------ permissions
    def set_permission(self, permission: str, granted: bool) -> None:
        if self.android:
            self.d.execute_script(
                "mobile: changePermissions",
                {"permissions": [permission], "appPackage": self.app_id, "action": "grant" if granted else "revoke"},
            )
        else:
            self.d.execute_script(
                "mobile: setPermission", {"bundleId": self.app_id, "access": {permission: "yes" if granted else "no"}}
            )

    def block_permission(self, permission: str) -> None:
        """Revoked AND "don't ask again": the state where the OS never shows the prompt and only Settings helps.
        `pm revoke` alone leaves canAskAgain=true, so a test of the Settings path would silently test the wrong state."""
        self._android_only("block_permission")
        self.shell("pm", "revoke", self.app_id, permission)
        self.shell("pm", "set-permission-flags", self.app_id, permission, "user-set", "user-fixed")

    def reset_permission_flags(self, permission: str) -> None:
        self._android_only("reset_permission_flags")
        self.shell("pm", "clear-permission-flags", self.app_id, permission, "user-set", "user-fixed")

    def deny_permission_dialog(self, timeout_s: float = 15) -> None:
        """Press "Don't allow". Not the same as pressing back: that dismisses the dialog without an answer."""
        self._android_only("deny_permission_dialog")
        from appium.webdriver.common.appiumby import AppiumBy

        deny = "com.android.permissioncontroller:id/permission_deny_button"
        until(lambda: self.d.find_element(AppiumBy.ID, deny), "the permission dialog", timeout_s).click()

    # ------------------------------------------------------------ camera
    # Shutter/confirm ids of the camera apps found on emulator images. Vendor apps differ; extend, don't guess.
    CAMERA_SHUTTER_IDS = ("com.android.camera2:id/shutter_button", "com.android.camera:id/shutter_button")
    CAMERA_DONE_IDS = ("com.android.camera2:id/done_button", "com.android.camera:id/btn_done")

    def take_photo_with_system_camera(self, timeout_s: float = 20) -> None:
        """Drive the system camera the app launched (ACTION_IMAGE_CAPTURE). Needs `-camera-back emulated` (or a
        virtual scene) on the emulator, otherwise the camera app opens on a black preview and refuses to shoot."""
        self._android_only("take_photo_with_system_camera")
        from appium.webdriver.common.appiumby import AppiumBy

        def tap_first(ids: tuple[str, ...]) -> bool:
            for rid in ids:
                els = self.d.find_elements(AppiumBy.ID, rid)
                if els:
                    els[0].click()
                    return True
            return False

        start = time.monotonic()
        shot_at: float | None = None
        while (now := time.monotonic()) < start + timeout_s:
            if tap_first(self.CAMERA_DONE_IDS):
                return
            if shot_at is None or now - shot_at > 5:  # the preview can swallow a tap while it is starting: shoot again
                if tap_first(self.CAMERA_SHUTTER_IDS):
                    shot_at = now
                elif now - start > timeout_s / 2:
                    # only once the camera app has had time to open: sent earlier, the key goes to our own app
                    self.d.press_keycode(27)  # KEYCODE_CAMERA: works when the shutter id is unknown
                    shot_at = now
            time.sleep(0.5)
        raise TimeoutError("system camera did not return a photo; is the emulator camera enabled?")

    # ------------------------------------------------------------ accessibility / display
    def font_scale(self, scale: float) -> None:
        self._android_only("font_scale")
        self.shell("settings", "put", "system", "font_scale", str(scale))

    def hide_keyboard(self) -> None:
        try:
            if self.d.is_keyboard_shown():
                self.d.hide_keyboard()
        except Exception:  # noqa: BLE001 - some IMEs refuse; tests must not fail on it
            pass

    def _android_only(self, name: str) -> None:
        if not self.android:
            raise NotSupported(f"{name} is Android-only; mark the test android_only")
