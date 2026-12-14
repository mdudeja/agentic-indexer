/** Which enrichment job an event is about. */
export type JobName = 'summaries' | 'embeddings'

/** Progress of a background job: its size, each finished call or batch, and retry waits. */
export type ProgressEvent =
  | { job: JobName; kind: 'start'; total: number; model: string }
  | { job: JobName; kind: 'step'; done: number; total: number; failed: number }
  | { job: JobName; kind: 'retry'; reason: string; delayMs: number }

export type ProgressListener = (event: ProgressEvent) => void
