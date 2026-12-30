import type { ApiClient } from '../core/api';
import type { Op, Outbox } from '../core/outbox';
import type { KV, WorkOrder } from '../core/types';

/**
 * Work-order cache with optimistic overlay: what the screen shows = last server copy + pending outbox ops.
 * The technician never sees their own change "disappear" because sync has not happened yet.
 */
export class OrderRepository {
  private orders: WorkOrder[] = [];
  private listeners = new Set<() => void>();
  lastFetchedAt: number | null = null;

  constructor(
    private api: ApiClient,
    private outbox: Outbox,
    private kv: KV,
  ) {
    outbox.subscribe((e) => {
      if (e.type === 'applied' && e.op.kind === 'order_patch' && e.body?.id) this.upsert(e.body as WorkOrder);
      if (e.type === 'conflict_merged' && e.op.base) this.upsert(e.op.base);
      this.notify();
    });
  }

  async loadCache(): Promise<void> {
    const raw = await this.kv.get('orders.cache');
    if (raw) this.orders = JSON.parse(raw);
    this.notify();
  }

  async refresh(now: number): Promise<void> {
    const { orders } = await this.api.request<{ orders: WorkOrder[] }>('GET', '/work-orders');
    this.orders = orders;
    this.lastFetchedAt = now;
    await this.kv.set('orders.cache', JSON.stringify(orders));
    this.notify();
  }

  list(): WorkOrder[] {
    return this.orders.map((o) => overlay(o, this.outbox.list()));
  }

  get(id: string): WorkOrder | undefined {
    const o = this.orders.find((x) => x.id === id);
    return o && overlay(o, this.outbox.list());
  }

  /** Raw server copy: the base for conflict merges. */
  serverCopy(id: string): WorkOrder | undefined {
    return this.orders.find((x) => x.id === id);
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private upsert(o: WorkOrder) {
    const i = this.orders.findIndex((x) => x.id === o.id);
    if (i >= 0) this.orders[i] = o;
    else this.orders.push(o);
    void this.kv.set('orders.cache', JSON.stringify(this.orders));
  }

  private notify() {
    for (const fn of this.listeners) fn();
  }
}

export function overlay(o: WorkOrder, ops: readonly Op[]): WorkOrder {
  let out = o;
  for (const op of ops) {
    if (op.workOrderId !== o.id || op.state === 'dead') continue;
    if (op.kind === 'order_patch') out = { ...out, ...((op.payload.changes as Partial<WorkOrder>) ?? {}) };
    if (op.kind === 'reading') {
      const p = op.payload as { value: number; read_at: string };
      out = { ...out, meter: { ...out.meter, last_reading: p.value, last_read_at: p.read_at } };
    }
  }
  return out;
}
