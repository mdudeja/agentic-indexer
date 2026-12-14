/** An HTTP error reply from a model API. */
export class HttpError extends Error {
  override name = 'HttpError'
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** Raised for a configuration that cannot work (missing key); the job stops before any call. */
export class ProviderConfigError extends Error {
  override name = 'ProviderConfigError'
}

export type RetryOptions = {
  /** Retries after the first attempt. */
  retries?: number
  /** First backoff; doubles per attempt (with jitter) unless the server sends `Retry-After`. */
  baseDelayMs?: number
  maxDelayMs?: number
  /** Called before each wait, so a long `Retry-After` is visible instead of looking hung. */
  onRetry?: (retry: {
    reason: string
    delayMs: number
    attempt: number
  }) => void
}

const DEFAULT_RETRY = {
  retries: 4,
  baseDelayMs: 1000,
  maxDelayMs: 30_000,
}

type Retry = typeof DEFAULT_RETRY & Pick<RetryOptions, 'onRetry'>

/** Rate limits, timeouts and server errors are worth retrying; other client errors are not. */
function retryable(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500
}

/**
 * POSTs JSON and returns the parsed reply. Network errors, 408/409/429 and 5xx are retried
 * with exponential backoff, waiting as long as `Retry-After` asks when the server sends it;
 * any other error status throws an `HttpError` at once.
 */
export async function postJson<T>(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  options: RetryOptions = {},
): Promise<T> {
  const retry: Retry = { ...DEFAULT_RETRY, ...options }
  for (let attempt = 0; ; attempt++) {
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })
    } catch (error) {
      if (attempt >= retry.retries) throw error
      await wait(
        retry,
        attempt,
        (error as Error).message,
        backoff(attempt, retry),
      )
      continue
    }
    if (response.ok) return (await response.json()) as T
    const text = (await response.text()).slice(0, 300)
    const error = new HttpError(
      response.status,
      `${new URL(url).host} returned ${response.status}: ${text}`,
    )
    if (!retryable(response.status) || attempt >= retry.retries) throw error
    await wait(
      retry,
      attempt,
      `${new URL(url).host} returned ${response.status}`,
      retryAfterMs(response.headers.get('retry-after')) ??
        backoff(attempt, retry),
    )
  }
}

function wait(
  retry: Retry,
  attempt: number,
  reason: string,
  delayMs: number,
): Promise<void> {
  retry.onRetry?.({ reason, delayMs, attempt: attempt + 1 })
  return delay(delayMs)
}

function backoff(attempt: number, retry: Retry): number {
  const exponential = retry.baseDelayMs * 2 ** attempt
  return Math.min(retry.maxDelayMs, exponential * (0.5 + Math.random() / 2))
}

/** `Retry-After` as seconds or an HTTP date, in milliseconds; null when absent or unreadable. */
export function retryAfterMs(
  header: string | null,
  now = Date.now(),
): number | null {
  if (!header) return null
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(header)
  return Number.isNaN(date) ? null : Math.max(0, date - now)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * The API key for an endpoint: the value of `envName`. It is required only for the API's own
 * cloud endpoint; a custom `base_url` (Ollama, a local server, a proxy) may run without one.
 */
export function apiKeyFor(
  envName: string,
  baseUrl: string,
  officialUrl: string,
  env: Record<string, string | undefined>,
): string | null {
  const key = env[envName]
  if (key) return key
  if (trimSlash(baseUrl) === trimSlash(officialUrl))
    throw new ProviderConfigError(`${envName} is not set`)
  return null
}

export function trimSlash(url: string): string {
  return url.replace(/\/+$/, '')
}
