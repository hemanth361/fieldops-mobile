import { HttpError } from '../../core/errors';
import { Outbox, type SyncTransport } from '../../core/outbox';
import { MemoryKV } from '../../core/types';
import { SessionExpired } from '../../core/auth';
import { SyncScheduler } from '../syncScheduler';

/** The outbox decides when an op is due; these tests prove the scheduler wakes up for it. */
const ok = (ops: { op_id: string }[]) => ops.map((o) => ({ op_id: o.op_id, status: 201, body: {} }));

async function setup(replies: ((ops: { op_id: string }[]) => any)[]) {
  jest.useFakeTimers({ now: Date.parse('2026-12-30T10:00:00Z') });
  const sentAt: number[] = [];
  const t0 = Date.now();
  const transport: SyncTransport = {
    sendBatch: async (ops) => {
      sentAt.push(Date.now() - t0);
      return (replies.shift() ?? ok)(ops);
    },
  };
  let n = 0;
  const outbox = new Outbox(new MemoryKV(), { now: () => Date.now() }, (k) => Uint8Array.from({ length: k }, () => ++n % 256));
  const sync = new SyncScheduler(outbox, transport, { isOnline: () => true, onChange: () => () => undefined });
  await outbox.enqueue('reading', 'wo-1', { work_order_id: 'wo-1', value: 1 });
  return { outbox, sync, sentAt };
}
const fail = (e: Error) => () => {
  throw e;
};

afterEach(() => jest.useRealTimers());

it('retries when Retry-After ends, not at the next 30 s tick', async () => {
  const { sync, sentAt, outbox } = await setup([fail(new HttpError(429, {}, 8_000))]);
  await sync.kick();
  await jest.advanceTimersByTimeAsync(7_900);
  expect(sentAt).toEqual([0]);
  await jest.advanceTimersByTimeAsync(200);
  expect(sentAt).toEqual([0, 8_000]);
  expect(outbox.stats().pending).toBe(0);
  sync.stop();
});

it('follows the backoff after a 503 and never retries within a second', async () => {
  const { sync, sentAt } = await setup([fail(new HttpError(503, {})), fail(new HttpError(503, {}))]);
  await sync.kick();
  await jest.advanceTimersByTimeAsync(5_000);
  expect(sentAt).toHaveLength(3);
  expect(sentAt[1] - sentAt[0]).toBeGreaterThanOrEqual(1_000);
  expect(sentAt[2] - sentAt[1]).toBeGreaterThanOrEqual(1_000);
  sync.stop();
});

it('an open circuit breaker is not polled before its probe is due', async () => {
  const { sync, sentAt, outbox } = await setup(Array.from({ length: 5 }, () => fail(new HttpError(503, {}))));
  await sync.kick();
  while (outbox.stats().breaker === 'closed') await jest.advanceTimersByTimeAsync(1_000);
  const tripped = sentAt[4];
  await jest.advanceTimersByTimeAsync(60_000);
  expect(sentAt[5] - tripped).toBeGreaterThanOrEqual(30_000);
  expect(sentAt[5] - tripped).toBeLessThan(62_000);
  sync.stop();
});

it('an expired session does not turn into a one-second loop', async () => {
  const { sync, sentAt } = await setup(Array.from({ length: 9 }, () => fail(new SessionExpired())));
  await sync.kick();
  await jest.advanceTimersByTimeAsync(29_000);
  expect(sentAt).toEqual([0]);
  sync.stop();
});
