import { DRAFT_TTL_MS } from './drafts';
import type { Op } from './outbox';

/**
 * Photo evidence (D11). The camera writes to a cache directory the OS may purge at any time, so a picked photo is
 * copied into app storage first, then queued as its own outbox op. The reading that uses it carries
 * `photo_id: "local:<photo op_id>"` until the upload succeeds, when the outbox rewrites it to the server id.
 */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const PHOTO_TYPES = ['image/jpeg', 'image/png'] as const;
export const LOCAL_PREFIX = 'local:';

export interface StoredPhoto {
  uri: string;
  bytes: number;
  mime: string;
}

/** File access, injectable: expo-file-system in the app, a Map in tests. */
export interface PhotoFiles {
  /** Copy a camera/cache URI into durable app storage. */
  persist(srcUri: string): Promise<StoredPhoto>;
  /** Body to upload. In the app this is a Blob backed by the file, never a base64 string in the JS heap. */
  body(uri: string): Promise<Blob | Uint8Array>;
  remove(uri: string): Promise<void>;
  list(): Promise<{ uri: string; modifiedAt: number }[]>;
}

export function validatePhoto(p: Pick<StoredPhoto, 'bytes' | 'mime'>): string | null {
  if (!(PHOTO_TYPES as readonly string[]).includes(p.mime)) return `Photo format ${p.mime || 'unknown'} is not supported. Retake the photo.`;
  if (p.bytes <= 0) return 'The photo file is empty. Retake the photo.';
  if (p.bytes > MAX_PHOTO_BYTES) return `The photo is ${(p.bytes / 1048576).toFixed(1)} MB; the limit is 5 MB. Retake it at lower quality.`;
  return null;
}

export function mimeFromUri(uri: string): string {
  const ext = uri.split('?')[0].split('.').pop()?.toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'heic' || ext === 'heif') return 'image/heic';
  return '';
}

/** What the camera button gets back. "denied" with canAskAgain=false means only Settings can fix it. */
export type PickResult = { status: 'ok'; uri: string } | { status: 'cancelled' } | { status: 'denied'; canAskAgain: boolean };
export type PickPhoto = () => Promise<PickResult>;

export const localRef = (photoOpId: string) => LOCAL_PREFIX + photoOpId;

/**
 * Delete photo files nothing needs any more: not referenced by a queued photo op and too old to belong to a
 * live draft (drafts expire after DRAFT_TTL_MS, so a younger unreferenced file may still be a draft's photo).
 */
export async function sweepOrphans(files: PhotoFiles, ops: readonly Op[], now: number): Promise<string[]> {
  const referenced = new Set(ops.filter((o) => o.kind === 'photo').map((o) => String(o.payload.uri)));
  const removed: string[] = [];
  for (const f of await files.list()) {
    if (referenced.has(f.uri) || now - f.modifiedAt < DRAFT_TTL_MS) continue;
    await files.remove(f.uri);
    removed.push(f.uri);
  }
  return removed;
}
