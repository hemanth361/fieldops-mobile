# FieldOps Mobile: plan

## Product
FieldOps is the phone app a smart-meter field technician carries. They get a day's work orders (install,
replace, read, inspect), drive to sites with poor or no signal, record meter readings and photos, and sync
when coverage comes back. Getting a reading wrong bills a household wrongly; losing one costs a truck roll.

That makes it a good system to test seriously: offline-first data, a sync protocol with conflicts, money-adjacent
validation, flaky networks, two platforms, permissions, deep links and background/foreground transitions.

## Repository
| Path | What |
|---|---|
| `app/` | React Native (Expo, TypeScript) app. Domain logic is framework-free in `src/core` so it is unit-testable in Node |
| `backend/` | FastAPI service the app syncs with, plus a chaos control API (latency, 5xx, 429, drops, conflicts) for E2E fault tests |
| `e2e/appium/` | Python + Appium framework: driver factory, screen objects, gestures, network control, API seeding, artifacts on failure |
| `e2e/maestro/` | Maestro flows for fast smoke runs on emulators |
| `docs/` | plan, test strategy, decision records, build log, mobile testing playbook |

## Milestones
| # | Milestone | Verifiable here? |
|---|---|---|
| M1 | Backend: work orders, readings, versioned sync, idempotency, chaos API, pytest | yes |
| M2 | App core: reading validation, offline outbox, retry/backoff, conflict resolution, auth refresh single-flight, circuit breaker | yes (Jest) |
| M3 | App UI: screens, navigation, testID/accessibility convention, i18n | component tests (RNTL) |
| M4 | Appium framework + unit tests against a fake driver | framework logic yes; device runs CI only |
| M5 | E2E suites: login, readings, offline + sync, conflicts, deep links, permissions, app lifecycle | CI emulator only |
| M6 | Maestro smoke flows | CI emulator only |
| M7 | CI: lint, unit, component, backend, Android emulator job (build, install, Maestro, Appium), artifacts | first real run on push |

## Not in scope (for now)
iOS device runs (needs macOS runners; the framework supports iOS capabilities and XCUITest locators, untested),
real push notifications, a production backend.
