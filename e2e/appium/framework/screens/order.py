from ..waits import until
from .base import Screen


class OrderScreen(Screen):
    anchor = "order.screen"

    def status(self) -> str:
        return self.text("order.status")

    def wait_status(self, status: str) -> None:
        until(lambda: self.status() == status, f"order status '{status}'", self.timeout)

    def advance(self, to: str) -> None:
        self.tap("order.action", to)

    def available_actions(self) -> list[str]:
        out = []
        for to in ("en_route", "on_site", "completed", "unable_to_complete"):
            if self.exists("order.action", to):
                out.append(to)
        return out

    def record_reading(self) -> None:
        self.scroll_to("order.recordReading").click()

    def save_notes(self, text: str) -> None:
        self.scroll_to("order.notes")
        self.type("order.notes", text)
        self.tap("order.saveNotes")

    def dispatch_banner(self) -> str | None:
        return self.text("order.dispatchUpdated") if self.exists("order.dispatchUpdated") else None
