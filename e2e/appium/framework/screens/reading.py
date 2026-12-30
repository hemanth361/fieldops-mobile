from ..waits import until
from .base import Screen


class ReadingScreen(Screen):
    anchor = "reading.screen"

    def enter(self, value: str) -> None:
        self.type("reading.input", value)

    def issues(self) -> list[str]:
        return [
            (el.get_attribute("resource-id" if self.platform == "android" else "name") or "").rsplit(".", 1)[-1]
            for el in self.find_all_prefixed("reading.issue")
        ]

    def wait_issues(self, *expected: str) -> None:
        """The list re-renders after typing: wait for exactly these, in order."""
        until(lambda: self.issues() == list(expected), f"reading issues {list(expected)}", self.timeout)

    def wait_accepted(self) -> None:
        """Usage is shown once a number is valid; only then does "no issues" mean anything."""
        self.find("reading.consumption")
        assert self.issues() == []

    def confirm(self, code: str) -> None:
        self.tap("reading.confirm", code)

    def reason(self, text: str) -> None:
        self.type("reading.reason", text)

    def can_save(self) -> bool:
        return self.enabled("reading.submit")

    def wait_can_save(self) -> None:
        until(self.can_save, "Save to become enabled", self.timeout)

    def save(self) -> None:
        self.scroll_to("reading.submit")
        self.wait_can_save()  # a tap on a button that is still disabled is lost without an error
        self.tap("reading.submit")

    def take_photo(self, device) -> None:
        self.tap("reading.photo")
        device.take_photo_with_system_camera()
        self.find("reading.photoPreview", timeout_s=20)

    def has_photo(self) -> bool:
        return self.exists("reading.photoPreview")

    def current_value(self) -> str:
        return self.text("reading.input")
