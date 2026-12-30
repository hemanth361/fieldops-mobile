import type { Meter } from './types';

/**
 * Reading validation. Hard errors block submission. Warnings require the technician to confirm with a reason
 * (the reason travels to the server as override_reason). Rules come from field experience:
 *  - decimal shift: 45205 typed for 4520.5 is the most common keying error
 *  - rollover: a 6-digit register wraps 999999 -> 000000; a lower reading near the top is legitimate
 *  - spike / drop vs expected consumption since the last read
 */
export type Issue =
  | { kind: 'error'; code: 'empty' | 'not_a_number' | 'negative' | 'too_many_decimals' | 'exceeds_register'; message: string }
  | {
      kind: 'warning';
      code: 'lower_than_previous' | 'possible_decimal_shift' | 'high_consumption' | 'zero_consumption' | 'rollover';
      message: string;
    };

export interface ValidationResult {
  value: number | null;
  consumption: number | null;
  issues: Issue[];
  canSubmit: boolean; // no errors and every warning confirmed
}

const DAY_MS = 86_400_000;
export const SPIKE_FACTOR = 3; // > 3x expected use is a warning
export const ROLLOVER_WINDOW = 0.1; // previous reading within top 10% of the register

export function parseReading(raw: string): number | null {
  const t = raw.trim().replace(/\s/g, '');
  if (!/^\d+([.,]\d+)?$/.test(t)) return null;
  return Number(t.replace(',', '.')); // field devices often have a comma decimal keyboard
}

export function validateReading(
  raw: string,
  meter: Meter,
  readAt: Date,
  confirmed: ReadonlySet<Issue['code']> = new Set(),
): ValidationResult {
  const issues: Issue[] = [];
  const err = (code: Extract<Issue, { kind: 'error' }>['code'], message: string): ValidationResult => ({
    value: null,
    consumption: null,
    issues: [{ kind: 'error', code, message }],
    canSubmit: false,
  });

  if (!raw.trim()) return err('empty', 'Enter the reading shown on the meter.');
  if (/^-/.test(raw.trim())) return err('negative', 'Readings cannot be negative.');
  const value = parseReading(raw);
  if (value === null) return err('not_a_number', 'Use digits only, with an optional decimal point.');

  const decimalsTyped = (raw.trim().replace(',', '.').split('.')[1] ?? '').length;
  if (decimalsTyped > meter.decimals) {
    return err('too_many_decimals', `This meter shows ${meter.decimals} decimal place(s).`);
  }
  const limit = 10 ** meter.digits;
  if (value >= limit) return err('exceeds_register', `This meter has ${meter.digits} dials; maximum is ${limit - 10 ** -meter.decimals}.`);

  const days = Math.max((readAt.getTime() - Date.parse(meter.last_read_at)) / DAY_MS, 0.04); // >= 1 hour
  const expected = meter.avg_daily_use * days;
  let consumption = value - meter.last_reading;

  if (consumption < 0) {
    const nearTop = meter.last_reading >= limit * (1 - ROLLOVER_WINDOW);
    const wrapped = value + limit - meter.last_reading;
    if (nearTop && wrapped <= Math.max(expected * SPIKE_FACTOR, limit * 0.01)) {
      consumption = wrapped;
      issues.push({ kind: 'warning', code: 'rollover', message: `Register rolled over. Usage ${round(wrapped, meter.decimals)}.` });
    } else {
      issues.push({
        kind: 'warning',
        code: 'lower_than_previous',
        message: `Lower than the last reading (${meter.last_reading}). Meter replaced or misread?`,
      });
    }
  }

  // decimal shift: value / 10^k lands close to the expected reading
  for (let k = 1; k <= 3 && consumption > 0; k++) {
    const shifted = value / 10 ** k;
    const shiftedUse = shifted - meter.last_reading;
    if (shiftedUse >= 0 && expected > 0 && shiftedUse <= expected * SPIKE_FACTOR && consumption > expected * SPIKE_FACTOR * 10) {
      issues.push({
        kind: 'warning',
        code: 'possible_decimal_shift',
        message: `Did you mean ${round(shifted, meter.decimals)}? Check the decimal point.`,
      });
      break;
    }
  }

  if (consumption > 0 && expected > 0 && consumption > expected * SPIKE_FACTOR && !issues.some((i) => i.code === 'possible_decimal_shift')) {
    issues.push({
      kind: 'warning',
      code: 'high_consumption',
      message: `Usage ${round(consumption, meter.decimals)} is over ${SPIKE_FACTOR}x the expected ${round(expected, meter.decimals)}.`,
    });
  }
  if (consumption === 0 && days >= 7 && meter.avg_daily_use > 0) {
    issues.push({ kind: 'warning', code: 'zero_consumption', message: 'No usage for a week or more. Is the meter stuck or the site vacant?' });
  }

  const canSubmit = issues.every((i) => i.kind === 'warning' && confirmed.has(i.code));
  return { value, consumption: round(consumption, meter.decimals), issues, canSubmit };
}

function round(n: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}
