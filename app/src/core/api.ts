import { type Tokens, TokenManager } from './auth';
import { parseRetryAfter } from './backoff';
import { HttpError, NetworkError } from './errors';
import { type Clock, systemClock } from './types';

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** A request body that is sent as-is (photo bytes), not JSON-encoded. */
export interface Binary {
  binary: Blob | Uint8Array;
  contentType: string;
}

const isBinary = (b: unknown): b is Binary => typeof b === 'object' && b !== null && 'binary' in b && 'contentType' in b;

export interface ApiOptions {
  baseUrl: string;
  fetch?: Fetch;
  timeoutMs?: number;
  clock?: Clock;
}

/**
 * Thin HTTP client: per-request timeout, bearer auth, one transparent retry after a single-flight refresh on 401.
 * Everything else (retries, backoff, breaker) belongs to the caller: the outbox for writes, the screen for reads.
 */
export class ApiClient {
  readonly tokens: TokenManager;
  private fetchFn: Fetch;
  private timeoutMs: number;
  private clock: Clock;

  constructor(
    private opts: ApiOptions,
    tokens?: TokenManager,
  ) {
    this.fetchFn = opts.fetch ?? ((u, i) => fetch(u, i));
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.clock = opts.clock ?? systemClock;
    this.tokens = tokens ?? new TokenManager(memoryless(), (rt) => this.refreshCall(rt));
  }

  async login(username: string, password: string): Promise<Tokens> {
    const t = await this.raw<Tokens>('POST', '/auth/login', { username, password }, {}, false);
    await this.tokens.set(t);
    return t;
  }

  refreshCall(refreshToken: string): Promise<Tokens> {
    return this.raw<Tokens>('POST', '/auth/refresh', { refresh_token: refreshToken }, {}, false);
  }

  async request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, timeoutMs?: number): Promise<T> {
    const used = this.tokens.access;
    try {
      return await this.raw<T>(method, path, body, headers, true, timeoutMs);
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 401) throw e;
      await this.tokens.refresh(used); // throws SessionExpired after logging out
      return this.raw<T>(method, path, body, headers, true, timeoutMs);
    }
  }

  private async raw<T>(method: string, path: string, body: unknown, headers: Record<string, string>, auth: boolean, timeoutMs = this.timeoutMs): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const h: Record<string, string> = { Accept: 'application/json', ...headers };
    if (isBinary(body)) h['Content-Type'] = body.contentType;
    else if (body !== undefined) h['Content-Type'] = 'application/json';
    if (auth && this.tokens.access) h.Authorization = `Bearer ${this.tokens.access}`;
    let res: Response;
    try {
      res = await this.fetchFn(this.opts.baseUrl + path, {
        method,
        headers: h,
        body: body === undefined ? undefined : isBinary(body) ? (body.binary as BodyInit) : JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (e) {
      const timedOut = ctrl.signal.aborted;
      throw new NetworkError(timedOut ? `timed out after ${timeoutMs} ms` : String((e as Error)?.message ?? e), timedOut);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        // proxies and captive portals return HTML with 200: never treat that as success
        throw new HttpError(res.ok ? 502 : res.status, { detail: 'non-JSON response', snippet: text.slice(0, 120) });
      }
    }
    if (!res.ok) throw new HttpError(res.status, data, parseRetryAfter(res.headers.get('Retry-After'), this.clock.now()));
    return data as T;
  }
}

function memoryless() {
  const m = new Map<string, string>();
  return {
    get: async (k: string) => m.get(k) ?? null,
    set: async (k: string, v: string) => void m.set(k, v),
    remove: async (k: string) => void m.delete(k),
  };
}
