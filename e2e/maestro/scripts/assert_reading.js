// Waits (server-side long poll: the sandbox has no sleep) until the reading for output.order arrives.
// EXPECT_PHOTO=yes also checks the reading references an uploaded photo, not a device path.
let found = [];
for (let i = 0; i < 9 && found.length === 0; i++) {
  found = json(http.get(API_URL + '/__test__/readings/' + output.order + '?wait_s=5').body).readings;
}
if (found.length === 0) throw new Error('reading did not reach the backend');
if (found.length > 1) throw new Error('duplicate readings: ' + found.length);
if (found[0].value !== 4790.5) throw new Error('wrong value: ' + found[0].value);
if (typeof EXPECT_PHOTO !== 'undefined' && EXPECT_PHOTO === 'yes') {
  const pid = found[0].photo_id;
  if (!pid || pid.indexOf('ph_') !== 0) throw new Error('reading photo_id is ' + pid);
  const state = json(http.get(API_URL + '/__test__/state').body);
  if (!state.photos.some((p) => p.photo_id === pid)) throw new Error('photo ' + pid + ' was never uploaded');
}
