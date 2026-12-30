import { backoffDelay, nextDelay, parseRetryAfter } from '../backoff';
import { CircuitBreaker } from '../circuitBreaker';
import { FakeClock } from './helpers';

const P = { baseMs: 1000, capMs: 60_000, maxAttempts: 10 };

describe('full-jitter backoff', () => {
  it('ceiling doubles and caps', () => {
    const max = (a: number) => backoffDelay(a, P, () => 0.999999);
    expect([1, 2, 3, 4, 7, 20].map(max)).toEqual([999, 1999, 3999, 7999, 59_999, 59_999]);
  });
  it('is spread across [0, ceiling)', () => {
    const vals = Array.from({ length: 1000 }, () => backoffDelay(5, P));
    expect(Math.min(...vals)).toBeLessThan(2000);
    expect(Math.max(...vals)).toBeGreaterThan(14_000);
    expect(new Set(vals).size).toBeGreaterThan(900); // jitter: a fleet does not retry in lockstep
  });
});

describe('Retry-After', () => {
  const now = Date.parse('2026-12-29T04:00:00Z');
  it.each([
    ['5', 5000],
    [' 0 ', 0],
    ['Tue, 29 Dec 2026 04:00:30 GMT', 30_000],
    ['Tue, 29 Dec 2026 03:00:00 GMT', 0], // in the past
  ])('%p -> %p ms', (h, ms) => expect(parseRetryAfter(h, now)).toBe(ms));
  it.each([null, undefined, '', 'soon', '-3'])('%p -> null', (h) => expect(parseRetryAfter(h as any, now)).toBeNull());
  it('wins over backoff but is capped', () => {
    expect(nextDelay(1, 7000, P, () => 0.5)).toBe(7000);
    expect(nextDelay(1, 10 * 86_400_000, P)).toBe(120_000);
    expect(nextDelay(3, null, P, () => 0.5)).toBe(2000);
  });
});

describe('circuit breaker', () => {
  it('opens after threshold, probes once after cooldown, closes on success', () => {
    const c = new FakeClock();
    const b = new CircuitBreaker(3, 10_000, 60_000, c);
    b.failure();
    b.failure();
    expect(b.allow()).toBe(true);
    b.failure();
    expect(b.state).toBe('open');
    expect(b.allow()).toBe(false);
    c.advance(9_999);
    expect(b.allow()).toBe(false);
    c.advance(1);
    expect(b.allow()).toBe(true); // the probe
    expect(b.state).toBe('half_open');
    expect(b.allow()).toBe(false); // only one probe at a time
    b.success();
    expect(b.state).toBe('closed');
    expect(b.allow()).toBe(true);
  });

  it('failed probe re-opens with doubled cooldown, capped', () => {
    const c = new FakeClock();
    const b = new CircuitBreaker(1, 10_000, 25_000, c);
    b.failure();
    for (const expected of [20_000, 25_000, 25_000]) {
      c.advance(b.msUntilProbe());
      expect(b.allow()).toBe(true);
      b.failure();
      expect(b.msUntilProbe()).toBe(expected);
    }
  });

  it('success resets the failure count', () => {
    const b = new CircuitBreaker(3, 1000, 1000, new FakeClock());
    b.failure();
    b.failure();
    b.success();
    b.failure();
    b.failure();
    expect(b.state).toBe('closed');
  });
});
