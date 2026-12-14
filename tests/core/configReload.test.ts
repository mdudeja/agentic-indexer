import { afterEach, describe, expect, test } from 'bun:test'
import { configPathFor } from 'src/config/workspace'
import { reloadConfig } from 'src/core/context'
import { ensureFresh } from 'src/core/freshness'
import { createTempIndex, type TempIndex } from '../helpers/tempIndex'

let t: TempIndex | undefined
afterEach(async () => {
  await t?.cleanup()
  t = undefined
})

const writeConfig = (index: TempIndex, config: object) =>
  Bun.write(configPathFor(index.root), JSON.stringify(config))

describe('config changes', () => {
  test('new ignore patterns force a full reconcile even while a watcher leader is live', async () => {
    t = await createTempIndex({
      'a.ts': 'function a() {}\n',
      'gen/g.ts': 'function g() {}\n',
    })
    await ensureFresh(t.ctx, 'repo')
    t.ctx.store.tryAcquireLeader(process.pid, Date.now(), 60_000, () => true)
    t.ctx.store.setLeaderReady(process.pid, true)
    expect(
      (await ensureFresh(t.ctx, 'repo', { trustWatcher: true })).mode,
    ).toBe('dirty')

    await writeConfig(t, { ignore_patterns: ['gen/'] })
    expect(await reloadConfig(t.ctx)).toBe('reloaded')
    const report = await ensureFresh(t.ctx, 'repo', { trustWatcher: true })
    expect(report.mode).toBe('full')
    expect(report.removed).toEqual(['gen/g.ts'])
    expect(
      (await ensureFresh(t.ctx, 'repo', { trustWatcher: true })).mode,
    ).toBe('dirty')
  })

  test('a storage setting change reopens and rebuilds the store; an unchanged file does nothing', async () => {
    t = await createTempIndex({ 'a.ts': 'function a() {}\n' })
    await ensureFresh(t.ctx, 'repo')
    await writeConfig(t, {})
    expect(await reloadConfig(t.ctx)).toBe('unchanged')
    await writeConfig(t, { max_file_bytes: 5 })
    expect(await reloadConfig(t.ctx)).toBe('rebuilt')
    expect(t.ctx.store.listFiles()).toEqual([])
    await ensureFresh(t.ctx, 'repo')
    expect(t.ctx.store.getFile('a.ts')).toMatchObject({
      status: 'skipped',
      error: 'too_large',
    })
  })

  test('an invalid config is rejected and the old one stays', async () => {
    t = await createTempIndex({ 'a.ts': 'x\n' })
    await writeConfig(t, { max_file_bytes: 'big' })
    await expect(reloadConfig(t.ctx)).rejects.toThrow(/max_file_bytes/)
    expect(t.ctx.ws.config.max_file_bytes).toBeGreaterThan(5)
  })
})
