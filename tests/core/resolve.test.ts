import { afterEach, describe, expect, test } from 'bun:test'
import { ensureFresh } from 'src/core/freshness'
import { handleOf, Resolver } from 'src/core/resolve'
import { defaultRegistry } from 'src/languages'
import {
  createSampleProject,
  type SampleProject,
} from '../helpers/sampleProject'
import { createTempIndex, type TempIndex } from '../helpers/tempIndex'

let p: SampleProject | TempIndex | undefined
afterEach(async () => {
  await p?.cleanup()
  p = undefined
})

const at = (u: { ref: { filePath: string; line: number } }) =>
  `${u.ref.filePath}:${u.ref.line}`

async function sample(): Promise<SampleProject> {
  const project = await createSampleProject()
  p = project
  return project
}

function symbol(project: TempIndex, handle: string) {
  const found = new Resolver(project.ctx).findSymbols(handle, 1)[0]
  if (!found) throw new Error(`no symbol ${handle}`)
  return found
}

describe('Resolver.findSymbols', () => {
  test('handles, qualified names and bare names; exported and shallow first', async () => {
    const project = await sample()
    const r = new Resolver(project.ctx)
    expect(r.findSymbols('src/lib/math.ts#Calc.plus').map(handleOf)).toEqual([
      'src/lib/math.ts#Calc.plus',
    ])
    expect(r.findSymbols('Calc.plus').map(handleOf)).toEqual([
      'src/lib/math.ts#Calc.plus',
    ])
    expect(r.findSymbols('add').map(handleOf)).toEqual([
      'src/lib/math.ts#add',
      'src/other.ts#add',
    ])
    expect(r.findSymbols('plu').map(handleOf)).toContain(
      'src/lib/math.ts#Calc.plus',
    )
  })
})

describe('Resolver.usagesOf', () => {
  test('links named imports through re-export chains and separates same-name symbols', async () => {
    const project = await sample()
    const { usages, importers } = await new Resolver(project.ctx).usagesOf(
      symbol(project, 'src/lib/math.ts#add'),
    )
    const byClass = (cls: string) =>
      usages.filter((u) => u.class === cls).map(at)
    expect(byClass('same-file')).toEqual(['src/lib/math.ts:15'])
    expect(byClass('imported')).toEqual(['src/app.ts:10'])
    expect(byClass('name-only')).toEqual(['src/other.ts:5'])
    expect(
      importers.map(
        (i) => `${i.row.filePath}:${i.row.localName}:${i.viaReexport}`,
      ),
    ).toEqual(['src/app.ts:add:true', 'src/lib/index.ts:sum:false'])
  })

  test('aliased re-exports, default imports via path aliases, and namespace member access', async () => {
    const project = await sample()
    const r = new Resolver(project.ctx)
    const sum = await r.usagesOf(symbol(project, 'src/lib/math.ts#add'))
    expect(
      sum.usages.some(
        (u) => at(u) === 'src/app.ts:10' && u.class === 'imported',
      ),
    ).toBe(true)

    const mul = await r.usagesOf(symbol(project, 'src/lib/math.ts#mul'))
    expect(mul.usages.filter((u) => u.class === 'imported').map(at)).toEqual([
      'src/app.ts:10',
    ])

    const pi = await r.usagesOf(symbol(project, 'src/lib/math.ts#PI'))
    expect(pi.usages.filter((u) => u.class === 'imported').map(at)).toEqual([
      'src/app.ts:10',
    ])
    expect(pi.importers.map((i) => i.row.localName)).toEqual(['m'])
  })

  test('a namespace import counts as an importer only for the symbols it uses', async () => {
    const project = await sample()
    const { importers } = await new Resolver(project.ctx).usagesOf(
      symbol(project, 'src/lib/math.ts#Calc'),
    )
    expect(importers.map((i) => i.row.localName)).toEqual(['Calc'])
  })

  test('members are matched by name through qualifiers', async () => {
    const project = await sample()
    const { usages } = await new Resolver(project.ctx).usagesOf(
      symbol(project, 'src/lib/math.ts#Calc.plus'),
    )
    expect(usages.map((u) => `${u.class} ${at(u)}`)).toEqual([
      'member src/app.ts:8',
    ])
  })
})

describe('Resolver call graph', () => {
  test('callees are linked to local, imported, member and external targets', async () => {
    const project = await sample()
    const r = new Resolver(project.ctx)
    const links = r
      .callees(symbol(project, 'src/app.ts#main'))
      .map(({ ref, link }) =>
        'symbol' in link
          ? `${ref.name}:${link.kind}:${handleOf(link.symbol)}`
          : `${ref.name}:${link.kind}`,
      )
    expect(links).toEqual([
      'Calc:imported:src/lib/math.ts#Calc',
      'plus:unresolved',
      'readFileSync:external',
      'add:imported:src/lib/math.ts#add',
      'mul:imported:src/lib/math.ts#mul',
      'sum:imported:src/lib/math.ts#add',
    ])
    const plus = r
      .callees(symbol(project, 'src/lib/math.ts#Calc.plus'))
      .map(({ ref, link }) =>
        'symbol' in link
          ? `${ref.name}:${link.kind}:${handleOf(link.symbol)}`
          : `${ref.name}:${link.kind}`,
      )
    expect(plus).toEqual([
      'add:local:src/lib/math.ts#add',
      'reset:member:src/lib/math.ts#Calc.reset',
    ])
  })

  test('callers come from linked usages with their enclosing declaration', async () => {
    const project = await sample()
    const callers = await new Resolver(project.ctx).callers(
      symbol(project, 'src/lib/math.ts#add'),
    )
    expect(
      callers.map(
        (c) => `${c.caller ? handleOf(c.caller) : c.filePath}@${c.ref.line}`,
      ),
    ).toEqual(['src/lib/math.ts#Calc.plus@15', 'src/app.ts#main@10'])
  })

  test('importers and transitive dependents of a file', async () => {
    const project = await sample()
    const r = new Resolver(project.ctx)
    expect(
      r
        .importersOfFile('src/lib/math.ts')
        .map((row) => row.filePath)
        .sort(),
    ).toEqual([
      'src/app.ts',
      'src/app.ts',
      'src/lib/index.ts',
      'src/lib/index.ts',
    ])
    expect([...r.dependentsOf('src/lib/math.ts', 3).entries()].sort()).toEqual([
      ['src/app.test.ts', 2],
      ['src/app.ts', 1],
      ['src/lib/index.ts', 1],
    ])
  })

  test('the import memo is dropped on invalidate', async () => {
    const project = await sample()
    const r = new Resolver(project.ctx)
    expect(r.resolveImport('src/app.ts', './extra').kind).toBe('unresolved')
    await project.write('src/extra.ts', 'export const e = 1\n')
    expect(r.resolveImport('src/app.ts', './extra').kind).toBe('unresolved')
    r.invalidate()
    expect(r.resolveImport('src/app.ts', './extra')).toEqual({
      kind: 'file',
      path: 'src/extra.ts',
    })
  })
})

describe('Resolver in Go and Python', () => {
  test('Go: package imports and same-package use', async () => {
    p = await createTempIndex(
      {
        'go.mod': 'module example.com/app\n',
        'store/store.go':
          'package store\n\nfunc Open() *DB { return nil }\n\ntype DB struct{}\n',
        'store/helper.go': 'package store\n\nfunc init() { Open() }\n',
        'cmd/main.go':
          'package main\n\nimport "example.com/app/store"\n\nfunc main() { store.Open() }\n',
        'other/other.go':
          'package other\n\nfunc Open() {}\n\nfunc run() { Open() }\n',
      },
      { extractor: defaultRegistry() },
    )
    await ensureFresh(p.ctx, 'repo')
    const { usages } = await new Resolver(p.ctx).usagesOf(
      symbol(p, 'store/store.go#Open'),
    )
    expect(usages.map((u) => `${u.class} ${at(u)}`)).toEqual([
      'imported cmd/main.go:5',
      'same-package store/helper.go:3',
      'name-only other/other.go:5',
    ])
  })

  test('Python: from-imports and module attribute access', async () => {
    p = await createTempIndex(
      {
        'pkg/__init__.py': '',
        'pkg/models.py': 'def load():\n    pass\n',
        'app.py':
          'from pkg.models import load\nimport pkg.models as models\n\nload()\nmodels.load()\n',
      },
      { extractor: defaultRegistry() },
    )
    await ensureFresh(p.ctx, 'repo')
    const { usages } = await new Resolver(p.ctx).usagesOf(
      symbol(p, 'pkg/models.py#load'),
    )
    expect(usages.map((u) => `${u.class} ${at(u)}`)).toEqual([
      'imported app.py:4',
      'imported app.py:5',
    ])
  })
})
