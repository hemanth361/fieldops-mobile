"""All run configuration comes from the environment so the same suite runs on a laptop, CI emulators and a
device cloud without code changes."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]


@dataclass(frozen=True)
class Settings:
    platform: str = "android"  # android | ios
    appium_url: str = "http://127.0.0.1:4723"
    app_path: str = ""  # .apk / .app / .ipa; empty -> use an installed app by package/bundle id
    app_id: str = "com.example.fieldops"
    device_name: str = "emulator-5554"
    platform_version: str = ""
    api_url: str = "http://127.0.0.1:8000"  # test machine's view of the backend
    app_api_url: str = "http://10.0.2.2:8000"  # the device's view of the same backend
    artifacts_dir: Path = REPO / "e2e" / "artifacts"
    cloud: str = ""  # "" | browserstack | saucelabs
    cloud_user: str = field(default="", repr=False)
    cloud_key: str = field(default="", repr=False)  # never printed
    implicit_wait_s: float = 0.0  # explicit waits only; implicit waits hide slowness and double timeouts
    default_timeout_s: float = 15.0
    record_video: bool = True

    @property
    def is_android(self) -> bool:
        return self.platform == "android"

    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> Settings:
        e = os.environ if env is None else env

        def g(k: str, d: str) -> str:
            return e.get(f"E2E_{k}", d)

        platform = g("PLATFORM", "android").lower()
        if platform not in {"android", "ios"}:
            raise ValueError(f"E2E_PLATFORM must be android or ios, got {platform!r}")
        return cls(
            platform=platform,
            appium_url=g("APPIUM_URL", cls.appium_url),
            app_path=g("APP_PATH", ""),
            app_id=g("APP_ID", cls.app_id),
            device_name=g("DEVICE", "emulator-5554" if platform == "android" else "iPhone 15"),
            platform_version=g("PLATFORM_VERSION", ""),
            api_url=g("API_URL", cls.api_url),
            app_api_url=g("APP_API_URL", "http://10.0.2.2:8000" if platform == "android" else "http://127.0.0.1:8000"),
            artifacts_dir=Path(g("ARTIFACTS", str(cls.artifacts_dir))),
            cloud=g("CLOUD", ""),
            cloud_user=g("CLOUD_USER", ""),
            cloud_key=g("CLOUD_KEY", ""),
            default_timeout_s=float(g("TIMEOUT_S", "15")),
            record_video=g("RECORD_VIDEO", "1") == "1",
        )
