/** Collects values pushed by callbacks and lets a test await the first one matching a predicate. Rejects after `timeoutMs`. */
export class EventLog<T> {
  private readonly values: T[] = []
  private readonly waiters: {
    predicate: (value: T) => boolean
    resolve: (value: T) => void
  }[] = []

  push = (value: T): void => {
    this.values.push(value)
    for (const waiter of [...this.waiters]) {
      if (!waiter.predicate(value)) continue
      this.waiters.splice(this.waiters.indexOf(waiter), 1)
      waiter.resolve(value)
    }
  }

  /** Resolves with the first value (already seen or future) matching the predicate. */
  waitFor(predicate: (value: T) => boolean, timeoutMs = 5000): Promise<T> {
    const seen = this.values.find(predicate)
    if (seen !== undefined) return Promise.resolve(seen)
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(`Timed out after ${timeoutMs} ms waiting for event`),
          ),
        timeoutMs,
      )
      this.waiters.push({
        predicate,
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
      })
    })
  }

  get all(): readonly T[] {
    return this.values
  }
}

/** Splits a byte stream into lines and pushes each one into an EventLog. */
export async function pipeLines(
  stream: ReadableStream<Uint8Array>,
  log: EventLog<string>,
): Promise<void> {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()!
    for (const line of lines) log.push(line)
  }
  if (buffer) log.push(buffer)
}
