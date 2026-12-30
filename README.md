# FieldOps Mobile

[![ci](https://github.com/hemanth361/fieldops-mobile/actions/workflows/ci.yml/badge.svg)](https://github.com/hemanth361/fieldops-mobile/actions/workflows/ci.yml)

An offline-first React Native app for smart-meter field technicians, and the test system around it:
a sync backend with fault injection, 169 Jest unit and component tests, an Appium (Python) framework with 37
device tests mapped to a risk register, Maestro smoke flows, and a CI pipeline that builds a release APK
and runs it on an Android emulator.

The product is small on purpose. The point is how it is tested: offline sync that never loses or duplicates
a reading, conflict merges, token refresh under concurrency, deep-link hygiene, process death, permissions,
accessibility, and device tests that stay reliable.

```mermaid
flowchart LR
    subgraph Phone[React Native app]
      UI[Screens<br/>testIDs.json] --> Core[core/: validation, outbox,<br/>backoff, breaker, auth, conflicts]
      Core --> KV[(AsyncStorage)]
    end
    Core -- "POST /sync (batched, idempotent)" --> API[FastAPI backend]
    API --> Chaos[Chaos middleware<br/>5xx / 429 / latency / drop-after-commit]
    Tests[Appium + Maestro] -- seed & assert --> Ctl[/__test__ control plane/]
    Tests -- drive --> Phone
    Ctl --> API
```

## Layout
| Path | What | Tests |
|---|---|---|
| [`app/src/core`](app/src/core) | Framework-free domain logic: reading validation, outbox, retry/backoff, circuit breaker, conflict merge, single-flight token refresh, deep links, drafts, photo evidence | 130 Jest |
| [`app/src/ui`](app/src/ui), [`services`](app/src/services) | Screens, navigation, optimistic repository, sync scheduler | 39 component and scheduler tests |
| [`backend`](backend) | FastAPI: auth with rotating single-use refresh tokens, versioned work orders, idempotent readings, batched sync with per-order 424, photo upload with type/size/magic-byte checks, chaos API | 40 pytest |
| [`e2e/appium`](e2e/appium) | Python framework: capabilities, driver retry, per-platform locators, waits, gestures, device control, screen objects, quarantine, failure artifacts | 30 framework tests (local) + 37 device tests (emulator) |
| [`e2e/maestro`](e2e/maestro) | 5 smoke flows incl. airplane-mode offline sync and deep links, plus a camera flow in the full suite | emulator |
| [`docs`](docs) | [Plan](docs/PLAN.md), [test strategy and risk register](docs/TEST_STRATEGY.md), [decisions](docs/DECISIONS.md), [build log](docs/BUILD_LOG.md), [mobile testing playbook](docs/MOBILE_TESTING_PLAYBOOK.md) | |

## Bugs found while building
The one that explains the emulator job: on the first device run, **Save reading did nothing**, with all 162 Jest
tests green. Idempotency keys used the global `crypto`, which Node has and Hermes (React Native's engine) does not
([D13](docs/DECISIONS.md)).

Also recorded in [BUILD_LOG.md](docs/BUILD_LOG.md):
- A reading the server rejected was invisible: it was no longer "pending", so its badge disappeared. Found
  by reading a device test against the screen it drives.
- Retries ran on a fixed 30 s timer, so backoff and `Retry-After` never set the timing.
- A negative `Retry-After` meant "retry now", because `Date.parse("-3")` returns a valid date.
- Within one sync batch, a later edit to a work order could be applied after an earlier edit was rejected.
  Fix: the server returns 424 for the rest of that order's ops ([D9](docs/DECISIONS.md)).
- The 300-step chaos soak lost a reading when an idempotency key collided ([D10](docs/DECISIONS.md)).
- Changes made offline did not appear on screen until the next sync (outbox did not notify on enqueue).
- A declared locator no screen rendered, caught by the testID contract test.
- The reading screen sent the phone's local file path (`file:///…`) as `photo_id` and never uploaded the photo.
  Fix: photos are their own outbox op, uploaded first; the server rejects any `photo_id` it did not issue
  ([D11](docs/DECISIONS.md)).
- The CI emulator booted with `-camera-back none`, so every camera test would have failed on CI only.

## Run it
```bash
# backend
cd backend && pip install -e ".[dev]" && pytest -q && uvicorn fieldops_api.app:app --port 8000

# app tests (Node 20 recommended)
cd app && npm ci --legacy-peer-deps && npx tsc --noEmit && npx jest

# e2e framework tests (no device)
cd e2e/appium && pip install -e ".[dev]" -e ../../backend && pytest -q

# device suites (emulator running, Appium 2 with uiautomator2, backend on :8000)
APP_VARIANT=e2e npx expo run:android --variant release      # from app/
npm i -g appium@2.19.0 && appium driver install uiautomator2@4.2.9
appium --allow-insecure=adb_shell &
cd e2e/appium && E2E_APP_ID=com.example.fieldops.e2e pytest tests -m "device and smoke"
maestro test e2e/maestro/flows -e APP_ID=com.example.fieldops.e2e -e API_URL=http://127.0.0.1:8000
```

## Status
Every push to main runs everything but the last row in [CI](.github/workflows/ci.yml); device jobs run a release APK on an Android 14
(API 34) emulator.

| Suite | Result | Time in CI |
|---|---|---|
| Backend (pytest) | 40 passed | 12 s job |
| App core + UI (Jest, tsc) | 130 + 39 passed | 33 s job |
| Appium framework, no device | 30 passed, 37 device tests collected | 29 s job |
| Release APK build | builds; cached when the app is unchanged | 6 min |
| Maestro smoke on emulator | 5 of 5 flows | 5 min 20 s job |
| Appium smoke on emulator | 4 of 4 tests | 4 min 15 s job |
| Full device suite, nightly and on demand | 37 of 37 Appium tests, 6 of 6 Maestro flows | 7 min 20 s, 4 emulators |

Smoke numbers are from [run 52789458388](https://github.com/hemanth361/fieldops-mobile/actions/runs/52789458388), full-suite numbers from
[run 52794463539](https://github.com/hemanth361/fieldops-mobile/actions/runs/52794463539).
Not verified: iOS. Capabilities and locators exist but have never run; they need a macOS runner. No physical device has
been used.
