/** Full-jitter exponential backoff (D4). random() is injectable for deterministic tests. */
export interface BackoffPolicy {
  baseMs: number;
  capMs: number;
  maxAttempts: number;
}

export const DEFAULT_BACKOFF: BackoffPolicy = { baseMs: 1_000, capMs: 5 * 60_000, maxAttempts: 12 };

export function backoffDelay(attempt: number, policy: BackoffPolicy = DEFAULT_BACKOFF, random: () => number = Math.random): number {
  const ceiling = Math.min(policy.capMs, policy.baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.floor(random() * ceiling);
}

/** Retry-After is either delta-seconds or an HTTP date. Returns ms, or null when absent/garbage. */
export function parseRetryAfter(header: string | null | undefined, nowMs: number): number | null {
  if (!header) return null;
  const t = header.trim();
  if (/^\d+$/.test(t)) return Number(t) * 1000;
  // only an HTTP-date (RFC 9110 IMF-fixdate) is a date. Date.parse("-3") is year -3, not "retry now".
  if (!/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(t)) return null;
  const at = Date.parse(t);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - nowMs);
}

/** Retry-After always wins over computed backoff, but is capped so a hostile header cannot park the queue for days. */
export function nextDelay(attempt: number, retryAfterMs: number | null, policy = DEFAULT_BACKOFF, random = Math.random): number {
  if (retryAfterMs !== null) return Math.min(retryAfterMs, policy.capMs * 2);
  return backoffDelay(attempt, policy, random);
}
