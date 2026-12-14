import type { Node } from 'web-tree-sitter'
import type { DeclarationContext, LanguagePack } from '../types'
import { resolveEcmaImport } from './resolvers/ecma'

const WRAPPERS = [
  'export_statement',
  'lexical_declaration',
  'variable_declaration',
  'ambient_declaration',
]

/** A top-level (or namespace-level) declaration is exported when one of its wrappers is `export ...`, or it is a CommonJS `exports.x =` assignment. */
function isExported({ node, parent, parentKind }: DeclarationContext): boolean {
  if (parent && parentKind !== 'module') return false
  if (node.type === 'assignment_expression') return true
  for (
    let current: Node | null = node.parent;
    current && WRAPPERS.includes(current.type);
    current = current.parent
  ) {
    if (current.type === 'export_statement') return true
  }
  return false
}

/**
 * The bundled TypeScript grammar predates TS 5.0's `export type * from` / `export type * as`.
 * `type` is blanked out (same length), which parses as the equivalent value re-export.
 */
export function blankTypeOnlyStarExports(text: string): string {
  return text.replace(/\bexport(\s+)type(\s+\*)/g, 'export$1    $2')
}

/** Settings and hooks shared by the JavaScript and TypeScript packs. */
export const ecmaHooks = {
  docstringStyle: 'preceding-comment',
  docComment: { style: 'block', open: '/**', close: '*/' },
  declarationWrappers: WRAPPERS,
  localScopes: ['statement_block', 'for_in_statement', 'for_statement'],
  ignoreRefsIn: ['import_statement', 'export_clause', 'jsx_closing_element'],
  isExported,
  resolveImport: resolveEcmaImport,
} satisfies Partial<LanguagePack>
