import { describe, expect, test } from 'bun:test'
import type { ProgressEvent } from 'src/addons/progress'
import {
  createProgressPrinter,
  formatDuration,
  progressLine,
} from 'src/cli/progress'

function capture(isTTY: boolean) {
  const chunks: string[] = []
  let clock = 0
  const print = createProgressPrinter(
    { isTTY, write: (text: string) => chunks.push(text) },
    () => clock,
  )
  return {
    chunks,
    print,
    tick: (ms: number) => {
      clock += ms
    },
  }
}

const steps = (total: number): ProgressEvent[] =>
  Array.from({ length: total }, (_, i) => ({
    job: 'summaries',
    kind: 'step',
    done: i + 1,
    total,
    failed: 0,
  }))

describe('progress printer', () => {
  test('piped output gets a start line, a line per 10% and the end', () => {
    const { chunks, print, tick } = capture(false)
    print({ job: 'summaries', kind: 'start', total: 40, model: 'm' })
    for (const event of steps(40)) {
      tick(500)
      print(event)
    }
    expect(chunks[0]).toBe('Summaries: 40 to send to m\n')
    expect(chunks).toHaveLength(11)
    expect(chunks[1]).toBe('Summaries: 4/40 (10%), 2.0/s, about 18s left\n')
    expect(chunks.at(-1)).toBe('Summaries: 40/40 (100%), 2.0/s\n')
  })

  test('a terminal gets one line rewritten in place; retries get their own line', () => {
    const { chunks, print, tick } = capture(true)
    print({ job: 'embeddings', kind: 'start', total: 2, model: 'e' })
    tick(1000)
    print(steps(2)[0]!)
    print({
      job: 'embeddings',
      kind: 'retry',
      reason: 'api returned 429',
      delayMs: 12_000,
    })
    print({ ...(steps(2)[1] as object), job: 'embeddings' } as ProgressEvent)
    expect(chunks).toEqual([
      'Embeddings: 2 to send to e\n',
      '\r\x1b[2KSummaries: 1/2 (50%), 1.0/s, about 1s left',
      '\n',
      'Embeddings: api returned 429; retrying in 12s\n',
      '\r\x1b[2KEmbeddings: 2/2 (100%), 2.0/s',
      '\n',
    ])
  })

  test('progress lines and durations', () => {
    expect(
      progressLine(
        { job: 'summaries', kind: 'step', done: 1, total: 4, failed: 2 },
        0,
      ),
    ).toBe('1/4 (25%), 2 failed')
    expect(formatDuration(45_400)).toBe('45s')
    expect(formatDuration(243_000)).toBe('4m 3s')
    expect(formatDuration(3_720_000)).toBe('1h 2m')
  })
})
