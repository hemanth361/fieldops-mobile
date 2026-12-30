export class HttpError extends Error {
  constructor(
    public status: number,
    public body: unknown,
    public retryAfterMs: number | null = null,
  ) {
    super(`HTTP ${status}`);
  }
  get retryable(): boolean {
    return this.status === 408 || this.status === 425 || this.status === 429 || this.status >= 500;
  }
}

/** No response at all: offline, DNS, reset, or our own timeout. The request may or may not have been applied. */
export class NetworkError extends Error {
  constructor(
    message: string,
    public timedOut = false,
  ) {
    super(message);
  }
}
