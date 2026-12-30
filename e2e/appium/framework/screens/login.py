from .base import Screen


class LoginScreen(Screen):
    anchor = "login.screen"

    def sign_in(self, username: str, password: str) -> None:
        self.type("login.username", username)
        self.type("login.password", password)
        self.tap("login.submit")

    def error(self) -> str:
        return self.text("login.error")
