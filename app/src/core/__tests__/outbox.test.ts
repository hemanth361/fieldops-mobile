import { SessionExpired } from '../auth';
import { HttpError, NetworkError } from '../errors';
import { BATCH_SIZE, type OpResult, Outbox, type SyncTransport } from '../outbox';
import { MemoryKV } from '../types';
import { FakeClock, order, seqBytes } from './helpers';

type Mode = 'ok' | 'offline' | 'timeout' | '503' | '429' | 'drop_after_commit' | 'html' | 'session_expired';

/** Server with the real backend's idempotency semantics: applied ops are keyed by op_id. */
class FakeServer implements SyncTransport {
  applied = new Map<string, any>();
  calls: string[][] = [];
  modes: Mode[] = [];
  perOp: Record<string, OpResult | ((p: any) => OpResult)> = {};
  version = new Map<string, number>([['wo-1', 1], ['wo-2', 1]]);

  async sendBatch(ops: { op_id: string; kind: string; payload: any }[]) {
    this.calls.push(ops.map((o) => o.op_id));
    const mode = this.modes.shift() ?? 'ok';
    if (mode === 'offline') throw new NetworkError('Network request failed');
    if (mode === 'timeout') throw new NetworkError('timed out', true);
    if (mode === '503') throw new HttpError(503, { detail: 'down' });
    if (mode === '429') throw new HttpError(429, { detail: 'slow down' }, 20_000);
    if (mode === 'html') throw new HttpError(502, { detail: 'non-JSON response' });
    if (mode === 'session_expired') throw new SessionExpired();
    const failedOrders = new Set<string>();
    const results = ops.map((o) => {
      const wo = o.payload?.work_order_id ?? o.payload?.id;
      if (failedOrders.has(wo)) return { op_id: o.op_id, status: 424, body: { detail: 'earlier op failed' } };
      const special = this.perOp[o.op_id] ?? this.perOp[o.payload?.marker];
      let r: OpResult;
      if (special) r = typeof special === 'function' ? special(o.payload) : { ...special, op_id: o.op_id };
      else if (this.applied.has(o.op_id) && JSON.stringify(this.applied.get(o.op_id)) !== JSON.stringify(o.payload)) {
        r = { op_id: o.op_id, status: 422, body: { detail: 'idempotency key reused with a different body' } };
      } else {
        if (!this.applied.has(o.op_id)) this.applied.set(o.op_id, o.payload);
        r = { op_id: o.op_id, status: 201, body: { ok: true } };
      }
      if (r.status >= 300) failedOrders.add(wo);
      return r;
    });
    if (mode === 'drop_after_commit') throw new NetworkError('connection reset'); // committed, response lost
    return results;
  }

  /** Readings the server holds, by value: the business-level truth. */
  readings() {
    return [...this.applied.values()].filter((p) => 'value' in p).map((p) => p.value);
  }
}

const POLICY = { baseMs: 1000, capMs: 60_000, maxAttempts: 8 };

async function setup(kv = new MemoryKV(), clock = new FakeClock()) {
  const ob = new Outbox(kv, clock, seqBytes(), POLICY, () => 0.5);
  await ob.load();
  return { ob, kv, clock, server: new FakeServer() };
}

const reading = (value: number, wo = 'wo-1', extra = {}) => ({ work_order_id: wo, value, read_at: 'x', ...extra });

describe('happy path', () => {
  it('applies queued ops in one batch, emits events, persists empty', async () => {
    const { ob, server, kv } = await setup();
    const events: string[] = [];
    ob.subscribe((e) => events.push(e.type));
    await ob.enqueue('reading', 'wo-1', reading(1));
    await ob.enqueue('reading', 'wo-2', reading(2, 'wo-2'));
    const r = await ob.drain(server);
    expect(r).toEqual({ sent: 2, applied: 2, retrying: 0, dead: 0 });
    expect(server.readings()).toEqual([1, 2]);
    expect(events).toEqual(['changed', 'changed', 'applied', 'applied', 'changed']); // 2 enqueues, 2 applies, drain end
    expect(JSON.parse((await kv.get('outbox.v1'))!)).toEqual([]);
  });

  it('reports why nothing happened', async () => {
    const { ob, server } = await setup();
    expect((await ob.drain(server)).skippedReason).toBe('empty');
  });
});

describe('invariant 2: never applied twice', () => {
  it('response lost after commit: the retry is deduplicated by op_id', async () => {
    const { ob, server, clock } = await setup();
    await ob.enqueue('reading', 'wo-1', reading(4790.5));
    server.modes = ['drop_after_commit'];
    expect((await ob.drain(server)).retrying).toBe(1);
    clock.advance(60_000);
    await ob.drain(server);
    expect(server.calls[0]).toEqual(server.calls[1]); // same key both times
    expect(server.readings()).toEqual([4790.5]);
    expect(ob.list()).toHaveLength(0);
  });

  it('crash after send, before ack: restart resends the same op_id', async () => {
    const kv = new MemoryKV();
    const { ob, server } = await setup(kv);
    await ob.enqueue('reading', 'wo-1', reading(10));
    let crash!: () => void;
    const hung: SyncTransport = { sendBatch: (ops) => new Promise(() => (crash = () => server.sendBatch(ops))) };
    void ob.drain(hung);
    await new Promise((r) => setImmediate(r));
    crash(); // server applied it; the app died before reading the response
    expect(JSON.parse((await kv.get('outbox.v1'))!)[0].state).toBe('inflight');

    const restarted = new Outbox(kv, new FakeClock(), seqBytes(99), POLICY, () => 0.5);
    await restarted.load();
    expect(restarted.list()[0].state).toBe('pending');
    await restarted.drain(server);
    expect(server.readings()).toEqual([10]);
    expect(server.calls[0]).toEqual(server.calls[1]);
  });
});

describe('invariant 1: never lost', () => {
  it.each<Mode>(['offline', 'timeout', '503', 'html'])('%s keeps ops and schedules a retry', async (mode) => {
    const { ob, server, clock } = await setup();
    await ob.enqueue('reading', 'wo-1', reading(5));
    server.modes = [mode];
    const r = await ob.drain(server);
    expect(r).toMatchObject({ sent: 1, applied: 0, retrying: 1 });
    expect(ob.list()[0]).toMatchObject({ state: 'pending', attempts: 1 });
    expect((await ob.drain(server)).skippedReason).toBe('nothing_due'); // backoff respected
    clock.advance(1000);
    await ob.drain(server);
    expect(server.readings()).toEqual([5]);
  });

  it('survives a corrupt store by quarantining it, not deleting it', async () => {
    const kv = new MemoryKV();
    await kv.set('outbox.v1', '{not json');
    const { ob } = await setup(kv);
    expect(ob.list()).toEqual([]);
    expect([...kv.data.keys()].some((k) => k.startsWith('outbox.v1.corrupt.'))).toBe(true);
  });

  it('a long outage ends in dead-letter after maxAttempts, visible to the technician', async () => {
    const { ob, server, clock } = await setup();
    const dead: string[] = [];
    ob.subscribe((e) => e.type === 'dead' && dead.push(e.reason));
    await ob.enqueue('reading', 'wo-1', reading(5));
    server.modes = Array(10).fill('offline');
    for (let i = 0; i < 10; i++) {
      clock.advance(10 * 60_000);
      await ob.drain(server);
    }
    expect(ob.list()[0].state).toBe('dead');
    expect(dead).toEqual(['network: Network request failed']);
  });
});

describe('429 and the circuit breaker', () => {
  it('Retry-After overrides backoff', async () => {
    const { ob, server, clock } = await setup();
    await ob.enqueue('reading', 'wo-1', reading(5));
    server.modes = ['429'];
    await ob.drain(server);
    expect(ob.list()[0].nextAttemptAt - clock.now()).toBe(20_000);
  });

  it('5 consecutive failing drains open the breaker; it probes after cooldown', async () => {
    const { ob, server, clock } = await setup();
    await ob.enqueue('reading', 'wo-1', reading(5));
    server.modes = Array(5).fill('503');
    for (let i = 0; i < 5; i++) {
      clock.advance(60_000);
      await ob.drain(server);
    }
    expect(ob.stats().breaker).toBe('open');
    clock.advance(60_000);
    // op is due but the breaker holds it: nothing reaches the server
    const callsBefore = server.calls.length;
    expect(ob.breaker.msUntilProbe()).toBe(0);
    await ob.drain(server); // half-open probe goes through and succeeds
    expect(server.calls.length).toBe(callsBefore + 1);
    expect(ob.stats().breaker).toBe('closed');
  });

  it('breaker open: drain is refused without contacting the server', async () => {
    const { ob, server, clock } = await setup();
    await ob.enqueue('reading', 'wo-1', reading(5));
    for (let i = 0; i < 5; i++) ob.breaker.failure();
    clock.advance(1);
    expect((await ob.drain(server)).skippedReason).toBe('breaker_open');
    expect(server.calls).toHaveLength(0);
  });

  it('non-retryable whole-batch errors do not count against the breaker', async () => {
    const { ob, clock } = await setup();
    const bad: SyncTransport = { sendBatch: async () => { throw new HttpError(400, {}); } };
    await ob.enqueue('reading', 'wo-1', reading(1));
    clock.advance(1);
    await ob.drain(bad);
    expect(ob.stats()).toMatchObject({ breaker: 'closed', dead: 1 });
  });
});

describe('session expiry', () => {
  it('stops without burning attempts; ops wait for sign-in', async () => {
    const { ob, server } = await setup();
    await ob.enqueue('reading', 'wo-1', reading(1));
    server.modes = ['session_expired'];
    expect((await ob.drain(server)).skippedReason).toBe('session_expired');
    expect(ob.list()[0]).toMatchObject({ state: 'pending', attempts: 0 });
  });
});

describe('invariant 3: per-order ordering', () => {
  it('a backed-off op holds back later ops for the same order but not other orders', async () => {
    const { ob, server, clock } = await setup();
    const first = await ob.enqueue('order_patch', 'wo-1', { id: 'wo-1', base_version: 1, changes: { status: 'en_route' }, marker: 'm1' });
    await ob.enqueue('order_patch', 'wo-1', { id: 'wo-1', base_version: 2, changes: { status: 'on_site' } });
    await ob.enqueue('reading', 'wo-2', reading(3, 'wo-2'));
    server.perOp.m1 = { op_id: first.op_id, status: 500, body: {} };
    await ob.drain(server);
    delete server.perOp.m1;
    const due = ob.due().map((o) => o.workOrderId);
    expect(due).toEqual([]); // wo-1 #1 backing off, wo-1 #2 blocked behind it; wo-2 already applied
    clock.advance(1000);
    // both may go in one batch now: the server applies them in order and 424s the second if the first fails
    expect(ob.due().map((o) => (o.payload as any).changes?.status)).toEqual(['en_route', 'on_site']);
  });

  it('a dead op blocks its order until discarded', async () => {
    const { ob, server } = await setup();
    const bad = await ob.enqueue('reading', 'wo-1', reading(1, 'wo-1', { marker: 'bad' }));
    await ob.enqueue('reading', 'wo-1', reading(2));
    server.perOp.bad = { op_id: bad.op_id, status: 422, body: { detail: 'reading is lower than the previous reading' } };
    await ob.drain(server);
    expect(ob.list().map((o) => o.state)).toEqual(['dead', 'pending']); // second got 424, not applied
    expect(ob.list()[1].attempts).toBe(0);
    expect(ob.due()).toEqual([]);
    await ob.discard(bad.op_id);
    await ob.drain(server);
    expect(server.readings()).toEqual([2]);
  });

  it('batches are capped', async () => {
    const { ob, server } = await setup();
    for (let i = 0; i < BATCH_SIZE + 7; i++) await ob.enqueue('reading', `wo-${i}`, reading(i, `wo-${i}`));
    await ob.drain(server);
    expect(server.calls[0]).toHaveLength(BATCH_SIZE);
    await ob.drain(server);
    expect(server.calls[1]).toHaveLength(7);
  });

  it('concurrent drains do not double-send', async () => {
    const { ob, server } = await setup();
    await ob.enqueue('reading', 'wo-1', reading(1));
    const [a, b] = await Promise.all([ob.drain(server), ob.drain(server)]);
    expect([a.skippedReason, b.skippedReason]).toContain('busy');
    expect(server.calls).toHaveLength(1);
  });
});

describe('per-op outcomes in one batch', () => {
  it('422 dead-letters, a missing result retries, 201 applies', async () => {
    const { ob } = await setup();
    const a = await ob.enqueue('reading', 'wo-1', reading(1));
    const b = await ob.enqueue('reading', 'wo-2', reading(2, 'wo-2'));
    const c = await ob.enqueue('reading', 'wo-3', reading(3, 'wo-3'));
    const t: SyncTransport = {
      sendBatch: async () => [
        { op_id: a.op_id, status: 201, body: {} },
        { op_id: b.op_id, status: 422, body: { detail: 'bad' } },
      ],
    };
    expect(await ob.drain(t)).toEqual({ sent: 3, applied: 1, retrying: 1, dead: 1 });
    expect(ob.list().find((o) => o.op_id === c.op_id)?.lastError).toBe('missing from server response');
  });

  it('fixing a dead reading gives it a new idempotency key', async () => {
    const { ob, server } = await setup();
    const op = await ob.enqueue('reading', 'wo-1', reading(1, 'wo-1', { marker: 'x' }));
    server.perOp.x = { op_id: op.op_id, status: 422, body: {} };
    await ob.drain(server);
    const oldId = ob.list()[0].op_id;
    await ob.replaceDead(oldId, reading(1.5));
    expect(ob.list()[0].op_id).not.toBe(oldId);
    await ob.drain(server);
    expect(server.readings()).toEqual([1.5]);
  });
});

describe('409 conflicts', () => {
  it('merges against the server record and resends with the new base version', async () => {
    const { ob, server } = await setup();
    const events: any[] = [];
    ob.subscribe((e) => e.type === 'conflict_merged' && events.push(e));
    const base = order();
    const serverNow = order({ version: 4, priority: 'emergency', notes: 'Dog on site' });
    await ob.enqueue('order_patch', 'wo-1', { id: 'wo-1', base_version: 1, changes: { status: 'en_route', notes: 'Gate 4411' }, marker: 'c' }, base);
    server.perOp.c = (p) => ({ op_id: '', status: 409, body: { current: serverNow } });
    // FakeServer fills op_id from the function result; patch it here:
    server.perOp.c = ((p: any) => ({ op_id: ob.list()[0].op_id, status: 409, body: { current: serverNow } })) as any;
    const r1 = await ob.drain(server);
    expect(r1.retrying).toBe(1);
    expect(events[0]).toMatchObject({ dropped: [], serverWins: ['priority'] });
    const retried = ob.list()[0];
    expect(retried.payload).toEqual({ id: 'wo-1', base_version: 4, changes: { status: 'en_route', notes: 'Dog on site\n---\nGate 4411' } });
    await ob.drain(server);
    expect(ob.list()).toHaveLength(0);
  });

  it('a conflict with nothing left to apply resolves without a request', async () => {
    const { ob, server } = await setup();
    await ob.enqueue('order_patch', 'wo-1', { id: 'wo-1', base_version: 1, changes: { status: 'en_route' }, marker: 'c' }, order());
    server.perOp.c = (() => ({ op_id: ob.list()[0].op_id, status: 409, body: { current: order({ version: 2, status: 'en_route' }) } })) as any;
    expect((await ob.drain(server)).applied).toBe(1);
    expect(ob.list()).toHaveLength(0);
  });

  it('409 without a base (or for a reading) is dead-lettered, not looped', async () => {
    const { ob } = await setup();
    const op = await ob.enqueue('order_patch', 'wo-1', { id: 'wo-1', base_version: 1, changes: {} });
    await ob.drain({ sendBatch: async () => [{ op_id: op.op_id, status: 409, body: {} }] });
    expect(ob.list()[0].state).toBe('dead');
  });
});

describe('chaos soak: random failures, every reading lands exactly once', () => {
  it('holds over 300 seeded steps', async () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    const kv = new MemoryKV();
    const clock = new FakeClock();
    let ob = new Outbox(kv, clock, seqBytes(), { baseMs: 100, capMs: 5000, maxAttempts: 1000 }, rand);
    await ob.load();
    const server = new FakeServer();
    const modes: Mode[] = ['ok', 'ok', 'offline', 'timeout', '503', '429', 'drop_after_commit', 'html'];
    const expected: number[] = [];
    for (let step = 0; step < 300; step++) {
      const x = rand();
      if (x < 0.35) {
        const v = step;
        expected.push(v);
        await ob.enqueue('reading', `wo-${step % 7}`, reading(v, `wo-${step % 7}`));
      } else if (x < 0.4) {
        ob = new Outbox(kv, clock, seqBytes(step + 1000), { baseMs: 100, capMs: 5000, maxAttempts: 1000 }, rand); // app restart
        await ob.load();
      } else {
        server.modes = [modes[Math.floor(rand() * modes.length)]];
        await ob.drain(server);
      }
      clock.advance(Math.floor(rand() * 4000));
    }
    server.modes = [];
    for (let i = 0; i < 200 && ob.list().length; i++) {
      clock.advance(60_000);
      await ob.drain(server);
    }
    expect(ob.list()).toHaveLength(0);
    expect([...server.readings()].sort((a, b) => a - b)).toEqual(expected);
  });
});

describe('424 failed dependency', () => {
  it('requeues without spending an attempt', async () => {
    const { ob } = await setup();
    const op = await ob.enqueue('reading', 'wo-1', reading(1));
    await ob.drain({ sendBatch: async () => [{ op_id: op.op_id, status: 424, body: {} }] });
    expect(ob.list()[0]).toMatchObject({ state: 'pending', attempts: 0, nextAttemptAt: 0 });
  });
});
