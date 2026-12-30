import { DRAFT_TTL_MS } from '../drafts';
import { HttpError, NetworkError } from '../errors';
import { SessionExpired } from '../auth';
import { type OpResult, Outbox, type SyncTransport } from '../outbox';
import { localRef, MAX_PHOTO_BYTES, mimeFromUri, type PhotoFiles, sweepOrphans, validatePhoto } from '../photos';
import { MemoryKV } from '../types';
import { FakeClock, seqBytes } from './helpers';

type UploadMode = 'ok' | 'offline' | '503' | '413' | '415' | 'drop_after_commit' | 'session_expired';

/** Server with the backend's photo semantics: content-addressed ids, idempotent by key. */
class PhotoServer implements SyncTransport {
  photos = new Map<string, string>(); // op_id -> photo_id
  readings: any[] = [];
  uploadModes: UploadMode[] = [];
  uploads: string[] = [];
  batches: any[][] = [];

  async uploadPhoto(op: { op_id: string; payload: any }) {
    this.uploads.push(op.op_id);
    const mode = this.uploadModes.shift() ?? 'ok';
    if (mode === 'offline') throw new NetworkError('Network request failed');
    if (mode === '503') throw new HttpError(503, { detail: 'down' });
    if (mode === '413') throw new HttpError(413, { detail: 'too big' });
    if (mode === '415') throw new HttpError(415, { detail: 'bytes do not match' });
    if (mode === 'session_expired') throw new SessionExpired();
    const id = `ph_${String(op.payload.uri).replace(/\W/g, '')}`;
    this.photos.set(op.op_id, id);
    if (mode === 'drop_after_commit') throw new NetworkError('connection reset');
    return { photo_id: id };
  }

  async sendBatch(ops: { op_id: string; kind: string; payload: any }[]): Promise<OpResult[]> {
    this.batches.push(ops);
    return ops.map((o) => {
      const pid = o.payload.photo_id;
      if (typeof pid === 'string' && !(pid.startsWith('ph_') && [...this.photos.values()].includes(pid))) {
        return { op_id: o.op_id, status: 422, body: { detail: `unknown photo_id ${pid}` } };
      }
      if (o.kind === 'reading' && !this.readings.some((r) => r.op_id === o.op_id)) this.readings.push({ op_id: o.op_id, ...o.payload });
      return { op_id: o.op_id, status: 201, body: {} };
    });
  }
}

const POLICY = { baseMs: 1000, capMs: 60_000, maxAttempts: 5 };

async function setup(kv = new MemoryKV(), clock = new FakeClock()) {
  const ob = new Outbox(kv, clock, seqBytes(), POLICY, () => 0.5);
  await ob.load();
  return { ob, kv, clock, server: new PhotoServer() };
}

async function readingWithPhoto(ob: Outbox, wo = 'wo-1', uri = `file:///photos/${wo}.jpg`) {
  const photo = await ob.enqueue('photo', wo, { uri, mime: 'image/jpeg', bytes: 1000 });
  const reading = await ob.enqueue('reading', wo, { work_order_id: wo, value: 4790.5, read_at: 'x', photo_id: localRef(photo.op_id) });
  return { photo, reading };
}

describe('validatePhoto', () => {
  it.each([
    [{ bytes: 1000, mime: 'image/jpeg' }, null],
    [{ bytes: 1000, mime: 'image/png' }, null],
    [{ bytes: MAX_PHOTO_BYTES, mime: 'image/jpeg' }, null],
    [{ bytes: MAX_PHOTO_BYTES + 1, mime: 'image/jpeg' }, /limit is 5 MB/],
    [{ bytes: 0, mime: 'image/jpeg' }, /empty/],
    [{ bytes: 1000, mime: 'image/heic' }, /not supported/],
    [{ bytes: 1000, mime: '' }, /unknown/],
  ])('%o', (p, expected) => {
    const r = validatePhoto(p);
    if (expected === null) expect(r).toBeNull();
    else expect(r).toMatch(expected as RegExp);
  });

  it('infers type from the file name, ignoring query strings', () => {
    expect(mimeFromUri('file:///a/IMG_1.JPG')).toBe('image/jpeg');
    expect(mimeFromUri('file:///a/b.png?x=1')).toBe('image/png');
    expect(mimeFromUri('file:///a/b.HEIC')).toBe('image/heic');
    expect(mimeFromUri('content://media/42')).toBe('');
  });
});

describe('photo ops in the outbox', () => {
  it('uploads the photo first and rewrites the local reference before the reading is sent', async () => {
    const { ob, server } = await setup();
    await readingWithPhoto(ob);
    const r = await ob.drain(server);
    expect(r.applied).toBe(2);
    expect(server.batches).toHaveLength(1);
    expect(server.batches[0].map((o) => o.kind)).toEqual(['reading']); // photo never goes through /sync
    expect(server.readings[0].photo_id).toMatch(/^ph_/);
    expect(ob.list()).toHaveLength(0);
  });

  it('never sends a reading with a local: reference, whatever fails', async () => {
    const { ob, server, clock } = await setup();
    await readingWithPhoto(ob);
    server.uploadModes = ['offline', '503', 'offline'];
    for (let i = 0; i < 6; i++) {
      await ob.drain(server);
      clock.advance(120_000);
    }
    for (const b of server.batches) for (const op of b) expect(String(op.payload.photo_id)).not.toMatch(/^local:/);
    expect(server.readings).toHaveLength(1);
  });

  it('a failed upload holds back the order without spending the reading\'s attempts; other orders proceed', async () => {
    const { ob, server } = await setup();
    const { reading } = await readingWithPhoto(ob, 'wo-1');
    await ob.enqueue('reading', 'wo-2', { work_order_id: 'wo-2', value: 10, read_at: 'x', photo_id: null });
    server.uploadModes = ['503'];
    const r = await ob.drain(server);
    expect(r.applied).toBe(1); // wo-2
    const held = ob.list().find((o) => o.op_id === reading.op_id)!;
    expect(held.state).toBe('pending');
    expect(held.attempts).toBe(0);
    expect(ob.list().find((o) => o.kind === 'photo')!.attempts).toBe(1);
  });

  it('413/415 are fatal: the photo goes to dead letters and blocks its reading until discarded', async () => {
    const { ob, server } = await setup();
    const { photo, reading } = await readingWithPhoto(ob);
    server.uploadModes = ['413'];
    const events: string[] = [];
    ob.subscribe((e) => events.push(e.type));
    const r = await ob.drain(server);
    expect(r.dead).toBe(1);
    expect(ob.due()).toHaveLength(0); // reading blocked behind the dead photo
    await ob.discard(photo.op_id);
    expect(events).toContain('discarded');
    expect(ob.list().find((o) => o.op_id === reading.op_id)!.payload.photo_id).toBeNull();
    await ob.drain(server);
    expect(server.readings).toEqual([expect.objectContaining({ photo_id: null, value: 4790.5 })]);
  });

  it('upload committed but response lost: the retry gets the same photo_id (no duplicate evidence)', async () => {
    const { ob, server, clock } = await setup();
    const { photo } = await readingWithPhoto(ob);
    server.uploadModes = ['drop_after_commit'];
    await ob.drain(server);
    clock.advance(120_000);
    await ob.drain(server);
    expect(server.uploads).toEqual([photo.op_id, photo.op_id]); // same idempotency key both times
    expect(new Set(server.photos.values()).size).toBe(1);
    expect(server.readings).toHaveLength(1);
  });

  it('crash after upload, before the rewrite reached disk: restart re-uploads with the same key and converges', async () => {
    const kv = new MemoryKV();
    const clock = new FakeClock();
    const a = await setup(kv, clock);
    await readingWithPhoto(a.ob);
    const snapshot = await kv.get('outbox.v1'); // state on disk while the upload is in flight
    await a.ob.drain(a.server);
    await kv.set('outbox.v1', snapshot!); // simulate: process killed before persisting the result
    const b = new Outbox(kv, clock, seqBytes(), POLICY, () => 0.5);
    await b.load();
    await b.drain(a.server);
    expect(a.server.readings).toHaveLength(1);
    expect(b.list()).toHaveLength(0);
  });

  it('session expiry during upload stops the drain without spending attempts', async () => {
    const { ob, server } = await setup();
    await readingWithPhoto(ob);
    server.uploadModes = ['session_expired'];
    const r = await ob.drain(server);
    expect(r.skippedReason).toBe('session_expired');
    expect(ob.list().every((o) => o.state === 'pending' && o.attempts === 0)).toBe(true);
  });

  it('retaking a dead photo (new key) keeps its reading pointing at it', async () => {
    const { ob, server } = await setup();
    const { photo, reading } = await readingWithPhoto(ob);
    server.uploadModes = ['415'];
    await ob.drain(server);
    const oldId = photo.op_id; // ops are mutated in place: capture the id, not the object
    await ob.replaceDead(oldId, { uri: 'file:///photos/retake.jpg', mime: 'image/jpeg', bytes: 900 });
    const retaken = ob.list().find((o) => o.kind === 'photo')!;
    expect(retaken.op_id).not.toBe(oldId);
    expect(ob.list().find((o) => o.op_id === reading.op_id)!.payload.photo_id).toBe(localRef(retaken.op_id));
    await ob.drain(server);
    expect(server.readings[0].photo_id).toBe('ph_filephotosretakejpg');
  });

  it('retry keeps the op id (same body, same idempotency key)', async () => {
    const { ob, server } = await setup();
    const { photo } = await readingWithPhoto(ob);
    server.uploadModes = ['413'];
    await ob.drain(server);
    await ob.retry(photo.op_id);
    expect(ob.list()[0]).toMatchObject({ op_id: photo.op_id, state: 'pending', attempts: 0 });
    await ob.retry('nope'); // unknown id is a no-op
  });

  it('a transport without photo support dead-letters photos instead of looping', async () => {
    const { ob } = await setup();
    await readingWithPhoto(ob);
    const r = await ob.drain({ sendBatch: async () => [] });
    expect(r.dead).toBe(1);
    expect(ob.list().find((o) => o.kind === 'photo')!.lastError).toMatch(/cannot upload photos/);
  });

  it('soak: 40 readings with photos over flaky uploads, every reading lands once with a server photo id', async () => {
    const { ob, server, clock } = await setup();
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const modes: UploadMode[] = ['ok', 'ok', 'offline', '503', 'drop_after_commit'];
    for (let i = 0; i < 40; i++) {
      await readingWithPhoto(ob, `wo-${i % 7}`, `file:///photos/p${i}.jpg`);
      server.uploadModes = Array.from({ length: 3 }, () => modes[Math.floor(rnd() * modes.length)]);
      await ob.drain(server);
      clock.advance(90_000);
    }
    // invariant 1 during the storm: every reading is on the server or still queued, never vanished
    const queued = ob.list().filter((o) => o.kind === 'reading').length;
    expect(server.readings.length + queued).toBe(40);
    // the technician taps retry on whatever died, then signal comes back
    for (let i = 0; i < 200 && ob.list().length; i++) {
      for (const d of ob.list().filter((o) => o.state === 'dead')) await ob.retry(d.op_id);
      server.uploadModes = [];
      await ob.drain(server);
      clock.advance(90_000);
    }
    expect(ob.list()).toHaveLength(0);
    expect(server.readings).toHaveLength(40);
    expect(server.readings.every((r) => /^ph_/.test(r.photo_id))).toBe(true);
  });
});

describe('sweepOrphans', () => {
  class MemFiles implements PhotoFiles {
    files = new Map<string, number>();
    async persist(src: string) {
      return { uri: src, bytes: 1, mime: 'image/jpeg' };
    }
    async body() {
      return new Uint8Array([1]);
    }
    async remove(uri: string) {
      this.files.delete(uri);
    }
    async list() {
      return [...this.files].map(([uri, modifiedAt]) => ({ uri, modifiedAt }));
    }
  }

  it('keeps queued photos and possible draft photos, deletes old unreferenced files', async () => {
    const { ob, clock } = await setup();
    const files = new MemFiles();
    const now = clock.now();
    files.files.set('file:///photos/queued.jpg', now - 10 * DRAFT_TTL_MS);
    files.files.set('file:///photos/draft.jpg', now - 1000);
    files.files.set('file:///photos/orphan.jpg', now - DRAFT_TTL_MS - 1);
    await ob.enqueue('photo', 'wo-1', { uri: 'file:///photos/queued.jpg', mime: 'image/jpeg', bytes: 1 });
    const removed = await sweepOrphans(files, ob.list(), now);
    expect(removed).toEqual(['file:///photos/orphan.jpg']);
    expect([...files.files.keys()].sort()).toEqual(['file:///photos/draft.jpg', 'file:///photos/queued.jpg']);
  });
});
