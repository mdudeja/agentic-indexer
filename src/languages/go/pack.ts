import type { Node } from 'web-tree-sitter'
import type { ImportFact } from 'src/store/schema'
import { unquote } from 'src/core/extract'
import type { LanguagePack } from '../types'
import { resolveGoImport } from '../_shared/resolvers/go'
import go from './go.scm' with { type: 'text' }

const isCapitalised = (name: string) => /^[A-Z]/.test(name)

/** Local name a Go import binds: its alias, or the last path segment without a `/vN` major-version suffix. */
export function goImportLocalName(path: string): string {
  const segments = path.split('/')
  const last = segments.at(-1) ?? path
  if (/^v\d+$/.test(last) && segments.length > 1) return segments.at(-2)!
  return last.replace(/^go-/, '').replace(/[.-].*$/, '')
}

/** One row per `import_spec`: namespace imports, plus `.` (dot) and `_` (blank) imports. */
function collectImports(root: Node): ImportFact[] {
  return root.descendantsOfType('import_spec').flatMap((spec): ImportFact[] => {
    if (!spec) return []
    const pathNode = spec.childForFieldName('path')
    if (!pathNode) return []
    const sourceModule = unquote(pathNode.text)
    const alias = spec.childForFieldName('name')?.text
    const line = spec.startPosition.row + 1
    if (alias === '.')
      return [
        { localName: '.', importedName: '*', sourceModule, kind: 'dot', line },
      ]
    if (alias === '_')
      return [
        {
          localName: '',
          importedName: null,
          sourceModule,
          kind: 'side_effect',
          line,
        },
      ]
    return [
      {
        localName: alias ?? goImportLocalName(sourceModule),
        importedName: '*',
        sourceModule,
        kind: 'namespace',
        line,
      },
    ]
  })
}

/** A method's owner is its receiver type: `func (s *Server) Start()` → `Server`. */
function ownerOf(node: Node): string | null {
  if (node.type !== 'method_declaration') return null
  const receiver = node.childForFieldName('receiver')
  const type = receiver?.descendantsOfType('type_identifier')[0]
  return type?.text ?? null
}

export const goPack: LanguagePack = {
  id: 'go',
  extensions: ['go'],
  grammar: 'go',
  queries: [go],
  docstringStyle: 'preceding-comment',
  docComment: { style: 'line', prefix: '//' },
  /** Doc comments sit above `const`/`var`/`type` (or above a spec inside a grouped block). */
  declarationWrappers: [
    'const_declaration',
    'var_declaration',
    'type_declaration',
  ],
  localScopes: ['block', 'func_literal'],
  ignoreRefsIn: ['import_declaration'],
  /** Bare names not bound in the function are package-level, possibly in a sibling file. */
  freeReadScopes: [
    'function_declaration',
    'method_declaration',
    'func_literal',
  ],
  /** Capitalised members are kept when used as values (`deps.Store.Changed`). */
  keepRead: isCapitalised,
  ownerOf,
  packageScope: 'directory',
  isExported: ({ name }) => isCapitalised(name),
  collectImports,
  resolveImport: resolveGoImport,
}
