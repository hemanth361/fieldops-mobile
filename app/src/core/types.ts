export type MeterType = 'electric' | 'gas' | 'water';
export type OrderStatus = 'assigned' | 'en_route' | 'on_site' | 'completed' | 'unable_to_complete';

export interface Meter {
  serial: string;
  type: MeterType;
  digits: number;
  decimals: number;
  last_reading: number;
  last_read_at: string;
  avg_daily_use: number;
}

export interface WorkOrder {
  id: string;
  version: number;
  technician: string;
  type: 'read' | 'install' | 'replace' | 'inspect';
  status: OrderStatus;
  priority: 'low' | 'normal' | 'high' | 'emergency';
  address: string;
  scheduled_for: string;
  meter: Meter;
  notes: string;
  updated_at: string;
}

export interface Clock {
  now(): number; // epoch ms
}

export const systemClock: Clock = { now: () => Date.now() };

/** Key-value persistence. AsyncStorage in the app, an in-memory map in tests. */
export interface KV {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export class MemoryKV implements KV {
  data = new Map<string, string>();
  async get(k: string) {
    return this.data.has(k) ? (this.data.get(k) as string) : null;
  }
  async set(k: string, v: string) {
    this.data.set(k, v);
  }
  async remove(k: string) {
    this.data.delete(k);
  }
}
