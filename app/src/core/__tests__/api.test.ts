import { ApiClient } from '../api';
import { SessionExpired } from '../auth';
import { HttpError, NetworkError } from '../errors';

type Handler = (url: string, init: RequestInit) => Promise<Response> | Response;

function res(status: number, body: unknown, headers: Record<string, string> = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(text, { status, headers });
}

function client(handler: Handler, timeoutMs = 1000) {
  const seen: { url: string; init: RequestInit }[] = [];
  const api = new ApiClient({
    baseUrl: 'http://api',
    timeoutMs,
    fetch: async (url, init) => {
      seen.push({ url, init });
      return handler(url, init);
    },
  });
  return { api, seen };
}

const TOKENS = { access_token: 'a1', refresh_token: 'r1', technician: 't' };

it('login stores tokens and sends bearer on later requests', async () => {
  const { api, seen } = client((url) => (url.endsWith('/auth/login') ? res(200, TOKENS) : res(200, { orders: [] })));
  await api.login('t', 'p');
  await api.request('GET', '/work-orders');
  expect((seen[1].init.headers as any).Authorization).toBe('Bearer a1');
  expect((seen[0].init.headers as any).Authorization).toBeUndefined();
});

it('401 -> refresh once -> retry succeeds with the new token', async () => {
  let n = 0;
  const { api, seen } = client((url, init) => {
    if (url.endsWith('/auth/refresh')) return res(200, { ...TOKENS, access_token: 'a2', refresh_token: 'r2' });
    n++;
    return (init.headers as any).Authorization === 'Bearer a2' ? res(200, { ok: n }) : res(401, { detail: 'expired' });
  });
  await api.tokens.set(TOKENS);
  expect(await api.request('GET', '/work-orders')).toEqual({ ok: 2 });
  expect(seen.map((s) => s.url.replace('http://api', ''))).toEqual(['/work-orders', '/auth/refresh', '/work-orders']);
});

it('refresh rejected -> SessionExpired and tokens cleared', async () => {
  const { api } = client((url) => res(401, { detail: 'no' }));
  await api.tokens.set(TOKENS);
  await expect(api.request('GET', '/work-orders')).rejects.toBeInstanceOf(SessionExpired);
  expect(api.tokens.access).toBeNull();
});

it('maps HTTP errors with Retry-After', async () => {
  const { api } = client(() => res(429, { detail: 'slow' }, { 'Retry-After': '7' }));
  const e: any = await api.request('GET', '/x').catch((x: any) => x);
  expect(e).toBeInstanceOf(HttpError);
  expect([e.status, e.retryAfterMs, e.retryable]).toEqual([429, 7000, true]);
});

it('captive portal HTML with 200 is an error, never success', async () => {
  const { api } = client(() => res(200, '<html>Login to Airport WiFi</html>'));
  const e: any = await api.request('GET', '/x').catch((x: any) => x);
  expect(e).toBeInstanceOf(HttpError);
  expect(e.status).toBe(502);
});

it('network failure and timeout become NetworkError', async () => {
  const offline = client(() => Promise.reject(new TypeError('Network request failed')));
  await expect(offline.api.request('GET', '/x')).rejects.toMatchObject({ timedOut: false });
  const slow = client((_u, init) => new Promise((_r, rej) => init.signal!.addEventListener('abort', () => rej(new Error('aborted')))), 20);
  const e: any = await slow.api.request('GET', '/x').catch((x: any) => x);
  expect(e).toBeInstanceOf(NetworkError);
  expect(e.timedOut).toBe(true);
});

it('4xx is not retryable, 5xx/408/425 are', () => {
  expect([400, 404, 409, 422].map((s) => new HttpError(s, null).retryable)).toEqual([false, false, false, false]);
  expect([408, 425, 500, 503].map((s) => new HttpError(s, null).retryable)).toEqual([true, true, true, true]);
});

it('empty body (204) is fine', async () => {
  const { api } = client(() => new Response(null, { status: 204 }));
  expect(await api.request('DELETE', '/x')).toBeNull();
});

describe('binary photo upload through the transport', () => {
  it('sends raw bytes with the declared type, the op id as idempotency key and a long timeout', async () => {
    const { ApiClient } = await import('../api');
    const { apiTransport, PHOTO_UPLOAD_TIMEOUT_MS } = await import('../outbox');
    const seen: { url: string; init: RequestInit }[] = [];
    const fetchFn = async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ photo_id: 'ph_1' }), { status: 201 });
    };
    const api = new ApiClient({ baseUrl: 'http://api', fetch: fetchFn });
    await api.tokens.set({ access_token: 'a', refresh_token: 'r', technician: 't' });
    const bytes = new Uint8Array([0xff, 0xd8, 0xff]);
    const tr = apiTransport((m, p, b, h, t) => api.request(m, p, b, h, t), async () => bytes);
    const res = await tr.uploadPhoto!({ op_id: 'op-photo-1', payload: { uri: 'file:///p.jpg', mime: 'image/jpeg' } });
    expect(res.photo_id).toBe('ph_1');
    const h = seen[0].init.headers as Record<string, string>;
    expect(seen[0].url).toBe('http://api/photos');
    expect(h['Content-Type']).toBe('image/jpeg');
    expect(h['Idempotency-Key']).toBe('op-photo-1');
    expect(seen[0].init.body).toBe(bytes); // not JSON.stringify'd
    expect(PHOTO_UPLOAD_TIMEOUT_MS).toBeGreaterThan(10 * 60_000);
  });

  it('without a file reader the transport has no uploadPhoto', async () => {
    const { apiTransport } = await import('../outbox');
    expect(apiTransport(async () => ({}) as any).uploadPhoto).toBeUndefined();
  });
});
