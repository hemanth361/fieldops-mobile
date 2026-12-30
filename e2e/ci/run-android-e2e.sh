#!/usr/bin/env bash
# Runs inside reactivecircus/android-emulator-runner. That action executes each line of its `script:` input
# as a separate shell, so background processes and `cd` do not survive between lines. Everything that must
# share state (backend, Appium server, traps) lives in this one script instead.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TOOL="${1:?maestro or appium}"
SUITE="${2:-smoke}"   # smoke | full
BACKEND_PID="" APPIUM_PID=""
ART="$ROOT/e2e/artifacts"
mkdir -p "$ART"

cleanup() {
  adb logcat -d > "$ART/logcat-full.txt" 2>/dev/null || true
  # never `kill 0`: that would signal the whole process group, emulator runner included
  for pid in $BACKEND_PID $APPIUM_PID; do kill "$pid" 2>/dev/null || true; done
}
trap cleanup EXIT

echo "::group::device prep"
adb wait-for-device
# boot_completed is not "ready": wait for the package manager, then kill animations for stable timing
until adb shell getprop sys.boot_completed | grep -q 1; do sleep 2; done
until adb shell pm list packages >/dev/null 2>&1; do sleep 2; done
for k in window_animation_scale transition_animation_scale animator_duration_scale; do adb shell settings put global "$k" 0; done
adb shell settings put system screen_off_timeout 1800000
adb shell svc power stayon true
adb install -r -g "${APK:-$ROOT/app/android/app/build/outputs/apk/release/app-release.apk}"
echo "::endgroup::"

echo "::group::backend"
(cd "$ROOT/backend" && python -m uvicorn fieldops_api.app:app --host 0.0.0.0 --port 8000 > "$ART/backend.log" 2>&1) &
BACKEND_PID=$!
wait_http() { for _ in $(seq 1 60); do curl -fs "$1" >/dev/null && return 0; sleep 1; done; echo "no answer from $1"; return 1; }
wait_http http://127.0.0.1:8000/health
echo "::endgroup::"

if [ "$TOOL" = "maestro" ]; then
TAGS="smoke"; [ "$SUITE" = "full" ] && TAGS="smoke,camera"
echo "::group::maestro ($TAGS)"
export APP_ID=com.example.fieldops.e2e API_URL=http://127.0.0.1:8000
# Maestro's runScript runs on the host, so it talks to 127.0.0.1; the app on the emulator uses 10.0.2.2
"$HOME/.maestro/bin/maestro" test "$ROOT/e2e/maestro/flows" --include-tags "$TAGS" \
  --format junit --output "$ART/maestro-junit.xml" --test-output-dir "$ART/maestro" \
  -e APP_ID="$APP_ID" -e API_URL="$API_URL"
echo "::endgroup::"
exit 0
fi

echo "::group::appium ($SUITE)"
appium --base-path / --allow-insecure=adb_shell --log "$ART/appium.log" --log-level info &
APPIUM_PID=$!
wait_http http://127.0.0.1:4723/status
export E2E_APP_ID=com.example.fieldops.e2e E2E_API_URL=http://127.0.0.1:8000 E2E_ARTIFACTS="$ART/appium"
MARK="device and smoke"; [ "$SUITE" = "full" ] && MARK="device"
cd "$ROOT/e2e/appium"
python -m pytest tests -m "$MARK" -p no:cacheprovider --junitxml="$ART/appium-junit.xml" \
  --reruns 1 --only-rerun "WaitTimeout" -ra
echo "::endgroup::"
