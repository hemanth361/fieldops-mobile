import { type Clock, systemClock } from './types';

export type BreakerState = 'closed' | 'open' | 'half_open';

/**
 * Opens after `threshold` consecutive failures, stays open for `cooldownMs`, then lets ONE probe through
 * (half-open). Probe success closes it; failure re-opens with a doubled cooldown (capped).
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;
  private cooldown: number;
  private probeInFlight = false;
  state: BreakerState = 'closed';

  constructor(
    private threshold = 5,
    private baseCooldownMs = 30_000,
    private maxCooldownMs = 10 * 60_000,
    private clock: Clock = systemClock,
  ) {
    this.cooldown = baseCooldownMs;
  }

  /** May a request go out now? */
  allow(): boolean {
    if (this.state === 'closed') return true;
    if (this.state === 'open' && this.clock.now() - this.openedAt >= this.cooldown) {
      this.state = 'half_open';
    }
    if (this.state === 'half_open' && !this.probeInFlight) {
      this.probeInFlight = true;
      return true;
    }
    return false;
  }

  success(): void {
    this.failures = 0;
    this.probeInFlight = false;
    this.cooldown = this.baseCooldownMs;
    this.state = 'closed';
  }

  failure(): void {
    this.probeInFlight = false;
    if (this.state === 'half_open') {
      this.cooldown = Math.min(this.cooldown * 2, this.maxCooldownMs);
      this.trip();
      return;
    }
    this.failures += 1;
    if (this.failures >= this.threshold) this.trip();
  }

  msUntilProbe(): number {
    return this.state === 'open' ? Math.max(0, this.cooldown - (this.clock.now() - this.openedAt)) : 0;
  }

  private trip() {
    this.state = 'open';
    this.openedAt = this.clock.now();
  }
}
