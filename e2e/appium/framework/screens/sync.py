import re

from ..waits import until
from .base import Screen


class SyncScreen(Screen):
    anchor = "sync.screen"

    def _n(self, key: str) -> int:
        m = re.search(r"(\d+)", self.text(key))
        return int(m.group(1)) if m else -1

    def pending(self) -> int:
        return self._n("sync.pending")

    def dead(self) -> int:
        return self._n("sync.dead")

    def sync_now(self) -> None:
        self.tap("sync.syncNow")

    def wait_drained(self) -> None:
        until(lambda: self.pending() == 0, "outbox to drain", self.timeout * 4)

    def breaker_open(self) -> bool:
        return self.exists("sync.breaker")

    def discard(self, order_id: str) -> None:
        self.tap("sync.discard", order_id)
