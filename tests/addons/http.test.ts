import { describe, expect, test } from 'bun:test'
import {
  apiKeyFor,
  HttpError,
  postJson,
  ProviderConfigError,
  retryAfterMs,
} from 'src/addons/http'

/** A server answering from a script of statuses, then 200; records attempt times. */
function scripted(statuses: number[], headers: Record<string, string> = {}) {
  const attempts: number[] = []
  const server = Bun.serve({
    port: 0,
    fetch: () => {
      attempts.push(Date.now())
      const status = statuses.shift()
      if (status === undefined) return Response.json({ ok: true })
      return new Response('busy', { status, headers })
    },
  })
  return { server, attempts }
}

const FAST = { baseDelayMs: 1, maxDelayMs: 5 }

describe('postJson', () => {
  test('retries rate limits and server errors, then succeeds', async () => {
    const { server, attempts } = scripted([429, 503, 500])
    try {
      expect(await postJson(server.url.href, {}, {}, FAST)).toEqual({
        ok: true,
      })
      expect(attempts).toHaveLength(4)
    } finally {
      server.stop(true)
    }
  })

  test('waits as long as Retry-After asks, and says so first', async () => {
    const { server, attempts } = scripted([429], { 'retry-after': '0.2' })
    const retries: unknown[] = []
    try {
      await postJson(
        server.url.href,
        {},
        {},
        {
          ...FAST,
          onRetry: (retry) => retries.push(retry),
        },
      )
      expect(attempts[1]! - attempts[0]!).toBeGreaterThanOrEqual(190)
      expect(retries).toEqual([
        { reason: `${server.url.host} returned 429`, delayMs: 200, attempt: 1 },
      ])
    } finally {
      server.stop(true)
    }
  })

  test('other client errors and exhausted retries throw an HttpError with the status', async () => {
    const bad = scripted([401])
    const busy = scripted([503, 503, 503])
    try {
      const unauthorised = postJson(bad.server.url.href, {}, {}, FAST)
      await expect(unauthorised).rejects.toBeInstanceOf(HttpError)
      await expect(unauthorised).rejects.toMatchObject({ status: 401 })
      expect(bad.attempts).toHaveLength(1)
      await expect(
        postJson(busy.server.url.href, {}, {}, { ...FAST, retries: 2 }),
      ).rejects.toMatchObject({ status: 503 })
      expect(busy.attempts).toHaveLength(3)
    } finally {
      bad.server.stop(true)
      busy.server.stop(true)
    }
  })
})

describe('helpers', () => {
  test('Retry-After is read as seconds or an HTTP date', () => {
    expect(retryAfterMs('2')).toBe(2000)
    expect(retryAfterMs('Thu, 01 Jan 1970 00:00:10 GMT', 4000)).toBe(6000)
    expect(retryAfterMs('soon')).toBeNull()
    expect(retryAfterMs(null)).toBeNull()
  })

  test('a key is required only for the official endpoint', () => {
    const official = 'https://api.openai.com/v1'
    expect(apiKeyFor('K', official, official, { K: 'x' })).toBe('x')
    expect(() => apiKeyFor('K', `${official}/`, official, {})).toThrow(
      ProviderConfigError,
    )
    expect(apiKeyFor('K', 'http://localhost:1234/v1', official, {})).toBeNull()
  })
})
