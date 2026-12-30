import { parseReading, validateReading } from '../validation';
import { meter } from './helpers';

const AT = new Date('2026-12-29T04:00:00Z'); // 30 days after last read -> expected 240 units
const codes = (raw: string, m = meter(), confirmed: string[] = []) =>
  validateReading(raw, m, AT, new Set(confirmed as any)).issues.map((i) => i.code);

describe('parseReading', () => {
  it.each([
    ['4790.5', 4790.5],
    [' 4790,5 ', 4790.5],
    ['4 790.5', 4790.5],
    ['0', 0],
  ])('accepts %p', (raw, v) => expect(parseReading(raw)).toBe(v));
  it.each(['', 'abc', '1.2.3', '4790.', '.5', '1e3', '0x10', '٤٥'])('rejects %p', (raw) => expect(parseReading(raw)).toBeNull());
});

describe('hard errors block submission', () => {
  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['-5', 'negative'],
    ['12a', 'not_a_number'],
    ['4790.55', 'too_many_decimals'],
    ['1000000', 'exceeds_register'],
  ])('%p -> %s', (raw, code) => {
    const r = validateReading(raw, meter(), AT);
    expect(r.issues.map((i) => i.code)).toEqual([code]);
    expect(r.canSubmit).toBe(false);
  });

  it('integer-only meter rejects any decimals', () => {
    expect(codes('4790.0', meter({ decimals: 0, last_reading: 4520 }))).toEqual(['too_many_decimals']);
  });
});

describe('plausibility warnings', () => {
  it('normal reading has no issues and computes consumption', () => {
    const r = validateReading('4790.5', meter(), AT);
    expect(r).toMatchObject({ value: 4790.5, consumption: 270, issues: [], canSubmit: true });
  });

  it('decimal shift: 47905 typed for 4790.5', () => {
    expect(codes('47905')).toEqual(['possible_decimal_shift']);
    expect(validateReading('47905', meter(), AT).issues[0].message).toContain('4790.5');
  });

  it('genuine spike (not a decimal shift) warns high consumption', () => {
    expect(codes('6000')).toEqual(['high_consumption']);
  });

  it('lower than previous, far from the top of the register', () => {
    expect(codes('100')).toEqual(['lower_than_previous']);
  });

  it('rollover near the top of a 6-digit register is recognised, with real usage', () => {
    const m = meter({ last_reading: 999_900 });
    const r = validateReading('139.5', m, AT);
    expect(r.issues.map((i) => i.code)).toEqual(['rollover']);
    expect(r.consumption).toBe(239.5);
  });

  it('a big drop near the top is NOT treated as rollover', () => {
    expect(codes('50000', meter({ last_reading: 999_900 }))).toEqual(['lower_than_previous']);
  });

  it('zero consumption over a week warns; over a day does not', () => {
    expect(codes('4520.5')).toEqual(['zero_consumption']);
    const fresh = meter({ last_read_at: '2026-12-28T04:00:00Z' });
    expect(codes('4520.5', fresh)).toEqual([]);
  });

  it('vacant property (avg use 0) never warns on zero', () => {
    expect(codes('4520.5', meter({ avg_daily_use: 0 }))).toEqual([]);
  });

  it('reading taken minutes after the previous one does not divide by ~zero', () => {
    const m = meter({ last_read_at: '2026-12-29T03:59:00Z' });
    expect(codes('4521.0', m)).toEqual([]);
  });
});

describe('confirmation', () => {
  it('warnings block until each is confirmed', () => {
    expect(validateReading('6000', meter(), AT).canSubmit).toBe(false);
    expect(validateReading('6000', meter(), AT, new Set(['high_consumption'])).canSubmit).toBe(true);
  });

  it('confirming a different warning does not help', () => {
    expect(validateReading('6000', meter(), AT, new Set(['rollover'])).canSubmit).toBe(false);
  });

  it('errors can never be confirmed away', () => {
    expect(validateReading('-1', meter(), AT, new Set(['negative' as any])).canSubmit).toBe(false);
  });
});

describe('property: any in-range increase within expected use is clean', () => {
  it('holds for 500 seeded samples across meter shapes', () => {
    let seed = 42;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let i = 0; i < 500; i++) {
      const digits = 4 + Math.floor(rand() * 5);
      const decimals = Math.floor(rand() * 3);
      const limit = 10 ** digits;
      const avg = 1 + rand() * 20;
      const last = Math.floor(rand() * limit * 0.8);
      const use = Math.floor(rand() * avg * 30 * 2.5); // under 3x expected
      const value = last + use;
      if (value >= limit) continue;
      const m = meter({ digits, decimals, last_reading: last, avg_daily_use: avg });
      const r = validateReading(String(value), m, AT);
      const unexpected = r.issues.filter((x) => !(x.code === 'zero_consumption' && use === 0));
      expect({ digits, last, value, issues: unexpected }).toEqual({ digits, last, value, issues: [] });
    }
  });
});
