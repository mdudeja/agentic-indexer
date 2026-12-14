import type { Node } from 'web-tree-sitter'
import type { ImportFact } from 'src/store/schema'
import type { DeclarationContext, LanguagePack } from '../types'
import { resolveRustImport } from '../_shared/resolvers/rust'
import rust from './rust.scm' with { type: 'text' }

/**
 * Flattens `use` trees into one row per binding: `use a::{b, c::d as e, f::*}` gives
 * `b` from `a`, `e` (= `d`) from `a::c`, and a glob from `a::f`. `mod x;` becomes a `module`
 * row with source `self::x`, so the module file can be resolved.
 */
function collectImports(root: Node): ImportFact[] {
  const rows: ImportFact[] = []
  for (const declaration of root.descendantsOfType('use_declaration')) {
    const argument = declaration?.childForFieldName('argument')
    if (argument)
      flattenUse(argument, [], declaration!.startPosition.row + 1, rows)
  }
  for (const item of root.descendantsOfType('mod_item')) {
    if (!item || item.childForFieldName('body')) continue
    const name = item.childForFieldName('name')?.text
    if (!name) continue
    rows.push({
      localName: name,
      importedName: name,
      sourceModule: `self::${name}`,
      kind: 'module',
      line: item.startPosition.row + 1,
    })
  }
  return rows.sort((a, b) => a.line - b.line)
}

function flattenUse(
  node: Node,
  prefix: string[],
  line: number,
  rows: ImportFact[],
): void {
  switch (node.type) {
    case 'identifier':
    case 'self':
    case 'crate':
    case 'super':
      return bindPath([...prefix, node.text], null, line, rows)
    case 'scoped_identifier':
      return bindPath([...prefix, ...pathSegments(node)], null, line, rows)
    case 'use_as_clause': {
      const path = node.childForFieldName('path')
      const alias = node.childForFieldName('alias')?.text ?? null
      if (path) bindPath([...prefix, ...pathSegments(path)], alias, line, rows)
      return
    }
    case 'use_wildcard': {
      const path = node.namedChildren[0]
      const segments = path ? [...prefix, ...pathSegments(path)] : prefix
      rows.push({
        localName: '*',
        importedName: '*',
        sourceModule: segments.join('::'),
        kind: 'glob',
        line,
      })
      return
    }
    case 'scoped_use_list': {
      const path = node.childForFieldName('path')
      const list = node.childForFieldName('list')
      const next = path ? [...prefix, ...pathSegments(path)] : prefix
      if (list) flattenUse(list, next, line, rows)
      return
    }
    case 'use_list':
      for (const child of node.namedChildren) {
        if (child) flattenUse(child, prefix, line, rows)
      }
      return
  }
}

/** `a::b::c` → `['a', 'b', 'c']`. */
function pathSegments(node: Node): string[] {
  if (node.type !== 'scoped_identifier') return [node.text]
  const path = node.childForFieldName('path')
  const name = node.childForFieldName('name')?.text
  return [...(path ? pathSegments(path) : []), ...(name ? [name] : [])]
}

/** `[a, b, c]` binds `c` from `a::b`; `self` in a list (`a::{self}`) binds `a`. */
function bindPath(
  segments: string[],
  alias: string | null,
  line: number,
  rows: ImportFact[],
): void {
  const isSelf = segments.at(-1) === 'self' && segments.length > 1
  const path = isSelf ? segments.slice(0, -1) : segments
  const name = path.at(-1)!
  rows.push({
    localName: alias ?? name,
    importedName: name,
    sourceModule: isSelf ? path.join('::') : path.slice(0, -1).join('::'),
    kind: isSelf ? 'module' : 'named',
    line,
  })
}

/** Methods in `impl Type` / `impl Trait for Type` belong to `Type`. */
function ownerOf(node: Node): string | null {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type !== 'impl_item') continue
    const type = current.childForFieldName('type')
    return type?.text.replace(/<.*$/s, '') ?? null
  }
  return null
}

/** `pub`, `pub(crate)` and friends. */
function hasVisibility(node: Node): boolean {
  return node.namedChildren.some(
    (child) => child?.type === 'visibility_modifier',
  )
}

/** `pub` items, trait methods, and methods of `impl Trait for Type` (public through the trait). */
function isExported({ node, parentKind }: DeclarationContext): boolean {
  if (hasVisibility(node) || parentKind === 'trait') return true
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'impl_item')
      return current.childForFieldName('trait') !== null
  }
  return false
}

export const rustPack: LanguagePack = {
  id: 'rust',
  extensions: ['rs'],
  grammar: 'rust',
  queries: [rust],
  docstringStyle: 'preceding-comment',
  docComment: { style: 'line', prefix: '///' },
  localScopes: ['block', 'closure_expression'],
  ignoreRefsIn: ['use_declaration'],
  ownerOf,
  isExported,
  collectImports,
  resolveImport: resolveRustImport,
}
