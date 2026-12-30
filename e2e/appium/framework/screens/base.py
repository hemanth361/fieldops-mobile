from __future__ import annotations

from typing import Any, ClassVar

from .. import locators
from ..waits import until


class Screen:
    """Screen object: intent-level methods, no assertions about business rules (those live in tests).
    `anchor` is the element that proves the screen is showing."""

    anchor: ClassVar[str]

    def __init__(self, driver: Any, platform: str, timeout_s: float = 15.0):
        self.d = driver
        self.platform = platform
        self.timeout = timeout_s

    # ------------------------------------------------------------ element access
    def loc(self, key: str, qualifier: str | None = None) -> tuple[str, str]:
        return locators.by(locators.tid(key, qualifier), self.platform)

    def find(self, key: str, qualifier: str | None = None, timeout_s: float | None = None) -> Any:
        how, what = self.loc(key, qualifier)
        return until(
            lambda: self.d.find_element(how, what), f"element {locators.tid(key, qualifier)}", timeout_s or self.timeout
        )

    def find_all_prefixed(self, key: str) -> list[Any]:
        how, what = locators.by_prefix(locators.tid(key) + ".", self.platform)
        return self.d.find_elements(how, what)

    def exists(self, key: str, qualifier: str | None = None) -> bool:
        how, what = self.loc(key, qualifier)
        return bool(self.d.find_elements(how, what))

    def gone(self, key: str, qualifier: str | None = None, timeout_s: float | None = None) -> None:
        until(
            lambda: not self.exists(key, qualifier),
            f"{locators.tid(key, qualifier)} to disappear",
            timeout_s or self.timeout,
        )

    def tap(self, key: str, qualifier: str | None = None) -> None:
        el = self.find(key, qualifier)
        until(lambda: el.is_enabled(), f"{locators.tid(key, qualifier)} to be enabled", self.timeout)
        el.click()

    def type(self, key: str, text: str, qualifier: str | None = None) -> None:
        el = self.find(key, qualifier)
        el.clear()
        el.send_keys(text)

    def text(self, key: str, qualifier: str | None = None) -> str:
        """Visible text, or the spoken label: a pressable container has no text of its own, its child does."""
        el = self.find(key, qualifier)
        return el.text or el.get_attribute("content-desc" if self.platform == "android" else "label") or ""

    def enabled(self, key: str, qualifier: str | None = None) -> bool:
        return self.find(key, qualifier).is_enabled()

    def scroll_to(self, key: str, qualifier: str | None = None) -> Any:
        test_id = locators.tid(key, qualifier)
        if self.platform == "android":
            return self.d.find_element(*locators.scroll_into_view(test_id))
        self.d.execute_script("mobile: scroll", {"predicateString": f"name == '{test_id}'", "toVisible": True})
        return self.find(key, qualifier)

    def wait_loaded(self):
        self.find(self.anchor, timeout_s=self.timeout * 2)
        return self
