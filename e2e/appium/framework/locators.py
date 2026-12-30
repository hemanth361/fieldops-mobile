"""Locators come from app/src/ui/testIDs.json (the same file the app imports), resolved per platform (D6)."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from .config import REPO

TESTIDS = REPO / "app" / "src" / "ui" / "testIDs.json"
ANDROID_UIAUTOMATOR = "-android uiautomator"
ACCESSIBILITY_ID = "accessibility id"
ID = "id"


@lru_cache(maxsize=1)
def load_ids(path: Path = TESTIDS) -> dict[str, dict[str, str]]:
    return json.loads(path.read_text(encoding="utf-8"))


def tid(dotted: str, qualifier: str | None = None) -> str:
    """tid("today.row", "wo-1") -> "today.row.wo-1". Unknown keys fail loudly at import of the screen object."""
    screen, element = dotted.split(".", 1)
    try:
        base = load_ids()[screen][element]
    except KeyError:
        raise KeyError(f"testID {dotted!r} is not in {TESTIDS.name}; add it to the app first") from None
    return f"{base}.{qualifier}" if qualifier else base


def by(test_id: str, platform: str) -> tuple[str, str]:
    if platform == "android":
        # resource-id match without the package prefix RN does not add; exact, no regex surprises
        return ANDROID_UIAUTOMATOR, f'new UiSelector().resourceId("{test_id}")'
    return ACCESSIBILITY_ID, test_id


def by_prefix(prefix: str, platform: str) -> tuple[str, str]:
    """All elements whose id starts with prefix, e.g. every row of a list."""
    if platform == "android":
        return ANDROID_UIAUTOMATOR, f'new UiSelector().resourceIdMatches("^{_re(prefix)}.*")'
    return "-ios predicate string", f"name BEGINSWITH '{prefix}'"


def scroll_into_view(test_id: str) -> tuple[str, str]:
    """Android: let UiScrollable find an element below the fold in one round trip."""
    return (
        ANDROID_UIAUTOMATOR,
        f'new UiScrollable(new UiSelector().scrollable(true)).scrollIntoView(new UiSelector().resourceId("{test_id}"))',
    )


def _re(s: str) -> str:
    # ids are [A-Za-z0-9.-] only; a character class needs no backslashes, which UiSelector strings would unescape
    return s.replace(".", "[.]")
