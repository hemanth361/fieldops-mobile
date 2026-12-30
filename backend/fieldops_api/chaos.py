"""Test-only fault injection, controlled over HTTP so device E2E tests can say
"the next 3 POST /sync calls return 503" without touching the emulator's network."""

from __future__ import annotations

import asyncio
import fnmatch
import threading
from dataclasses import dataclass, field

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

from .models import ChaosRule

CONTROL_PREFIXES = ("/__test__",)  # never fault the control plane


@dataclass
class Chaos:
    rules: list[ChaosRule] = field(default_factory=list)
    log: list[dict] = field(default_factory=list)  # every request, so tests can assert on what the app sent
    lock: threading.Lock = field(default_factory=threading.Lock)

    def set(self, rules: list[ChaosRule]) -> None:
        with self.lock:
            self.rules = list(rules)

    def clear(self) -> None:
        with self.lock:
            self.rules.clear()
            self.log.clear()

    def take(self, method: str, path: str) -> ChaosRule | None:
        with self.lock:
            for i, r in enumerate(self.rules):
                if fnmatch.fnmatch(path, r.path) and r.method in ("*", method):
                    if r.times is not None:
                        r.times -= 1
                        if r.times <= 0:
                            self.rules.pop(i)
                    return r
            return None


CHAOS = Chaos()


class ChaosMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:
        path = request.url.path
        if path.startswith(CONTROL_PREFIXES):
            return await call_next(request)
        rule = CHAOS.take(request.method, path)
        entry = {
            "method": request.method,
            "path": path,
            "idempotency_key": request.headers.get("idempotency-key"),
            "fault": rule.fault if rule else None,
        }
        with CHAOS.lock:
            CHAOS.log.append(entry)
        if rule is None:
            response = await call_next(request)
            entry["status"] = response.status_code
            return response
        if rule.fault == "latency":
            await asyncio.sleep(rule.ms / 1000)
            response = await call_next(request)
            entry["status"] = response.status_code
            return response
        if rule.fault == "drop":
            # the server DOES the work, then the response is lost: the case idempotency keys exist for
            response = await call_next(request)
            entry["status"] = 0
            await asyncio.sleep(rule.ms / 1000)
            return JSONResponse({"detail": "connection reset (chaos)"}, status_code=599)
        headers = {"Retry-After": str(rule.retry_after)} if rule.retry_after is not None else {}
        entry["status"] = rule.status
        return JSONResponse({"detail": f"chaos {rule.status}"}, status_code=rule.status, headers=headers)
