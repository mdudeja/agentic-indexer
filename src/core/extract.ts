import { hashText } from './hash'
import type { Node, Query, QueryCapture, QueryMatch } from 'web-tree-sitter'
import type { ExtractResult } from 'src/core/extractor'
import type {
  FileFacts,
  ImportFact,
  RefFact,
  RefKind,
  SymbolFact,
} from 'src/store/schema'
import type { DeclarationContext, LanguagePack } from 'src/languages/types'

/** Bump when this file's output changes for the same queries; part of the extractor version. */
export const EXTRACT_LOGIC_VERSION = 4

/** Definition kinds that are variables: dropped when they sit inside a local scope. */
const VARIABLE_KINDS = new Set(['constant', 'variable'])

/** Reference kinds stored as-is, plus upstream `tags.scm` aliases. */
const REF_KINDS = new Map<string, RefKind>([
  ['call', 'call'],
  ['new', 'new'],
  ['type', 'type'],
  ['jsx', 'jsx'],
  ['inherit', 'inherit'],
  ['env', 'env'],
  ['throw', 'throw'],
  ['read', 'read'],
  ['class', 'type'],
  ['constructor', 'new'],
  ['function', 'call'],
  ['send', 'call'],
  ['implementation', 'inherit'],
  ['interface', 'type'],
])

const MAX_SIGNATURE = 200
const MAX_QUALIFIER = 100
const MAX_DOCSTRING = 1000

/** Pack settings with the `extends` chain already applied. */
export type ResolvedPack = Pick<
  LanguagePack,
  | 'id'
  | 'docstringStyle'
  | 'declarationWrappers'
  | 'localScopes'
  | 'ignoreRefsIn'
  | 'keepRead'
  | 'ownerOf'
  | 'isExported'
  | 'collectImports'
  | 'resolveImport'
  | 'normalizeSource'
  | 'packageScope'
  | 'docComment'
  | 'freeReadScopes'
>

/** Sibling node types skipped when looking for a declaration's doc comment (attributes, decorators). */
const DOC_SKIP_TYPES = new Set(['attribute_item', 'decorator'])

/** Runs a pack's query over a parsed file and turns captures into per-file facts. */
export function extractFacts(
  root: Node,
  query: Query,
  pack: ResolvedPack,
  source: string,
): ExtractResult {
  const matches = query.matches(root)
  const exportedNames = collectExportNames(matches)
  const symbols = collectSymbols(matches, pack, source, exportedNames)
  const imports = pack.collectImports
    ? pack.collectImports(root)
    : collectImports(matches)
  const facts: FileFacts = {
    symbols: symbols.map((entry) => entry.fact),
    refs: collectRefs(
      matches,
      symbols,
      imports,
      pack,
      bindingPositions(matches),
      localBindings(matches, pack),
    ),
    imports,
  }
  return { facts, warning: syntaxWarning(root) }
}

// ---------------------------------------------------------------------------------------------
// Captures
// ---------------------------------------------------------------------------------------------

function capture(match: QueryMatch, name: string): Node | undefined {
  return match.captures.find((c) => c.name === name)?.node
}

/** The capture whose name starts with `prefix` (e.g. `definition.`), with the suffix as its kind. */
function prefixed(
  match: QueryMatch,
  prefix: string,
): { kind: string; node: Node } | null {
  const found: QueryCapture | undefined = match.captures.find((c) =>
    c.name.startsWith(prefix),
  )
  if (!found) return null
  return { kind: found.name.slice(prefix.length), node: found.node }
}

/** Names listed in `export { a, b as c }` without a source. */
function collectExportNames(matches: QueryMatch[]): Set<string> {
  const names = new Set<string>()
  for (const match of matches) {
    for (const c of match.captures) {
      if (c.name === 'export.name') names.add(c.node.text)
    }
  }
  return names
}

// ---------------------------------------------------------------------------------------------
// Symbols
// ---------------------------------------------------------------------------------------------

type SymbolEntry = { fact: SymbolFact; node: Node }

type Candidate = {
  node: Node
  nameNode: Node
  kind: string
  patternIndex: number
}

/** Turns definition captures into symbols with parents, qualified names, docs and export flags. */
function collectSymbols(
  matches: QueryMatch[],
  pack: ResolvedPack,
  source: string,
  exportedNames: Set<string>,
): SymbolEntry[] {
  const candidates = definitionCandidates(matches)
  const stack: SymbolEntry[] = []
  const result: SymbolEntry[] = []
  for (const candidate of candidates) {
    while (stack.length && !nests(stack.at(-1)!.node, candidate.node)) {
      stack.pop()
    }
    const parent = stack.at(-1) ?? null
    if (isLocal(candidate, pack)) continue
    const entry = buildSymbol(candidate, parent, pack, source, exportedNames)
    result.push(entry)
    stack.push(entry)
  }
  return result
}

/** One candidate per name node (when patterns overlap, the earliest pattern wins), ordered outermost-first by position. */
function definitionCandidates(matches: QueryMatch[]): Candidate[] {
  const byName = new Map<number, Candidate>()
  for (const match of matches) {
    const definition = prefixed(match, 'definition.')
    const nameNode = capture(match, 'name')
    if (!definition || !nameNode) continue
    const existing = byName.get(nameNode.startIndex)
    if (existing && existing.patternIndex <= match.patternIndex) continue
    byName.set(nameNode.startIndex, {
      node: definition.node,
      nameNode,
      kind: definition.kind,
      patternIndex: match.patternIndex,
    })
  }
  return [...byName.values()].sort(
    (a, b) =>
      a.node.startIndex - b.node.startIndex ||
      b.node.endIndex - a.node.endIndex,
  )
}

/** True when `inner` is nested inside `outer`. Names declared by the same node (`const { a, b } = x`) are siblings, not nested. */
function nests(outer: Node, inner: Node): boolean {
  return outer.id !== inner.id && contains(outer, inner)
}

function contains(outer: Node, inner: Node): boolean {
  return (
    outer.startIndex <= inner.startIndex && inner.endIndex <= outer.endIndex
  )
}

/** A variable-like definition inside a local scope (function body, block) is a local and is not stored. */
function isLocal(candidate: Candidate, pack: ResolvedPack): boolean {
  if (!VARIABLE_KINDS.has(candidate.kind)) return false
  const scopes = pack.localScopes ?? []
  for (let node = candidate.node.parent; node; node = node.parent) {
    if (scopes.includes(node.type)) return true
  }
  return false
}

function buildSymbol(
  candidate: Candidate,
  parent: SymbolEntry | null,
  pack: ResolvedPack,
  source: string,
  exportedNames: Set<string>,
): SymbolEntry {
  const { node, nameNode, kind } = candidate
  const name = nameNode.text
  const outer = outermostWrapper(node, pack)
  const owner = parent ? null : (pack.ownerOf?.(node) ?? null)
  const context: DeclarationContext = {
    node,
    name,
    kind,
    parent: parent?.fact.qualifiedName ?? owner,
    parentKind: parent?.fact.kind ?? null,
  }
  const exported =
    (pack.isExported?.(context) ?? false) ||
    (!context.parent && exportedNames.has(name))
  return {
    node,
    fact: {
      name,
      qualifiedName: context.parent ? `${context.parent}.${name}` : name,
      kind,
      parent: context.parent,
      startLine: outer.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      nameLine: nameNode.startPosition.row + 1,
      nameCol: nameNode.startPosition.column + 1,
      signature: signatureOf(node, source),
      docstring: docstringOf(node, outer, pack),
      exported,
      contentHash: hashText(node.text),
    },
  }
}

/** Climbs through declaration wrappers (`export_statement`, `lexical_declaration`, decorators, ...). */
export function outermostWrapper(node: Node, pack: ResolvedPack): Node {
  const wrappers = pack.declarationWrappers ?? []
  let current = node
  while (current.parent && wrappers.includes(current.parent.type)) {
    current = current.parent
  }
  return current
}

/** Declaration text up to its body, on one line: `function load(path: string): Promise<File>`. */
export function signatureOf(node: Node, source: string): string {
  const body = bodyOf(node)
  const raw = body
    ? source.slice(node.startIndex, body.startIndex)
    : (source.slice(node.startIndex, node.endIndex).split('\n')[0] ?? '')
  const text = raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*[{:]$/, '')
  return text.length > MAX_SIGNATURE
    ? `${text.slice(0, MAX_SIGNATURE - 1)}…`
    : text
}

/** The node's body, also through a value (`const f = () => { ... }`). */
function bodyOf(node: Node): Node | null {
  const body = node.childForFieldName('body')
  if (body) return body
  const value = node.childForFieldName('value')
  return value?.childForFieldName('body') ?? null
}

// ---------------------------------------------------------------------------------------------
// Docstrings
// ---------------------------------------------------------------------------------------------

function docstringOf(
  node: Node,
  outer: Node,
  pack: ResolvedPack,
): string | null {
  const raw =
    pack.docstringStyle === 'body-string'
      ? bodyStringDoc(node)
      : pack.docstringStyle === 'preceding-comment'
        ? (precedingCommentDoc(outer) ??
          (outer.id === node.id ? null : precedingCommentDoc(node)))
        : null
  if (!raw) return null
  return raw.length > MAX_DOCSTRING
    ? `${raw.slice(0, MAX_DOCSTRING - 1)}…`
    : raw
}

/** Comments directly above the declaration, with no blank line in between. */
function precedingCommentDoc(outer: Node): string | null {
  const comments: Node[] = []
  let expectedEndRow = outer.startPosition.row
  for (
    let sibling = outer.previousSibling;
    sibling &&
    (sibling.type.includes('comment') || DOC_SKIP_TYPES.has(sibling.type));
    sibling = sibling.previousSibling
  ) {
    if (sibling.endPosition.row < expectedEndRow - 1) break
    expectedEndRow = sibling.startPosition.row
    if (sibling.type.includes('comment')) comments.unshift(sibling)
  }
  if (comments.length === 0) return null
  const text = comments.map((c) => stripCommentMarkers(c.text)).join('\n')
  return text.trim() || null
}

/** Removes `/** */ ;`, ` //`, `///`, `#` and leading `*` decorations. */
export function stripCommentMarkers(comment: string): string {
  return comment
    .replace(/^\/\*+!?/, '')
    .replace(/\*+\/$/, '')
    .split('\n')
    .map((line) => line.replace(/^\s*(\/\/[/!]?|#+|\*(?!\/))\s?/, '').trimEnd())
    .join('\n')
    .trim()
}

/** A string literal as the first statement of the body (Python docstrings). */
function bodyStringDoc(node: Node): string | null {
  const first = node.childForFieldName('body')?.namedChildren[0]
  const literal =
    first?.type === 'expression_statement' ? first.namedChildren[0] : null
  if (literal?.type !== 'string') return null
  const content = literal.namedChildren.find(
    (child) => child?.type === 'string_content',
  )
  return dedent(content?.text ?? '').trim() || null
}

function dedent(text: string): string {
  const lines = text.split('\n')
  const indents = lines
    .slice(1)
    .filter((line) => line.trim())
    .map((line) => line.match(/^\s*/)![0].length)
  const indent = indents.length ? Math.min(...indents) : 0
  return [lines[0], ...lines.slice(1).map((line) => line.slice(indent))].join(
    '\n',
  )
}

// ---------------------------------------------------------------------------------------------
// References
// ---------------------------------------------------------------------------------------------

/**
 * Turns reference captures into refs, each attributed to its innermost enclosing symbol.
 * Drops refs at declaration names and inside `ignoreRefsIn` nodes; keeps `read` refs only for
 * names the file binds (see `LanguagePack`). For duplicates at one position the more specific
 * kind wins (`read` < `type` < the rest), then the one with a qualifier.
 */
function collectRefs(
  matches: QueryMatch[],
  symbols: SymbolEntry[],
  imports: ImportFact[],
  pack: ResolvedPack,
  importBindings: Set<string>,
  locals: LocalBindings,
): RefFact[] {
  const enclosingByNode = new Map(
    symbols.map((entry) => [entry.node.id, entry.fact.qualifiedName]),
  )
  const declarationNames = new Set(
    symbols.map((entry) => `${entry.fact.nameLine}:${entry.fact.nameCol}`),
  )
  const importLocals = new Set(imports.map((row) => row.localName))
  const bound = new Set([
    ...importLocals,
    ...symbols.filter((e) => !e.fact.parent).map((e) => e.fact.name),
  ])
  const ignored = new Set(pack.ignoreRefsIn ?? [])
  const byPosition = new Map<string, RefFact>()
  for (const match of matches) {
    const reference = prefixed(match, 'reference.')
    const nameNode = capture(match, 'name')
    const kind = reference ? REF_KINDS.get(reference.kind) : undefined
    if (!reference || !nameNode || !kind) continue
    const line = nameNode.startPosition.row + 1
    const col = nameNode.startPosition.column + 1
    const position = `${line}:${col}`
    if (declarationNames.has(position) || importBindings.has(position)) continue
    if (isInside(nameNode, ignored)) continue
    const name = kind === 'env' ? unquote(nameNode.text) : nameNode.text
    const qualifier = truncate(capture(match, 'qualifier')?.text ?? null)
    if (
      kind === 'read' &&
      !keepRead(nameNode, qualifier, { bound, importLocals, locals }, pack)
    )
      continue
    const existing = byPosition.get(position)
    if (existing && !outranks(kind, qualifier, existing)) continue
    byPosition.set(position, {
      name,
      kind,
      qualifier,
      line,
      col,
      enclosingSymbol: enclosingSymbol(nameNode, enclosingByNode),
    })
  }
  return [...byPosition.values()].sort(
    (a, b) => a.line - b.line || a.col - b.col,
  )
}

/** Generic kinds lose to specific ones at the same position; `read` is the most generic. */
const KIND_RANK: Partial<Record<RefKind, number>> = { read: 0, type: 1 }
const rank = (kind: RefKind) => KIND_RANK[kind] ?? 2

/** True when a new ref should replace the one already recorded at its position. */
function outranks(
  kind: RefKind,
  qualifier: string | null,
  existing: RefFact,
): boolean {
  if (rank(kind) !== rank(existing.kind))
    return rank(kind) > rank(existing.kind)
  return Boolean(qualifier) && !existing.qualifier
}

/** Positions of names bound by `@import.*`, `@reexport.*` and `@local.name` captures; refs there are the binding itself. */
function bindingPositions(matches: QueryMatch[]): Set<string> {
  const positions = new Set<string>()
  for (const match of matches) {
    for (const { name, node } of match.captures) {
      if (
        !/^(import|reexport)\.(name|alias|default|namespace)$/.test(name) &&
        name !== 'local.name'
      )
        continue
      positions.add(
        `${node.startPosition.row + 1}:${node.startPosition.column + 1}`,
      )
    }
  }
  return positions
}

/** What the file binds, for deciding which `read` refs to keep. */
type Bindings = {
  /** Imports and top-level declarations of the file. */
  bound: Set<string>
  importLocals: Set<string>
  locals: LocalBindings
}

/**
 * Whether a value use is stored. A qualified read is kept when its root is an import (or the
 * pack's `keepRead` accepts it). A bare read is kept when the file binds the name; in packs
 * with `freeReadScopes`, when no enclosing scope binds it locally, since such a name is a
 * package-level declaration, possibly in another file.
 */
function keepRead(
  nameNode: Node,
  qualifier: string | null,
  { bound, importLocals, locals }: Bindings,
  pack: ResolvedPack,
): boolean {
  const name = nameNode.text
  if (qualifier) {
    if (importLocals.has(qualifier.split(/[.:]/)[0] ?? '')) return true
    return pack.keepRead?.(name) ?? false
  }
  if (pack.freeReadScopes)
    return name !== '_' && !isBoundLocally(nameNode, locals)
  if (bound.has(name)) return true
  return pack.keepRead?.(name) ?? false
}

/** Names bound by `@local.name` captures, per enclosing `freeReadScopes` node id. */
type LocalBindings = Map<number, Set<string>>

function localBindings(
  matches: QueryMatch[],
  pack: ResolvedPack,
): LocalBindings {
  const scopes = new Set(pack.freeReadScopes ?? [])
  const bindings: LocalBindings = new Map()
  if (scopes.size === 0) return bindings
  for (const match of matches) {
    for (const { name, node } of match.captures) {
      if (name !== 'local.name') continue
      let scope = node.parent
      while (scope && !scopes.has(scope.type)) scope = scope.parent
      if (!scope) continue
      const names = bindings.get(scope.id) ?? new Set<string>()
      names.add(node.text)
      bindings.set(scope.id, names)
    }
  }
  return bindings
}

/** True when an enclosing scope (or one it is nested in) binds the name locally. */
function isBoundLocally(node: Node, locals: LocalBindings): boolean {
  for (let scope = node.parent; scope; scope = scope.parent) {
    if (locals.get(scope.id)?.has(node.text)) return true
  }
  return false
}

function isInside(node: Node, types: Set<string>): boolean {
  if (types.size === 0) return false
  for (let current = node.parent; current; current = current.parent) {
    if (types.has(current.type)) return true
  }
  return false
}

function truncate(text: string | null): string | null {
  if (!text || text.length <= MAX_QUALIFIER) return text
  return text.slice(0, MAX_QUALIFIER)
}

function enclosingSymbol(
  node: Node,
  enclosingByNode: Map<number, string>,
): string | null {
  for (let current = node.parent; current; current = current.parent) {
    const name = enclosingByNode.get(current.id)
    if (name) return name
  }
  return null
}

// ---------------------------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------------------------

/**
 * One import row per binding from `@import.*` and `@reexport.*` captures. A statement's
 * side-effect row (source only) is dropped when the same statement produced bindings.
 */
function collectImports(matches: QueryMatch[]): ImportFact[] {
  const rows = matches.map(importFromMatch).filter((row) => row !== null)
  const withBindings = new Set(
    rows
      .filter((row) => row.fact.kind !== 'side_effect')
      .map((row) => row.sourceIndex),
  )
  const seen = new Set<string>()
  const imports: ImportFact[] = []
  for (const { fact, sourceIndex } of rows) {
    if (fact.kind === 'side_effect' && withBindings.has(sourceIndex)) continue
    const key = `${fact.kind}:${fact.localName}:${fact.importedName}:${sourceIndex}`
    if (seen.has(key)) continue
    seen.add(key)
    imports.push(fact)
  }
  return imports.sort((a, b) => a.line - b.line)
}

type ImportRow = { fact: ImportFact; sourceIndex: number }

function importFromMatch(match: QueryMatch): ImportRow | null {
  const line =
    Math.min(...match.captures.map((c) => c.node.startPosition.row)) + 1
  const importSource = capture(match, 'import.source')
  if (importSource) {
    const sourceModule = unquote(importSource.text)
    const name = capture(match, 'import.name')?.text
    const alias = capture(match, 'import.alias')?.text
    const defaultName = capture(match, 'import.default')?.text
    const namespace = capture(match, 'import.namespace')?.text
    const row = (fact: ImportFact) => ({
      fact,
      sourceIndex: importSource.startIndex,
    })
    if (capture(match, 'import.wildcard'))
      return row(binding('*', '*', sourceModule, 'glob', line))
    if (defaultName)
      return row(binding(defaultName, 'default', sourceModule, 'default', line))
    if (namespace)
      return row(binding(namespace, '*', sourceModule, 'namespace', line))
    if (name)
      return row(binding(alias ?? name, name, sourceModule, 'named', line))
    return row(binding('', null, sourceModule, 'side_effect', line))
  }
  const reexportSource = capture(match, 'reexport.source')
  if (!reexportSource) return null
  const sourceModule = unquote(reexportSource.text)
  const name = capture(match, 'reexport.name')?.text
  const alias = capture(match, 'reexport.alias')?.text
  const namespace = capture(match, 'reexport.namespace')?.text
  const row = (fact: ImportFact) => ({
    fact,
    sourceIndex: reexportSource.startIndex,
  })
  if (namespace)
    return row(
      binding(namespace, '*', sourceModule, 'reexport_namespace', line),
    )
  if (name)
    return row(binding(alias ?? name, name, sourceModule, 'reexport', line))
  return row(binding('*', '*', sourceModule, 'reexport_all', line))
}

function binding(
  localName: string,
  importedName: string | null,
  sourceModule: string,
  kind: string,
  line: number,
): ImportFact {
  return { localName, importedName, sourceModule, kind, line }
}

/** Strips matching quotes (and template backticks) from a string literal. */
export function unquote(text: string): string {
  const match = /^(['"`])([\s\S]*)\1$/.exec(text)
  return match ? match[2]! : text
}

// ---------------------------------------------------------------------------------------------
// Syntax errors
// ---------------------------------------------------------------------------------------------

/** `3 syntax errors, first at 12:5` when the parse needed error recovery, else null. */
function syntaxWarning(root: Node): string | null {
  if (!root.hasError) return null
  const errors: Node[] = []
  const visit = (node: Node) => {
    if (errors.length >= 100) return
    if (node.isError || node.isMissing) {
      errors.push(node)
      return
    }
    if (!node.hasError) return
    for (const child of node.children) if (child) visit(child)
  }
  visit(root)
  const first = errors[0]
  if (!first) return 'syntax errors'
  const where = `${first.startPosition.row + 1}:${first.startPosition.column + 1}`
  const count = errors.length >= 100 ? '100+' : String(errors.length)
  return `${count} syntax error${errors.length === 1 ? '' : 's'}, first at ${where}`
}
