import type { KV } from './types';

export interface Tokens {
  access_token: string;
  refresh_token: string;
  technician: string;
}

export class SessionExpired extends Error {
  constructor() {
    super('session expired, sign in again');
  }
}

/**
 * Single-flight refresh (D5): N concurrent 401s trigger exactly one /auth/refresh. Refresh tokens are single
 * use on the server, so two parallel refreshes would make the second fail and log the user out mid-sync.
 */
export class TokenManager {
  private tokens: Tokens | null = null;
  private inflight: Promise<Tokens> | null = null;
  onLogout: () => void = () => {};

  constructor(
    private kv: KV,
    private refreshCall: (refreshToken: string) => Promise<Tokens>,
  ) {}

  async load(): Promise<Tokens | null> {
    const raw = await this.kv.get('auth.tokens');
    this.tokens = raw ? (JSON.parse(raw) as Tokens) : null;
    return this.tokens;
  }

  async set(t: Tokens): Promise<void> {
    this.tokens = t;
    await this.kv.set('auth.tokens', JSON.stringify(t));
  }

  get access(): string | null {
    return this.tokens?.access_token ?? null;
  }

  /** Called on 401. `staleAccess` is the token the failed request used. */
  async refresh(staleAccess: string | null): Promise<Tokens> {
    if (this.tokens && staleAccess !== this.tokens.access_token) return this.tokens; // someone already refreshed
    if (!this.inflight) {
      const rt = this.tokens?.refresh_token;
      this.inflight = (async () => {
        try {
          if (!rt) throw new SessionExpired();
          const t = await this.refreshCall(rt);
          await this.set(t);
          return t;
        } catch (e) {
          await this.logout();
          throw e instanceof SessionExpired ? e : new SessionExpired();
        } finally {
          this.inflight = null;
        }
      })();
    }
    return this.inflight;
  }

  async logout(): Promise<void> {
    const had = this.tokens !== null;
    this.tokens = null;
    await this.kv.remove('auth.tokens');
    if (had) this.onLogout();
  }
}
