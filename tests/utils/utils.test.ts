import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { mapLimit } from 'src/utils/async'
import { FileLogger } from 'src/utils/FileLogger'
import { LogLevel, parseLogLevel } from 'src/utils/logger'
import { expandHome, toAbsolutePath, toWorkspacePath } from 'src/utils/paths'

let dir: string | undefined
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = undefined
})

describe('paths', () => {
  test('converts between absolute and workspace paths', () => {
    expect(toWorkspacePath('/ws', '/ws/src/a.ts')).toBe('src/a.ts')
    expect(toAbsolutePath('/ws', 'src/a.ts')).toBe('/ws/src/a.ts')
    expect(expandHome('~/x')).toBe(join(homedir(), 'x'))
  })

  test('rejects paths outside the workspace', () => {
    expect(() => toWorkspacePath('/ws', '/other/a.ts')).toThrow(
      /outside the workspace/,
    )
    expect(() => toAbsolutePath('/ws', '../a.ts')).toThrow(
      /outside the workspace/,
    )
  })
})

describe('mapLimit', () => {
  test('preserves order and never exceeds the limit', async () => {
    let active = 0
    let peak = 0
    const result = await mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
      active++
      peak = Math.max(peak, active)
      await Promise.resolve()
      active--
      return n * 10
    })
    expect(result).toEqual([10, 20, 30, 40, 50])
    expect(peak).toBe(2)
  })
})

describe('logging', () => {
  test('parses levels, defaulting to WARNING', () => {
    expect(parseLogLevel('debug')).toBe(LogLevel.DEBUG)
    expect(parseLogLevel('NONE')).toBe(LogLevel.NONE)
    expect(parseLogLevel(undefined)).toBe(LogLevel.WARNING)
  })

  test('FileLogger rotates into numbered backups', async () => {
    dir = await mkdtemp(join(tmpdir(), 'idxr-log-'))
    const logger = new FileLogger(join(dir, 'log.txt'), 20, 2)
    for (const line of [
      'first line',
      'second line',
      'third line',
      'fourth line',
    ]) {
      await logger.write(line)
    }
    expect((await readdir(dir)).sort()).toEqual([
      'log.txt',
      'log.txt.1',
      'log.txt.2',
    ])
    expect(await Bun.file(join(dir, 'log.txt')).text()).toBe('fourth line\n')
  })
})
