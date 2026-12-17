import { describe, expect, test } from 'bun:test'
import { ConfigSchema } from 'src/config/schema'
import { directoryRole } from 'src/core/pathClasses'

describe('directoryRole', () => {
  const defaults = ConfigSchema.parse({})

  test('the default roles match a directory by its own name', () => {
    expect(directoryRole(defaults, 'src/lib', ['src/lib/a.ts'])).toBe(
      'shared code',
    )
    expect(directoryRole(defaults, 'web/components', [])).toBe('UI')
    expect(directoryRole(defaults, 'src/library', ['src/library/a.ts'])).toBe(
      null,
    )
  })

  test('a directory of mostly test files is "mostly tests" without a named role', () => {
    expect(
      directoryRole(defaults, 'src/checks', [
        'src/checks/a.test.ts',
        'src/checks/b.test.ts',
        'src/checks/c.ts',
      ]),
    ).toBe('mostly tests')
  })

  test('configured roles replace the defaults; the first match wins', () => {
    const config = ConfigSchema.parse({
      directory_roles: { library: ['lib', 'pkg'], packages: ['pkg'] },
    })
    expect(directoryRole(config, 'src/lib', [])).toBe('library')
    expect(directoryRole(config, 'pkg', [])).toBe('library')
    expect(directoryRole(config, 'src/components', [])).toBeNull()
  })
})
