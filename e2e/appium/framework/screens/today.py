from ..gestures import pull_to_refresh
from ..waits import until
from .base import Screen


class TodayScreen(Screen):
    anchor = "today.screen"

    def row_ids(self) -> list[str]:
        prefix = "today.row."
        ids = []
        for el in self.find_all_prefixed("today.row"):
            rid = el.get_attribute("resource-id" if self.platform == "android" else "name") or ""
            ids.append(rid.rsplit("/", 1)[-1].removeprefix(prefix))
        return ids

    def open(self, order_id: str) -> None:
        self.scroll_to("today.row", order_id).click()

    def wait_for_row(self, order_id: str) -> None:
        self.find("today.row", order_id, timeout_s=self.timeout * 2)

    def refresh(self) -> None:
        pull_to_refresh(self.d)

    def pending_count(self) -> int:
        if not self.exists("today.syncBadge"):
            return 0
        return int(self.text("today.syncBadge").split()[0])

    def wait_pending(self, n: int) -> None:
        until(lambda: self.pending_count() == n, f"sync badge to show {n} pending", self.timeout * 3)

    def offline_banner_shown(self) -> bool:
        return self.exists("today.offlineBanner")

    def open_sync(self) -> None:
        self.tap("today.syncBadge")

    def open_rejected(self) -> None:
        self.tap("today.deadBadge")

    def sign_out(self) -> None:
        self.scroll_to("today.logout").click()
