"""Explicit, condition-based waiting. Every timeout says what it was waiting for and what it last saw."""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import TypeVar

T = TypeVar("T")


class WaitTimeout(AssertionError):
    pass


TRANSIENT = ("StaleElementReferenceException", "NoSuchElementException", "WebDriverException")


def until(
    condition: Callable[[], T | None | bool],
    reason: str,
    timeout_s: float = 15.0,
    poll_s: float = 0.25,
    clock: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], None] = time.sleep,
) -> T:
    """Poll until condition returns a truthy value. Transient driver errors count as "not yet"."""
    deadline = clock() + timeout_s
    last: object = None
    attempts = 0
    while True:
        attempts += 1
        try:
            value = condition()
            if value:
                return value  # type: ignore[return-value]
            last = value
        except Exception as e:  # noqa: BLE001
            if type(e).__name__ not in TRANSIENT:
                raise
            last = f"{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ''}"
        if clock() >= deadline:
            raise WaitTimeout(
                f"timed out after {timeout_s:.1f}s ({attempts} checks) waiting for {reason}; last: {last!r}"
            )
        sleep(poll_s)


def eventually_equal(get: Callable[[], T], expected: T, reason: str, **kw) -> T:
    seen: list[T] = []

    def check():
        v = get()
        seen[:] = [v]
        return v == expected

    try:
        until(check, f"{reason} == {expected!r}", **kw)
    except WaitTimeout as e:
        raise WaitTimeout(f"{e} (last value {seen[0] if seen else None!r})") from None
    return expected
