import { SessionExpired, TokenManager } from '../auth';
import { canTransition, mergeConflict } from '../conflict';
import { parseDeepLink } from '../deeplink';
import { clearDraft, DRAFT_TTL_MS, loadDraft, saveDraft } from '../drafts';
import { uuid4 } from '../ids';
import { MemoryKV } from '../types';
import { order, seqBytes } from './helpers';

describe('conflict merge', () => {
  const base = order();
  it('keeps technician status when the transition is still legal; reports dispatcher changes', () => {
    const server = order({ version: 3, priority: 'emergency', address: '16 Lake Rd' });
    const m = mergeConflict(base, { status: 'en_route' }, server, canTransition);
    expect(m).toEqual({ changes: { status: 'en_route' }, baseVersion: 3, dropped: [], serverWins: ['address', 'priority'] });
  });

  it('drops a status change that is no longer legal', () => {
    const server = order({ version: 2, status: 'completed' });
    const m = mergeConflict(base, { status: 'on_site' }, server, canTransition);
    expect(m.changes).toEqual({});
    expect(m.dropped).toEqual(['status on_site (order is now completed)']);
  });

  it('skips a status already reached', () => {
    expect(mergeConflict(base, { status: 'en_route' }, order({ version: 2, status: 'en_route' }), canTransition).changes).toEqual({});
  });

  it('never loses note text when both sides edited notes', () => {
    const server = order({ version: 2, notes: 'Call customer first' });
    const m = mergeConflict(base, { notes: 'Gate code 4411' }, server, canTransition);
    expect(m.changes.notes).toBe('Call customer first\n---\nGate code 4411');
  });

  it('does not duplicate server notes already included locally', () => {
    const server = order({ version: 2, notes: 'A' });
    expect(mergeConflict(base, { notes: 'A and B' }, server, canTransition).changes.notes).toBe('A and B');
  });

  it('local edits to dispatcher fields are dropped and reported', () => {
    const m = mergeConflict(base, { address: 'x' } as any, order({ version: 2 }), canTransition);
    expect(m.dropped).toEqual(['address']);
  });
});

describe('single-flight token refresh', () => {
  const tokens = (n: number) => ({ access_token: `a${n}`, refresh_token: `r${n}`, technician: 't' });

  it('five concurrent 401s cause exactly one refresh', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const tm = new TokenManager(new MemoryKV(), async () => {
      calls++;
      await gate;
      return tokens(2);
    });
    await tm.set(tokens(1));
    const all = Promise.all(Array.from({ length: 5 }, () => tm.refresh('a1')));
    release();
    const got = await all;
    expect(calls).toBe(1);
    expect(got.every((t) => t.access_token === 'a2')).toBe(true);
  });

  it('a late 401 carrying an already-replaced token does not refresh again', async () => {
    let calls = 0;
    const tm = new TokenManager(new MemoryKV(), async () => (calls++, tokens(3)));
    await tm.set(tokens(2));
    await tm.refresh('a1'); // stale: a2 is current
    expect(calls).toBe(0);
  });

  it('refresh failure logs out exactly once and throws SessionExpired', async () => {
    const kv = new MemoryKV();
    let logouts = 0;
    const tm = new TokenManager(kv, async () => {
      throw new Error('401');
    });
    tm.onLogout = () => logouts++;
    await tm.set(tokens(1));
    const results = await Promise.allSettled([tm.refresh('a1'), tm.refresh('a1'), tm.refresh('a1')]);
    expect(results.every((r) => r.status === 'rejected' && r.reason instanceof SessionExpired)).toBe(true);
    expect(logouts).toBe(1);
    expect(await kv.get('auth.tokens')).toBeNull();
  });

  it('persists and reloads', async () => {
    const kv = new MemoryKV();
    await new TokenManager(kv, async () => tokens(0)).set(tokens(7));
    const tm = new TokenManager(kv, async () => tokens(0));
    expect((await tm.load())?.access_token).toBe('a7');
  });
});

describe('deep links', () => {
  it.each([
    ['fieldops://order/wo-123', { screen: 'order', orderId: 'wo-123' }],
    ['fieldops://orders/wo-A1-b', { screen: 'order', orderId: 'wo-A1-b' }],
    ['https://fieldops.example.com/orders/wo-9', { screen: 'order', orderId: 'wo-9' }],
    ['https://fieldops.example.com/app/order/wo-9', { screen: 'order', orderId: 'wo-9' }],
    ['fieldops://today', { screen: 'today' }],
    ['fieldops://sync', { screen: 'sync' }],
  ])('%s', (url, route) => expect(parseDeepLink(url)).toEqual(route));

  it.each([
    'https://evil.example.com/orders/wo-1', // wrong host
    'http://fieldops.example.com/orders/wo-1', // not https
    'fieldops://order/../../etc', // traversal
    'fieldops://order/wo-1/extra',
    'fieldops://order/123', // bad id shape
    'fieldops://order/wo-%3Cscript%3E',
    'javascript:alert(1)',
    'not a url',
    'fieldops://today/x',
  ])('rejects %s', (url) => expect(parseDeepLink(url)).toBeNull());
});

describe('drafts', () => {
  it('round-trips, expires, and survives corruption', async () => {
    const kv = new MemoryKV();
    const d = { orderId: 'wo-1', raw: '4790', confirmed: [], reason: '', savedAt: 1000 };
    await saveDraft(kv, d);
    expect(await loadDraft(kv, 'wo-1', 2000)).toEqual(d);
    expect(await loadDraft(kv, 'wo-1', 1000 + DRAFT_TTL_MS + 1)).toBeNull();
    expect(kv.data.size).toBe(0);
    await kv.set('draft.reading.wo-2', '{oops');
    expect(await loadDraft(kv, 'wo-2', 0)).toBeNull();
    await saveDraft(kv, { ...d, orderId: 'wo-3' });
    await clearDraft(kv, 'wo-3');
    expect(await loadDraft(kv, 'wo-3', 0)).toBeNull();
  });
});

describe('uuid4', () => {
  it('sets version and variant bits', () => {
    const id = uuid4(seqBytes());
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
