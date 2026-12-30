# Test strategy

## What can go wrong (risk register, highest first)
| Risk | Impact | Where it is tested |
|---|---|---|
| Reading saved offline is lost or duplicated on sync | wrong bill, truck roll | core outbox unit tests (idempotency keys, crash between send and ack), backend idempotency tests, E2E offline flow |
| Implausible reading accepted (rollover, decimal shift, spike) | wrong bill | validation unit tests incl. property-style tables; component test of the form |
| Two technicians edit one work order (conflict) | data loss | conflict resolver unit tests, backend version checks, E2E conflict flow via chaos API |
| Token expiry mid-sync triggers N refreshes / logout loop | lost work, lockout | single-flight refresh unit tests; E2E with short-lived tokens |
| Backend degraded (5xx, 429, latency) hammers the server | outage amplification | retry/backoff/circuit-breaker unit tests; E2E against chaos API |
| Deep link opens the wrong order or crashes when logged out | wrong site visited | E2E deep link tests, cold and warm start |
| App killed / backgrounded during save | lost input | draft persistence unit tests; E2E background/terminate/relaunch |
| Permission denied (camera, location) | blocked workflow | component tests for denied vs blocked; E2E with `pm revoke` and with user-fixed flags |
| Photo evidence lost, duplicated, or stored as a device path | disputed bill without proof | outbox photo tests (ordering, rewrite, crash after upload, flaky-upload soak); backend photo tests; E2E camera, offline and outage flows |
| Accessibility (large fonts, screen reader) | unusable for some staff | component tests assert labels/roles; E2E large-font profile |

## Pyramid and budgets
| Layer | Tool | Count goal | Time budget |
|---|---|---|---|
| Core unit | Jest | most logic | < 20 s |
| Component | React Native Testing Library | each screen, happy + error + empty | < 60 s |
| Backend | pytest + httpx | API contract, sync semantics, chaos | < 30 s |
| E2E smoke | Maestro | 5 critical flows | < 5 min on emulator |
| E2E regression | Appium (Python) | risk register paths | < 25 min, sharded |

## Rules that keep E2E reliable
- Seed state through the API, never through the UI (except in the test that tests that UI).
- Every interactive element has a stable `testID` that doubles as the accessibility id; no XPath by text.
- No sleeps. Waits are explicit and condition-based with a reason in the failure message.
- Animations off on test devices; the app also honours an `E2E` flag that disables non-essential animation.
- Each test owns its data (unique technician + work order ids) so tests can run in parallel.
- A failing test collects screenshot, page source, device log and backend request log automatically.
- Flaky tests are quarantined with an owner and an expiry date, never silently retried forever.

## Device matrix (CI)
Android emulator API 34 (Pixel 6 profile), smoke on every push; the full suite (camera, chaos, permissions)
runs nightly on the same image. An older-OS run (API 29) is planned, not wired yet.
Real-device clouds (BrowserStack / Sauce) are supported by config, not run by default.
