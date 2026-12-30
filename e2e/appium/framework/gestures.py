"""W3C pointer actions. TouchAction was removed from Appium 2 clients; these work on both platforms."""

from __future__ import annotations

from typing import Any

from selenium.webdriver.common.actions import interaction
from selenium.webdriver.common.actions.action_builder import ActionBuilder
from selenium.webdriver.common.actions.pointer_input import PointerInput


def swipe(driver: Any, start: tuple[int, int], end: tuple[int, int], duration_ms: int = 400) -> None:
    finger = PointerInput(interaction.POINTER_TOUCH, "finger")
    actions = ActionBuilder(driver, mouse=finger)
    actions.pointer_action.move_to_location(*start).pointer_down()
    actions.pointer_action.pause(duration_ms / 1000).move_to_location(*end).release()
    actions.perform()


def pull_to_refresh(driver: Any) -> None:
    size = driver.get_window_size()
    x = size["width"] // 2
    swipe(driver, (x, int(size["height"] * 0.25)), (x, int(size["height"] * 0.75)), 600)


def long_press(driver: Any, element: Any, ms: int = 900) -> None:
    r = element.rect
    finger = PointerInput(interaction.POINTER_TOUCH, "finger")
    actions = ActionBuilder(driver, mouse=finger)
    actions.pointer_action.move_to_location(r["x"] + r["width"] // 2, r["y"] + r["height"] // 2).pointer_down()
    actions.pointer_action.pause(ms / 1000).release()
    actions.perform()
