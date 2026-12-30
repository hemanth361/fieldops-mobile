import { DEFAULT_BACKOFF, type BackoffPolicy, nextDelay } from './backoff';
import { CircuitBreaker } from './circuitBreaker';
import { canTransition, mergeConflict } from './conflict';
import { SessionExpired } from './auth';
import { HttpError, NetworkError } from './errors';
import { uuid4 } from './ids';
import { LOCAL_PREFIX } from './photos';
import type { Clock, KV, WorkOrder } from './types';

/**
 * Offline outbox (D2). Writes are appended here first and the UI updates optimistically; a drain sends due ops
 * in batches to POST /sync. Invariants (all covered by tests):
 *  1. An op is never lost: it leaves the outbox only on a 2xx, a resolved conflict, or by moving to `dead`.
 *  2. An op is never applied twice: its op_id is the server's idempotency key and survives restarts and retries.
 *  3. Ops for the same work order are applied in the order they were made; one blocked op holds back later ones.
 *  4. A crash between "sent" and "acknowledged" is safe: in-flight ops return to pending on load and are resent.
 *  5. A reading never reaches the server with a "local:" photo reference: photo ops upload first, then the
 *     references are rewritten; a photo that fails holds back the rest of that order's ops.
 */
export type OpKind = 'reading' | 'order_patch' | 'photo';
export type OpState = 'pending' | 'inflight' | 'dead';

export interface Op {
  op_id: string;
  kind: OpKind;
  workOrderId: string;
  payload: Record<string, unknown>;
  base?: WorkOrder; // record the edit was based on, for conflict merges
  createdAt: number;
  attempts: number;
  nextAttemptAt: number;
  state: OpState;
  lastError?: string;
}

export interface OpResult {
  op_id: string;
  status: number;
  body: any;
}

export interface SyncTransport {
  sendBatch(ops: Pick<Op, 'op_id' | 'kind' | 'payload'>[]): Promise<OpResult[]>;
  /** Binary upload of one photo op; resolves with the server photo_id. Throws HttpError/NetworkError. */
  uploadPhoto?(op: Pick<Op, 'op_id' | 'payload'>): Promise<{ photo_id: string }>;
}

export type OutboxEvent =
  | { type: 'applied'; op: Op; body: any }
  | { type: 'conflict_merged'; op: Op; dropped: string[]; serverWins: string[] }
  | { type: 'dead'; op: Op; reason: string }
  | { type: 'discarded'; op: Op }
  | { type: 'changed' };

export interface DrainReport {
  sent: number;
  applied: number;
  retrying: number;
  dead: number;
  skippedReason?: 'empty' | 'breaker_open' | 'busy' | 'session_expired' | 'nothing_due';
}

const KEY = 'outbox.v1';
export const BATCH_SIZE = 50;
const NON_RETRYABLE = new Set([400, 403, 404, 410, 422]);

export class Outbox {
  private ops: Op[] = [];
  private draining = false;
  private listeners = new Set<(e: OutboxEvent) => void>();
  readonly breaker: CircuitBreaker;

  constructor(
    private kv: KV,
    private clock: Clock,
    private randomBytes: (n: number) => Uint8Array,
    private policy: BackoffPolicy = DEFAULT_BACKOFF,
    private random: () => number = Math.random,
    breaker?: CircuitBreaker,
  ) {
    this.breaker = breaker ?? new CircuitBreaker(5, 30_000, 10 * 60_000, clock);
  }

  async load(): Promise<void> {
    const raw = await this.kv.get(KEY);
    let parsed: Op[] = [];
    if (raw) {
      try {
        parsed = JSON.parse(raw) as Op[];
      } catch {
        // never throw away the user's work silently: keep the corrupt blob for support, start clean
        await this.kv.set(`${KEY}.corrupt.${this.clock.now()}`, raw);
      }
    }
    this.ops = parsed.map((o) => (o.state === 'inflight' ? { ...o, state: 'pending' as const, nextAttemptAt: 0 } : o));
    await this.persist();
  }

  subscribe(fn: (e: OutboxEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async enqueue(kind: OpKind, workOrderId: string, payload: Record<string, unknown>, base?: WorkOrder): Promise<Op> {
    const op: Op = {
      op_id: uuid4(this.randomBytes),
      kind,
      workOrderId,
      payload,
      base,
      createdAt: this.clock.now(),
      attempts: 0,
      nextAttemptAt: 0,
      state: 'pending',
    };
    this.ops.push(op);
    await this.persist();
    this.emit({ type: 'changed' }); // optimistic UI must update now, not at the next sync
    return op;
  }

  list(): readonly Op[] {
    return this.ops;
  }

  stats() {
    const pending = this.ops.filter((o) => o.state !== 'dead');
    return {
      pending: pending.length,
      dead: this.ops.length - pending.length,
      oldestPendingMs: pending.length ? this.clock.now() - Math.min(...pending.map((o) => o.createdAt)) : 0,
      breaker: this.breaker.state,
    };
  }

  /** Ops that are due, FIFO, never jumping ahead of an earlier undelivered op for the same work order. */
  due(): Op[] {
    const blocked = new Set<string>();
    const out: Op[] = [];
    const now = this.clock.now();
    for (const op of this.ops) {
      if (op.state === 'dead') {
        blocked.add(op.workOrderId); // later edits to that order wait until the technician fixes or discards it
        continue;
      }
      if (blocked.has(op.workOrderId)) continue;
      if (op.state === 'pending' && op.nextAttemptAt <= now) {
        out.push(op);
        if (out.length === BATCH_SIZE) break;
      } else {
        blocked.add(op.workOrderId);
      }
    }
    return out;
  }

  /** How long until something can be sent (null: nothing can, e.g. all blocked behind a dead op). */
  nextDueInMs(): number | null {
    const seen = new Set<string>();
    let at: number | null = null;
    for (const op of this.ops) {
      if (seen.has(op.workOrderId)) continue; // only the first undelivered op of an order can go out
      seen.add(op.workOrderId);
      if (op.state === 'pending') at = Math.min(at ?? Infinity, op.nextAttemptAt);
    }
    return at === null ? null : Math.max(at - this.clock.now(), this.breaker.msUntilProbe(), 0);
  }

  async drain(transport: SyncTransport): Promise<DrainReport> {
    const report: DrainReport = { sent: 0, applied: 0, retrying: 0, dead: 0 };
    if (this.draining) return { ...report, skippedReason: 'busy' };
    if (!this.ops.some((o) => o.state !== 'dead')) return { ...report, skippedReason: 'empty' };
    const batch = this.due();
    if (!batch.length) return { ...report, skippedReason: 'nothing_due' };
    if (!this.breaker.allow()) return { ...report, skippedReason: 'breaker_open' };

    this.draining = true;
    try {
      for (const op of batch) op.state = 'inflight';
      await this.persist(); // invariant 4: inflight is on disk before the request leaves
      report.sent = batch.length;
      const rest = await this.uploadPhotos(batch, transport, report);
      if (rest === 'stop') return { ...report, sent: 0, skippedReason: 'session_expired' };
      if (!rest.length) return report;
      let results: OpResult[];
      try {
        results = await transport.sendBatch(rest.map(({ op_id, kind, payload }) => ({ op_id, kind, payload })));
      } catch (e) {
        if (e instanceof SessionExpired) {
          for (const op of rest) op.state = 'pending';
          return { ...report, sent: 0, skippedReason: 'session_expired' };
        }
        const retryable = e instanceof NetworkError || (e instanceof HttpError && e.retryable);
        if (retryable) this.breaker.failure();
        const retryAfter = e instanceof HttpError ? e.retryAfterMs : null;
        for (const op of rest) this.retryOrDie(op, describe(e), retryAfter, report, !retryable);
        return report;
      }
      this.breaker.success();
      const byId = new Map(results.map((r) => [r.op_id, r]));
      for (const op of rest) {
        const r = byId.get(op.op_id);
        if (!r) this.retryOrDie(op, 'missing from server response', null, report);
        else this.applyResult(op, r, report);
      }
      return report;
    } finally {
      this.draining = false;
      await this.persist();
      this.emit({ type: 'changed' });
    }
  }

  /** Technician chose to discard a dead op from the Sync screen. Discarding a photo keeps its reading, without it. */
  async discard(opId: string): Promise<void> {
    const op = this.ops.find((o) => o.op_id === opId);
    if (!op) return;
    this.ops = this.ops.filter((o) => o !== op);
    if (op.kind === 'photo') this.rewritePhotoRef(op.op_id, null);
    await this.persist();
    this.emit({ type: 'discarded', op });
    this.emit({ type: 'changed' });
  }

  /** Technician tapped "retry" on a dead op: same body, so the same idempotency key is correct and safe. */
  async retry(opId: string): Promise<void> {
    const op = this.ops.find((o) => o.op_id === opId && o.state === 'dead');
    if (!op) return;
    Object.assign(op, { state: 'pending', attempts: 0, nextAttemptAt: 0, lastError: undefined });
    await this.persist();
    this.emit({ type: 'changed' });
  }

  /** Technician edited a dead op (e.g. corrected a reading): new payload means a new idempotency key. */
  async replaceDead(opId: string, payload: Record<string, unknown>): Promise<void> {
    const op = this.ops.find((o) => o.op_id === opId && o.state === 'dead');
    if (!op) return;
    const newId = uuid4(this.randomBytes);
    // a retaken photo gets a new key; readings pointing at the old local ref must follow it
    if (op.kind === 'photo') this.rewritePhotoRef(op.op_id, LOCAL_PREFIX + newId);
    Object.assign(op, { payload, op_id: newId, state: 'pending', attempts: 0, nextAttemptAt: 0, lastError: undefined });
    await this.persist();
    this.emit({ type: 'changed' });
  }

  /**
   * Upload the batch's photo ops one at a time, before anything that may reference them. Returns the non-photo
   * ops still to send, or 'stop' when the session expired. A failed photo sends its order's later ops back to
   * pending without spending an attempt (they were never tried), like a 424 from the server.
   */
  private async uploadPhotos(batch: Op[], transport: SyncTransport, report: DrainReport): Promise<Op[] | 'stop'> {
    const held = new Set<string>();
    const rest: Op[] = [];
    for (const op of batch) {
      if (held.has(op.workOrderId)) {
        op.state = 'pending';
        report.retrying += 1;
        continue;
      }
      if (op.kind !== 'photo') {
        rest.push(op);
        continue;
      }
      if (!transport.uploadPhoto) {
        this.retryOrDie(op, 'this build cannot upload photos', null, report, true);
        held.add(op.workOrderId);
        continue;
      }
      try {
        const { photo_id } = await transport.uploadPhoto({ op_id: op.op_id, payload: op.payload });
        this.breaker.success();
        this.remove(op);
        this.rewritePhotoRef(op.op_id, photo_id);
        report.applied += 1;
        this.emit({ type: 'applied', op, body: { photo_id } });
        await this.persist(); // the rewrite must be on disk before the reading is sent
      } catch (e) {
        if (e instanceof SessionExpired) {
          for (const o of batch) if (o.state === 'inflight') o.state = 'pending';
          return 'stop';
        }
        const retryable = e instanceof NetworkError || (e instanceof HttpError && e.retryable);
        if (retryable) this.breaker.failure();
        this.retryOrDie(op, describe(e), e instanceof HttpError ? e.retryAfterMs : null, report, !retryable);
        held.add(op.workOrderId);
      }
    }
    return rest;
  }

  private rewritePhotoRef(photoOpId: string, photoId: string | null) {
    const ref = LOCAL_PREFIX + photoOpId;
    for (const o of this.ops) {
      if (o.kind === 'reading' && o.payload.photo_id === ref) o.payload = { ...o.payload, photo_id: photoId };
    }
  }

  private applyResult(op: Op, r: OpResult, report: DrainReport) {
    if (r.status >= 200 && r.status < 300) {
      this.remove(op);
      report.applied += 1;
      this.emit({ type: 'applied', op, body: r.body });
      return;
    }
    if (r.status === 424) {
      // an earlier op for the same order failed in this batch; the server did not try this one
      op.state = 'pending';
      report.retrying += 1;
      return;
    }
    if (r.status === 409 && op.kind === 'order_patch' && op.base && r.body?.current) {
      const server = r.body.current as WorkOrder;
      const local = (op.payload.changes ?? {}) as Partial<WorkOrder>;
      const m = mergeConflict(op.base, local, server, canTransition);
      this.emit({ type: 'conflict_merged', op, dropped: m.dropped, serverWins: m.serverWins });
      if (!Object.keys(m.changes).length) {
        this.remove(op);
        report.applied += 1;
        return;
      }
      // changed body -> new idempotency key; retry immediately on the next drain
      Object.assign(op, {
        op_id: uuid4(this.randomBytes),
        payload: { id: op.workOrderId, base_version: m.baseVersion, changes: m.changes },
        base: server,
        state: 'pending',
        nextAttemptAt: 0,
      });
      report.retrying += 1;
      return;
    }
    const nonRetryable = NON_RETRYABLE.has(r.status) || r.status === 409;
    this.retryOrDie(op, `HTTP ${r.status}: ${r.body?.detail ?? ''}`.trim(), null, report, nonRetryable);
  }

  private retryOrDie(op: Op, reason: string, retryAfterMs: number | null, report: DrainReport, fatal = false) {
    op.attempts += 1;
    op.lastError = reason;
    if (fatal || op.attempts >= this.policy.maxAttempts) {
      op.state = 'dead';
      report.dead += 1;
      this.emit({ type: 'dead', op, reason });
      return;
    }
    op.state = 'pending';
    op.nextAttemptAt = this.clock.now() + nextDelay(op.attempts, retryAfterMs, this.policy, this.random);
    report.retrying += 1;
  }

  private remove(op: Op) {
    this.ops = this.ops.filter((o) => o !== op);
  }

  private emit(e: OutboxEvent) {
    for (const fn of this.listeners) fn(e);
  }

  private persist() {
    return this.kv.set(KEY, JSON.stringify(this.ops));
  }
}

function describe(e: unknown): string {
  if (e instanceof HttpError) return `HTTP ${e.status}`;
  if (e instanceof NetworkError) return e.timedOut ? 'timeout' : `network: ${e.message}`;
  return String(e);
}

type Requester = <T>(m: string, p: string, b?: unknown, h?: Record<string, string>, timeoutMs?: number) => Promise<T>;

/** 5 MB over a 2G link (~50 kbit/s) takes ~14 minutes; a JSON-sized 15 s timeout would fail every upload there. */
export const PHOTO_UPLOAD_TIMEOUT_MS = 15 * 60_000;

export function apiTransport(request: Requester, photoBody?: (uri: string) => Promise<Blob | Uint8Array>): SyncTransport {
  return {
    sendBatch: async (ops) => (await request<{ results: OpResult[] }>('POST', '/sync', { ops })).results,
    uploadPhoto: photoBody
      ? async (op) => {
          const p = op.payload as { uri: string; mime: string };
          const binary = await photoBody(p.uri);
          return request<{ photo_id: string }>('POST', '/photos', { binary, contentType: p.mime }, { 'Idempotency-Key': op.op_id }, PHOTO_UPLOAD_TIMEOUT_MS);
        }
      : undefined,
  };
}
