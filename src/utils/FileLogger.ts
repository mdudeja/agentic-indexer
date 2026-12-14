import { appendFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isNotFound } from './fs'

const MAX_LOG_FILE_SIZE_BYTES = 5 * 1024 * 1024
const MAX_LOG_BACKUPS = 3

/** Appends log lines to a file, rotating it into numbered backups once it exceeds a size limit. Writes are serialised so lines never interleave. */
export class FileLogger {
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(
    private readonly logFilePath: string,
    private readonly maxBytes = MAX_LOG_FILE_SIZE_BYTES,
    private readonly maxBackups = MAX_LOG_BACKUPS,
  ) {}

  /** Queues one line for writing. The returned promise settles once the line is on disk. */
  write(line: string): Promise<void> {
    const next = this.writeQueue.then(() => this.append(line))
    this.writeQueue = next.catch(() => {})
    return next
  }

  private async append(line: string): Promise<void> {
    await mkdir(dirname(this.logFilePath), { recursive: true })
    const entry = `${line}\n`
    const currentSize = await sizeOrZero(this.logFilePath)
    if (
      currentSize > 0 &&
      currentSize + Buffer.byteLength(entry) > this.maxBytes
    ) {
      await this.rotate()
    }
    await appendFile(this.logFilePath, entry, 'utf8')
  }

  private async rotate(): Promise<void> {
    if (this.maxBackups === 0) {
      await rm(this.logFilePath, { force: true })
      return
    }
    await rm(`${this.logFilePath}.${this.maxBackups}`, { force: true })
    for (let index = this.maxBackups - 1; index >= 1; index--) {
      await renameIfPresent(
        `${this.logFilePath}.${index}`,
        `${this.logFilePath}.${index + 1}`,
      )
    }
    await renameIfPresent(this.logFilePath, `${this.logFilePath}.1`)
  }
}

/** Returns the size of a file, or 0 if it does not exist. */
async function sizeOrZero(path: string): Promise<number> {
  try {
    return (await stat(path)).size
  } catch (error) {
    if (isNotFound(error)) return 0
    throw error
  }
}

/** Renames a file, ignoring the case where the source does not exist. */
async function renameIfPresent(
  source: string,
  destination: string,
): Promise<void> {
  try {
    await rename(source, destination)
  } catch (error) {
    if (!isNotFound(error)) throw error
  }
}
