// Runs inside Maestro's JS engine (GraalJS): seeds a unique technician through the backend control plane.
const suffix = Math.floor(Math.random() * 1e9).toString(36);
const tech = 'tech-maestro-' + suffix;
const order = 'wo-maestro-' + suffix;
// relative dates: a fixed last_read_at would change which usage warnings fire as time passes
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
const body = {
  technician: tech,
  password: 'pw-maestro',
  orders: [{
    id: order, type: 'read', status: 'on_site', priority: 'normal',
    address: '14 Lake Rd, Sector 62, Noida', scheduled_for: daysAgo(0),
    meter: { serial: 'LG-E-000123', type: 'electric', digits: 6, decimals: 1, last_reading: 4520.5,
             last_read_at: daysAgo(30), avg_daily_use: 8.0 },
  }],
};
const res = http.post(API_URL + '/__test__/seed', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
if (res.status !== 200) throw new Error('seed failed: ' + res.status + ' ' + res.body);
output.tech = tech;
output.order = order;
