import { ApiClient, type Fetch } from '../core/api';
import { TokenManager } from '../core/auth';
import { apiTransport, Outbox } from '../core/outbox';
import { type PhotoFiles, sweepOrphans } from '../core/photos';
import { type Clock, type KV, systemClock } from '../core/types';
import { OrderRepository } from './repository';
import { type Connectivity, SyncScheduler } from './syncScheduler';

export interface Services {
  api: ApiClient;
  outbox: Outbox;
  orders: OrderRepository;
  sync: SyncScheduler;
  net: Connectivity;
  kv: KV;
  clock: Clock;
  photos?: PhotoFiles;
}

export interface ServiceDeps {
  baseUrl: string;
  kv: KV;
  net: Connectivity;
  clock?: Clock;
  fetch?: Fetch;
  /** Required on purpose: a default that used Node's `crypto` passed every Jest test and threw on every phone (D13). */
  randomBytes: (n: number) => Uint8Array;
  syncIntervalMs?: number;
  photos?: PhotoFiles;
}

/** Composition root. Screens get everything through context, so component tests inject fakes here. */
export function createServices(d: ServiceDeps): Services {
  const clock = d.clock ?? systemClock;
  let api!: ApiClient;
  const tokens = new TokenManager(d.kv, (rt) => api.refreshCall(rt));
  api = new ApiClient({ baseUrl: d.baseUrl, fetch: d.fetch, clock }, tokens);
  const outbox = new Outbox(d.kv, clock, d.randomBytes);
  const orders = new OrderRepository(api, outbox, d.kv);
  const photos = d.photos;
  const transport = apiTransport((m, p, b, h, t) => api.request(m, p, b, h, t), photos && ((uri) => photos.body(uri)));
  const sync = new SyncScheduler(outbox, transport, d.net, d.syncIntervalMs);
  if (photos) {
    // the file is only needed until the server has it, or until the technician gives up on it
    outbox.subscribe((e) => {
      if ((e.type === 'applied' || e.type === 'discarded') && e.op.kind === 'photo') void photos.remove(String(e.op.payload.uri)).catch(() => undefined);
    });
  }
  return { api, outbox, orders, sync, net: d.net, kv: d.kv, clock, photos };
}

export async function boot(s: Services): Promise<{ signedIn: boolean }> {
  const [t] = await Promise.all([s.api.tokens.load(), s.outbox.load(), s.orders.loadCache()]);
  if (s.photos) await sweepOrphans(s.photos, s.outbox.list(), s.clock.now()).catch(() => []); // never block boot on cleanup
  s.sync.start();
  return { signedIn: t !== null };
}
