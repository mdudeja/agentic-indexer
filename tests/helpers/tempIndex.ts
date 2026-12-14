import { utimes } from 'node:fs/promises'
import { join } from 'node:path'
import type { Config } from 'src/config/schema'
import { openIndex, type IndexContext } from 'src/core/context'
import type { Extractor } from 'src/core/extractor'
import { FAKE_EXTRACTOR } from './fakeExtractor'
import { createTempWorkspace, type TempWorkspace } from './tempWorkspace'

export type TempIndex = TempWorkspace & {
  ctx: IndexContext
  /** Opens a second, independent connection to the same store (another "process"). */
  openAnother(extractor?: Extractor): IndexContext
  /** Sets a file's mtime in the past so it is outside the racy window. */
  age(path: string, secondsAgo?: number): Promise<void>
  remove(path: string): Promise<void>
}

/** A temp workspace with an open index using the fake extractor. Files are aged so size+mtime checks are trusted. */
export async function createTempIndex(
  files: Record<string, string | Uint8Array>,
  options: {
    git?: boolean
    config?: Partial<Config>
    extractor?: Extractor
    init?: boolean
  } = {},
): Promise<TempIndex> {
  const ws = await createTempWorkspace(files, options)
  const extractor = options.extractor ?? FAKE_EXTRACTOR
  const ctx = openIndex(ws, extractor)
  const age = async (path: string, secondsAgo = 60) => {
    const when = new Date(Date.now() - secondsAgo * 1000)
    await utimes(join(ws.root, path), when, when)
  }
  for (const path of Object.keys(files)) await age(path)
  const opened: IndexContext[] = [ctx]
  return {
    ...ws,
    ctx,
    age,
    openAnother: (other = extractor) => {
      const next = openIndex(ws, other)
      opened.push(next)
      return next
    },
    remove: (path) => Bun.file(join(ws.root, path)).delete(),
    cleanup: async () => {
      for (const context of opened) context.store.close()
      await ws.cleanup()
    },
  }
}
