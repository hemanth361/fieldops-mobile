import { render } from '@testing-library/react-native';
import React from 'react';
import type { Fetch } from '../../core/api';
import type { PhotoFiles, StoredPhoto } from '../../core/photos';
import { MemoryKV, type WorkOrder } from '../../core/types';
import { createServices, type Services } from '../../services/AppServices';
import type { Connectivity } from '../../services/syncScheduler';
import { ServicesProvider } from '../AppContext';

export const NOW = Date.parse('2026-12-29T04:00:00Z');

export const order = (over: Partial<WorkOrder> = {}): WorkOrder => ({
  id: 'wo-1',
  version: 1,
  technician: 'tech.asha',
  type: 'read',
  status: 'on_site',
  priority: 'normal',
  address: '14 Lake Rd',
  scheduled_for: '2026-12-29T09:00:00+05:30',
  meter: { serial: 'LG-E-000123', type: 'electric', digits: 6, decimals: 1, last_reading: 4520.5, last_read_at: '2026-11-29T04:00:00Z', avg_daily_use: 8 },
  notes: '',
  updated_at: '',
  ...over,
});

export class FakeNet implements Connectivity {
  online = true;
  private fns = new Set<(o: boolean) => void>();
  isOnline = () => this.online;
  onChange = (fn: (o: boolean) => void) => (this.fns.add(fn), () => void this.fns.delete(fn));
  set(o: boolean) {
    this.online = o;
    this.fns.forEach((f) => f(o));
  }
}

/** A tiny in-process backend: enough of the real API for screens to work end to end. */
export class FakeBackend {
  orders: WorkOrder[] = [order()];
  readings: any[] = [];
  requests: string[] = [];
  failNext: number[] = [];
  password = 'pw';
  photos: { key: string; type: string; bytes: number }[] = [];

  fetch: Fetch = async (url, init) => {
    const path = url.replace('http://api', '');
    const method = init.method ?? 'GET';
    this.requests.push(`${method} ${path}`);
    const forced = this.failNext.shift();
    if (forced) return json(forced, { detail: 'forced' });
    if (path === '/photos') {
      const h = init.headers as Record<string, string>;
      const bytes = (init.body as Uint8Array).length;
      this.photos.push({ key: h['Idempotency-Key'], type: h['Content-Type'], bytes });
      return json(201, { photo_id: `ph_${this.photos.length}`, bytes });
    }
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (path === '/auth/login') {
      return body.password === this.password ? json(200, { access_token: 'a', refresh_token: 'r', technician: body.username }) : json(401, { detail: 'bad' });
    }
    if (path === '/work-orders') return json(200, { orders: this.orders, server_time: '' });
    if (path === '/sync') {
      const results = body.ops.map((op: any) => {
        if (op.kind === 'reading') this.readings.push(op.payload);
        else {
          const o = this.orders.find((x) => x.id === op.payload.id)!;
          Object.assign(o, op.payload.changes, { version: o.version + 1 });
          return { op_id: op.op_id, status: 200, body: { ...o } };
        }
        return { op_id: op.op_id, status: 201, body: {} };
      });
      return json(200, { results });
    }
    return json(404, { detail: 'no route' });
  };
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** In-memory photo storage. `next` sets what the next persisted file looks like (size, extension). */
export class MemPhotoFiles implements PhotoFiles {
  files = new Map<string, StoredPhoto>();
  next: Partial<StoredPhoto> = {};
  private n = 0;
  async persist(src: string) {
    const p: StoredPhoto = { uri: `file:///docs/photos/${++this.n}.jpg`, bytes: 120_000, mime: 'image/jpeg', ...this.next };
    this.files.set(p.uri, p);
    return p;
  }
  async body(uri: string) {
    return new Uint8Array(this.files.get(uri)?.bytes ?? 0);
  }
  async remove(uri: string) {
    this.files.delete(uri);
  }
  async list() {
    return [...this.files.keys()].map((uri) => ({ uri, modifiedAt: NOW }));
  }
}

export async function makeServices(opts: { signedIn?: boolean; backend?: FakeBackend; net?: FakeNet; photos?: PhotoFiles } = {}) {
  const backend = opts.backend ?? new FakeBackend();
  const net = opts.net ?? new FakeNet();
  const kv = new MemoryKV();
  let n = 0;
  const services = createServices({
    baseUrl: 'http://api',
    kv,
    net,
    fetch: backend.fetch,
    clock: { now: () => NOW },
    randomBytes: (k) => Uint8Array.from({ length: k }, (_, i) => (i === 0 ? ++n : i)),
    syncIntervalMs: 60_000_000,
    photos: opts.photos,
  });
  if (opts.signedIn !== false) await services.api.tokens.set({ access_token: 'a', refresh_token: 'r', technician: 'tech.asha' });
  await services.outbox.load();
  return { services, backend, net, kv };
}

export function renderWith(services: Services, ui: React.ReactElement) {
  return render(<ServicesProvider services={services}>{ui}</ServicesProvider>);
}
