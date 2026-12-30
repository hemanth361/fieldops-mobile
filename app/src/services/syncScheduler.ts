import type { DrainReport, Outbox, SyncTransport } from '../core/outbox';

export interface Connectivity {
  isOnline(): boolean;
  onChange(fn: (online: boolean) => void): () => void;
}

/**
 * When to drain: on reconnect, on app foreground, after every enqueue, and on a timer while ops are pending.
 * The timer is the safety net; the triggers are what make sync feel instant when signal returns.
 */
export class SyncScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsub: (() => void) | null = null;
  last: DrainReport | null = null;

  constructor(
    private outbox: Outbox,
    private transport: SyncTransport,
    private net: Connectivity,
    private intervalMs = 30_000,
  ) {}

  start() {
    this.unsub = this.net.onChange((online) => online && void this.kick());
    this.schedule();
  }

  stop() {
    this.unsub?.();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async kick(): Promise<DrainReport | null> {
    if (!this.net.isOnline()) return null;
    let report: DrainReport;
    // drain repeatedly while full batches go through (catch-up after a long offline day)
    do {
      report = await this.outbox.drain(this.transport);
      this.last = report;
    } while (report.applied > 0 && report.sent === 50);
    this.schedule();
    return report;
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    if (!this.outbox.stats().pending) return;
    this.timer = setTimeout(() => void this.kick(), this.intervalMs);
  }
}
