# Decision log

## D1. React Native with Expo, domain logic outside React
Field apps change UI often and logic rarely. Keeping validation, sync and auth in plain TypeScript (`src/core`)
means 80% of the behaviour is tested in milliseconds without a device, and survives a UI rewrite.

## D2. Outbox pattern for offline writes
Every write is appended to a persistent outbox with a client-generated idempotency key, then drained by a sync
worker. The server deduplicates by key. This survives the classic failure: request reached the server, the
response was lost, the app retries. Without keys that double-counts a reading.

## D3. Optimistic concurrency with per-record versions
Work orders carry a `version`. Updates send the version they were based on; the server returns 409 with the
current record on mismatch. The client resolves per field: technician-owned fields (readings, notes, photos)
win from the device, dispatcher-owned fields (address, schedule, priority) win from the server.

## D4. Retry with full-jitter exponential backoff, capped, plus a circuit breaker
Retries without jitter synchronise a fleet of phones coming back into coverage at shift start. Full jitter
(AWS architecture blog pattern) spreads them. A circuit breaker stops the outbox from hammering a backend that
is failing, and 429 `Retry-After` always wins over computed backoff.

## D5. Single-flight token refresh
When five requests get 401 at once, exactly one refresh runs; the others wait for it. A refresh failure logs
out once, not five times.

## D6. testID is the locator, resolved per platform
React Native maps `testID` differently per platform: Android -> `resource-id` (so Appium `By.ID` /
UiSelector().resourceId), iOS -> `accessibilityIdentifier` (Appium accessibility id). `accessibilityLabel`
becomes Android `content-desc` and is what TalkBack reads, so it must stay human text and must not be
overloaded as a test hook (a common anti-pattern that ruins screen-reader output). The Appium locator layer
picks the strategy from the platform. Ids live in one JSON file shared by app and tests; naming:
`screen.element[.qualifier]`.

## D7. Appium in Python, Maestro for smoke
The team's language is Python (pytest, fixtures, xdist, Allure already in use). Maestro gives a 5-minute smoke
that a developer can run locally without writing code. Detox was considered: faster grey-box sync on RN, but it
ties tests to JS and the RN build; Appium also covers WebViews and system dialogs (permissions).

## D8. Chaos API on the backend, not a proxy
E2E tests need to say "the next 3 sync calls return 503" deterministically. A control endpoint on the test
backend is simpler and more reliable than intercepting TLS traffic from an emulator.

## D9. 424 Failed Dependency inside a sync batch
A batch may contain several ops for one work order (status en_route, then on_site, then a reading). If the
first is rejected, applying the rest would reorder history. The server stops per order at the first failure
and answers 424 for that order's remaining ops; other orders proceed. The client puts 424 ops back to pending
without counting an attempt, so a single bad edit cannot dead-letter the good ones behind it.

## D10. Idempotency keys must come from a CSPRNG, and key reuse with a different body is an error
An idempotency store that answers "already done" for any repeated key will silently drop a different request
that happens to reuse the key. The server fingerprints the body and returns 422 on mismatch; the app uses
crypto.getRandomValues for v4 UUIDs. Found by the outbox chaos soak test (BUILD_LOG, 2026-12-29).

## D11. Photos are their own outbox op, uploaded raw before the reading that references them
Options: base64 inside the reading JSON; multipart with the reading; a separate upload. Base64 inflates 5 MB to
6.7 MB and puts it in the JS heap and in every retry of the /sync batch. Multipart couples a cheap, idempotent
JSON write to an expensive upload. Chosen: a `photo` op sent as a raw body to POST /photos (Idempotency-Key = op
id), content-addressed per technician so a retry after a lost response maps to the same photo_id. The reading
carries `photo_id: "local:<photo op id>"`; the outbox rewrites it once the upload succeeds and persists the
rewrite before sending the reading. A failed photo holds back its order's later ops without spending their
attempts. Discarding a dead photo keeps the reading (photo_id null); retaking it moves the reference to the new
op. The server returns 422 for any photo_id it did not issue to that technician, so a device path can never be
stored as evidence. Uploads get a 15-minute timeout: 5 MB over 2G takes minutes, not 15 seconds.

## D12. Device tests reset the backend; one backend per worker
Unique technicians and orders isolate data, but the request log, chaos rules and token TTL are server-wide. Tests
that count `/sync` calls would count another test's calls, and a test that sets a 1 s token TTL would leave it on
for the rest of the run. Every device test now resets the backend once its app session has started clean. The cost:
parallel workers need a backend each, which chaos rules already required.

## D13. Platform services are required constructor arguments, never defaults
`createServices` used to fall back to `globalThis.crypto` for random bytes. The default passed every Jest test,
because Node has that global, and threw on every phone, because Hermes does not. A default that only works in the
test runtime hides the gap between the two. `randomBytes` is now required, so TypeScript asks the composition root
for it, and a test scans app code for globals that exist in Node only.
