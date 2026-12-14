import type {
  JobName,
  ProgressEvent,
  ProgressListener,
} from 'src/addons/progress'

/** Where progress goes: stderr, so stdout stays clean for the report and `--json`. */
export type ProgressStream = {
  isTTY?: boolean
  write(text: string): unknown
}

const LABELS: Record<JobName, string> = {
  summaries: 'Summaries',
  embeddings: 'Embeddings',
}

/**
 * Renders job progress. On a terminal: one line rewritten in place with count, percentage,
 * rate and time left. Otherwise (piped, CI): a line at the start, at every 10% and at the
 * end. Retry waits are always printed on their own line.
 */
export function createProgressPrinter(
  stream: ProgressStream = process.stderr,
  now: () => number = Date.now,
): ProgressListener {
  let started = 0
  let lastDecile = -1
  let lineOpen = false
  const endLine = () => {
    if (!lineOpen) return
    stream.write('\n')
    lineOpen = false
  }
  return (event: ProgressEvent) => {
    const label = LABELS[event.job]
    if (event.kind === 'start') {
      endLine()
      started = now()
      lastDecile = 0
      stream.write(`${label}: ${event.total} to send to ${event.model}\n`)
      return
    }
    if (event.kind === 'retry') {
      endLine()
      stream.write(
        `${label}: ${event.reason}; retrying in ${formatDuration(event.delayMs)}\n`,
      )
      return
    }
    const line = `${label}: ${progressLine(event, now() - started)}`
    if (stream.isTTY) {
      stream.write(`\r\x1b[2K${line}`)
      lineOpen = true
      if (event.done === event.total) endLine()
      return
    }
    const decile = Math.floor((event.done / event.total) * 10)
    if (decile === lastDecile && event.done !== event.total) return
    lastDecile = decile
    stream.write(`${line}\n`)
  }
}

/** `120/631 (19%), 2.1/s, about 4m 3s left` (plus failures, when any). */
export function progressLine(
  event: Extract<ProgressEvent, { kind: 'step' }>,
  elapsedMs: number,
): string {
  const percent = Math.floor((event.done / event.total) * 100)
  const parts = [`${event.done}/${event.total} (${percent}%)`]
  const rate = elapsedMs > 0 ? event.done / (elapsedMs / 1000) : 0
  if (rate > 0) {
    parts.push(`${rate.toFixed(1)}/s`)
    if (event.done < event.total)
      parts.push(
        `about ${formatDuration(((event.total - event.done) / rate) * 1000)} left`,
      )
  }
  if (event.failed) parts.push(`${event.failed} failed`)
  return parts.join(', ')
}

/** `45s`, `4m 3s`, `1h 2m`. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}
