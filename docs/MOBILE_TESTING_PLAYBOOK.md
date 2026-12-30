# Mobile testing playbook

What this repository does, and why, written as the notes a senior mobile SDET hands to a new team member.
Each item points at the code that implements it.

## 1. Put the logic where tests are cheap
- 80% of FieldOps' behaviour (validation, sync, auth, conflicts, deep links) is plain TypeScript in
  `app/src/core`: 108 Jest tests run in about 8 seconds with no emulator. The device suite only has to prove
  the wiring, not re-prove every rule. A team that tests reading validation through Appium is paying
  30 seconds per case for what costs 3 milliseconds here.
- Screens receive everything through one composition root (`services/AppServices.ts`). Component tests swap in
  an in-process fake backend (`ui/__tests__/harness.tsx`) and drive real screens through real services.

## 2. Offline-first is a protocol, so test it like one
- **Outbox invariants are written down and each has a test** (`core/outbox.ts` header): never lost, never
  applied twice, per-order ordering, crash-safe between send and acknowledgement.
- **"Lost response" is the bug that matters.** The server commits, the response dies in a tunnel, the app
  retries. Without idempotency keys that double-bills a household. The backend chaos API has a `drop` fault that
  commits and then fails the response, at the unit, backend and device level.
- **A chaos soak beats hand-written cases** for protocols. `outbox.test.ts` runs 300 seeded random steps of
  enqueues, restarts and eight failure modes, then checks every reading landed exactly once. It found a real
  class of bug on its first run (D10).
- **Simulate process death, not just backgrounding.** Android kills backgrounded apps under memory pressure;
  `adb shell am kill` reproduces it. Drafts (`core/drafts.ts`) and the outbox's inflight-to-pending recovery
  are both tested against it.

## 3. Network: "connected" is not "online"
- NetInfo's `isConnected` is true behind a captive portal or on a dead cellular link. The app treats
  `isInternetReachable === false` as offline and treats an HTML 200 as an error, never as success
  (`core/api.ts`, test "captive portal").
- Airplane mode is the honest offline switch on emulators (wifi and cellular both down, and the OS broadcasts
  the change). Toggling only wifi leaves emulated cellular up and the test proves nothing.
- Retries use full-jitter backoff. Without jitter, a whole shift's phones regain signal at 8:00 and retry in
  lockstep against a recovering server. `Retry-After` always wins, but is capped so a hostile header cannot
  park the queue for days. A circuit breaker stops the app from hammering a failing backend.
- `Date.parse("-3")` is a valid date. Parse `Retry-After` strictly (BUILD_LOG, 2026-12-29).

## 4. Auth on mobile
- Five requests 401 at once, so exactly one refresh must run (single-flight). With single-use refresh tokens, two
  parallel refreshes make the second fail and log the technician out mid-sync. Tested with a gated promise,
  not with timing.
- Session expiry during sync must not burn retry attempts; ops wait for sign-in (`skippedReason: session_expired`).

## 5. Locators: one source of truth
- Every `testID` lives in `app/src/ui/testIDs.json`. The app imports it; the Python screen objects load the
  same file. A Jest test fails on duplicate ids, bad names, or ids no screen renders (it caught
  `login.serverUrl`, a dead locator). A pytest test fails if a screen object or test uses an id the app
  does not have. Renames break in seconds, not at 2 a.m. on the device farm.
- **Platform trap:** React Native maps `testID` to `resource-id` on Android but to `accessibilityIdentifier` on
  iOS. Do not overload `accessibilityLabel` as a test hook: it is what TalkBack reads aloud (D6).
- Dynamic ids use a qualifier suffix (`today.row.wo-123`), and lists are read with one prefix query
  (`resourceIdMatches`) instead of N lookups.

## 6. Device-suite reliability rules
- Seed through the API, never the UI. Each test creates its own technician and orders (`framework/backend.py`,
  xdist-safe ids), so tests run in parallel and in any order.
- No sleeps. `framework/waits.py` polls a condition, treats stale/missing elements as "not yet", raises real
  errors immediately, and every timeout message names what it waited for and the last value it saw.
- No implicit waits: they hide slowness and silently multiply with explicit waits.
- `autoGrantPermissions` is off. Permissions are part of the product; the camera-denied path is a test.
- Animations off three ways: emulator settings, `disableWindowAnimation`, and app-level reduced motion.
- Session start is the flakiest step on emulators and clouds, so it is retried for known transient messages only.
  A config error ("no device with OS 99") fails at once (`framework/driver.py`, unit-tested).
- Chaos rules are cleared in fixture teardown, so a failing test cannot poison the next one.
- Failure artifacts are automatic: screenshot, page source, logcat, screen recording, and the backend's
  request log and state. The backend log is usually the fastest route to the cause ("the app never sent
  the second sync").

## 7. Flaky tests
- Reruns only for `WaitTimeout`, once. An assertion failure is a bug until proven otherwise.
- `@pytest.mark.quarantine(owner=..., until=..., issue=...)`: the test still runs, cannot fail the build
  until the date, then fails loudly naming the owner. More than 30 days is rejected as "a skip in disguise".

## 8. CI
- Pyramid order: backend, app unit and component tests, and framework tests run in parallel in minutes; the
  emulator job only starts if they pass.
- KVM must be enabled on GitHub's Linux runners or the emulator crawls. The AVD snapshot is cached.
- `android-emulator-runner` runs each `script:` line in a separate shell, so background servers and `cd` do not
  survive. Everything stateful lives in `e2e/ci/run-android-e2e.sh`.
- Build a **release** APK for device tests (JS bundled, no Metro, production-like performance) from a
  separate `e2e` variant: its own application id (never overwrites a real install on a shared phone) and
  cleartext HTTP to the CI backend, which production builds never get.
- Smoke on every push (Maestro: 5 flows; Appium: `-m "device and smoke"`); full regression nightly.

## 9. Validation is a domain problem
Field meter reading fails in ways that look like typos but are not: decimal shift (45205 for 4520.5),
register rollover (a 6-dial meter wraps 999999 to 000000), comma decimal keyboards, vacant sites with
zero use. Hard errors block; plausibility warnings need an explicit confirmation **and** a reason that travels
to the server, which re-checks the hard rules itself. Never trust the client alone.

## 10. Camera and files
- The camera returns a file in the cache directory. Both OSes may clear it under storage pressure, which is exactly when a technician is offline with a full queue. Copy it into app storage before anything else.
- Never put the photo in JSON as base64: it grows by a third, lives in the JS heap, and rides along with every retry of the batch. Upload raw bytes from a native-backed Blob.
- Content-address uploads on the server, so a retry after a lost response (or a reinstall that lost the idempotency key) cannot create a second copy of the evidence.
- iPhones default to HEIC. Force a JPEG re-encode (picker quality < 1); it also strips EXIF GPS, which is a customer's home address.
- "Denied" and "denied, don't ask again" are different states. `pm revoke` produces only the first; add `pm set-permission-flags ... user-fixed` to test the Settings path honestly.
- The CI emulator needs a camera (`-camera-back emulated`), set identically in the snapshot step and the test step.
- Upload timeouts are per request type: 5 MB over 2G takes minutes.
