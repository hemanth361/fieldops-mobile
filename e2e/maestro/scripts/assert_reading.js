// Polls backend state until the reading for output.order arrives (Maestro has no built-in HTTP wait).
// EXPECT_PHOTO=yes also checks the reading references an uploaded photo, not a device path.
for (let i = 0; i < 30; i++) {
  const state = json(http.get(API_URL + '/__test__/state').body);
  const found = state.readings.filter((r) => r.work_order_id === output.order);
  if (found.length === 1 && found[0].value === 4790.5) {
    if (typeof EXPECT_PHOTO !== 'undefined' && EXPECT_PHOTO === 'yes') {
      const pid = found[0].photo_id;
      if (!pid || pid.indexOf('ph_') !== 0) throw new Error('reading photo_id is ' + pid);
      if (!state.photos.some((p) => p.photo_id === pid)) throw new Error('photo ' + pid + ' was never uploaded');
    }
    output.synced = 'yes';
    break;
  }
  if (found.length > 1) throw new Error('duplicate readings: ' + found.length);
  java.lang.Thread.sleep(1000);
}
if (output.synced !== 'yes') throw new Error('reading did not reach the backend');
