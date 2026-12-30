import type { Meter, WorkOrder } from '../types';

export class FakeClock {
  constructor(public t = Date.parse('2026-12-29T04:00:00Z')) {}
  now = () => this.t;
  advance(ms: number) {
    this.t += ms;
  }
}

/** Deterministic byte source so op ids are reproducible. */
let streams = 0;
export function seqBytes(_start = 1) {
  const stream = ++streams; // each generator (one per simulated app start) gets its own id space
  let n = 0;
  return (k: number) => {
    n += 1;
    const out = new Uint8Array(k);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, stream);
    dv.setUint32(4, n);
    return out;
  };
}

export const meter = (over: Partial<Meter> = {}): Meter => ({
  serial: 'LG-E-000123',
  type: 'electric',
  digits: 6,
  decimals: 1,
  last_reading: 4520.5,
  last_read_at: '2026-11-29T04:00:00Z', // 30 days before FakeClock's start
  avg_daily_use: 8,
  ...over,
});

export const order = (over: Partial<WorkOrder> = {}): WorkOrder => ({
  id: 'wo-1',
  version: 1,
  technician: 'tech.asha',
  type: 'read',
  status: 'assigned',
  priority: 'normal',
  address: '14 Lake Rd',
  scheduled_for: '2026-12-29T09:00:00+05:30',
  meter: meter(),
  notes: '',
  updated_at: '',
  ...over,
});
