import type { StoredPhoto } from './photos';
import type { KV } from './types';

/** Unsent form input survives the app being backgrounded, killed by the OS, or the phone rebooting. */
export interface ReadingDraft {
  orderId: string;
  raw: string;
  confirmed: string[];
  reason: string;
  photo?: StoredPhoto; // already copied into app storage, so it survives the cache being cleared
  savedAt: number;
}

const key = (orderId: string) => `draft.reading.${orderId}`;
export const DRAFT_TTL_MS = 3 * 86_400_000; // stale drafts are worse than none: readings must be same-visit

export async function saveDraft(kv: KV, d: ReadingDraft) {
  await kv.set(key(d.orderId), JSON.stringify(d));
}

export async function loadDraft(kv: KV, orderId: string, now: number): Promise<ReadingDraft | null> {
  const raw = await kv.get(key(orderId));
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as ReadingDraft;
    if (now - d.savedAt > DRAFT_TTL_MS) {
      await kv.remove(key(orderId));
      return null;
    }
    return d;
  } catch {
    await kv.remove(key(orderId));
    return null;
  }
}

export async function clearDraft(kv: KV, orderId: string) {
  await kv.remove(key(orderId));
}
