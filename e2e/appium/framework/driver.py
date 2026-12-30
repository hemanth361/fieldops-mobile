"""Session creation with retries: emulators and device clouds fail session starts far more often than tests."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from typing import Any

from .capabilities import build_capabilities, redact
from .config import Settings

log = logging.getLogger("e2e.driver")

RETRYABLE_START = ("Could not start", "socket hang up", "ECONNREFUSED", "instrumentation process", "timed out")


def create_driver(
    s: Settings,
    test_name: str = "",
    *,
    factory: Callable[[str, dict[str, Any]], Any] | None = None,
    attempts: int = 3,
    backoff_s: float = 5.0,
    sleep: Callable[[float], None] = time.sleep,
) -> Any:
    caps = build_capabilities(s, test_name=test_name)
    if factory is None:
        factory = _appium_factory
    last: Exception | None = None
    for i in range(1, attempts + 1):
        try:
            driver = factory(s.appium_url, caps)
            if s.implicit_wait_s:
                driver.implicitly_wait(s.implicit_wait_s)
            return driver
        except Exception as e:  # noqa: BLE001
            last = e
            if not any(m in str(e) for m in RETRYABLE_START) or i == attempts:
                break
            log.warning("session start failed (%s/%s): %s; caps=%s", i, attempts, str(e)[:200], redact(caps))
            sleep(backoff_s * i)
    raise RuntimeError(f"could not start an Appium session after {attempts} attempts: {last}") from last


def _appium_factory(url: str, caps: dict[str, Any]) -> Any:
    from appium import webdriver
    from appium.options.common.base import AppiumOptions

    opts = AppiumOptions()
    opts.load_capabilities(caps)
    return webdriver.Remote(url, options=opts)
