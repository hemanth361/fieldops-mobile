"""Quarantine with an owner and an expiry date.

A quarantined test still runs (so we see whether it got fixed) but cannot fail the build until its expiry.
After the expiry date the marker stops protecting it and the run fails with a message naming the owner.
This prevents the two failure modes of flaky-test handling: endless retries that hide real bugs, and a
skip list nobody ever revisits."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date

import pytest


@dataclass(frozen=True)
class Quarantine:
    owner: str
    until: date
    issue: str

    @classmethod
    def from_marker(cls, m: pytest.Mark) -> Quarantine:
        try:
            owner, until, issue = m.kwargs["owner"], m.kwargs["until"], m.kwargs["issue"]
        except KeyError as e:
            raise pytest.UsageError(f"quarantine marker needs owner, until and issue (missing {e})") from None
        d = date.fromisoformat(until)
        if (d - date.today()).days > 30:
            raise pytest.UsageError(f"quarantine longer than 30 days is a skip in disguise (until={until})")
        return cls(owner, d, issue)

    def active(self, today: date | None = None) -> bool:
        return (today or date.today()) <= self.until


def apply(item: pytest.Item, today: date | None = None) -> None:
    m = item.get_closest_marker("quarantine")
    if not m:
        return
    q = Quarantine.from_marker(m)
    if q.active(today):
        item.add_marker(
            pytest.mark.xfail(reason=f"quarantined until {q.until} ({q.issue}, owner {q.owner})", strict=False)
        )
    else:
        item.add_marker(
            pytest.mark.usefixtures("_quarantine_expired"),
        )
        item.user_properties.append(("quarantine_expired", f"{q.issue} owner={q.owner} expired={q.until}"))
