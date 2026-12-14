import type { Declaration } from './types'

/**
 * Doctor oracles: line-based regexes that find top-level declarations without tree-sitter.
 *
 * They are deliberately independent of the language packs. If the oracle came from the pack's
 * query, doctor would be grading the extractor against itself. They are approximations
 * (no comment or string awareness) tuned to under-report rather than over-report, so a recall
 * miss is almost always a real index miss.
 */
/** One module a file refers to: `name` is compared with the defining file's stem or directory. */
export type ModuleRef = {
  name: string
  /** Full import path (Go: compared by directory suffix). */
  spec: string
  /** Name the module itself is bound to (`import * as m`, `import m`, Go package or alias); used as `alias.Name`. */
  alias: string | null
  /** Names imported from the module by name (`{ a, b as c }` gives `a`, `b`). */
  names: string[]
}

type Oracle = {
  id: string
  extensions: string[]
  findDeclarations(lines: string[]): Declaration[]
  /** Modules the file refers to, from its import statements. */
  moduleReferences(text: string): ModuleRef[]
  /** True when files in the same directory share names without imports (Go packages). */
  directoryIsPackage?: boolean
}

const JS_DECLARATION =
  /^(export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const\s+enum|function\*?|class|interface|type|enum|const|let|var|namespace)\s+([A-Za-z_$][\w$]*)/

const PYTHON_DECLARATION = /^(?:async\s+def|def|class)\s+([A-Za-z_]\w*)/
const PYTHON_CONSTANT = /^([A-Z][A-Z0-9_]*)\s*(?::[^=]+)?=(?!=)/

const GO_FUNC = /^func\s+(\([^)]*\)\s*)?([A-Za-z_]\w*)/
const GO_TYPE_OR_VALUE = /^(?:type|var|const)\s+([A-Za-z_]\w*)/

const RUST_DECLARATION =
  /^\s*(pub(?:\([^)]*\))?\s+)?(?:default\s+)?(?:async\s+)?(?:const\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?(?:fn|struct|enum|trait|type|const|static|mod|union)\s+(?:mut\s+)?([A-Za-z_]\w*)/

const ORACLES: Oracle[] = [
  {
    id: 'js-family',
    extensions: ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'],
    moduleReferences: jsModuleReferences,
    findDeclarations: (lines) =>
      matchLines(lines, JS_DECLARATION, (m) => ({
        name: m[2]!,
        exported: Boolean(m[1]),
      })),
  },
  {
    id: 'python',
    extensions: ['py', 'pyi'],
    moduleReferences: pythonModuleReferences,
    findDeclarations: (lines) => [
      ...matchLines(lines, PYTHON_DECLARATION, (m) => pythonDeclaration(m[1]!)),
      ...matchLines(lines, PYTHON_CONSTANT, (m) => pythonDeclaration(m[1]!)),
    ],
  },
  {
    id: 'go',
    extensions: ['go'],
    moduleReferences: goModuleReferences,
    directoryIsPackage: true,
    findDeclarations: (lines) => [
      ...matchLines(lines, GO_FUNC, (m) => ({
        ...goDeclaration(m[2]!),
        ...(m[1] ? { member: true } : {}),
      })),
      ...matchLines(lines, GO_TYPE_OR_VALUE, (m) => goDeclaration(m[1]!)),
      ...goGroupedDeclarations(lines),
    ],
  },
  {
    id: 'rust',
    extensions: ['rs'],
    moduleReferences: rustModuleReferences,
    findDeclarations: (lines) =>
      matchLines(lines, RUST_DECLARATION, (m) => ({
        name: m[2]!,
        exported: Boolean(m[1]),
        ...(/^\s/.test(m[0]) ? { member: true } : {}),
      })),
  },
]

const ORACLE_BY_EXTENSION = new Map(
  ORACLES.flatMap((oracle) =>
    oracle.extensions.map((ext) => [ext, oracle] as const),
  ),
)

/** Returns the oracle for a path, or null when the file is not in a first-class language. */
function oracleFor(path: string): Oracle | null {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return null
  return ORACLE_BY_EXTENSION.get(path.slice(dot + 1).toLowerCase()) ?? null
}

/** Returns true when the path belongs to a first-class language (one doctor has an oracle for). */
export function isFirstClassPath(path: string): boolean {
  return oracleFor(path) !== null
}

/** Finds the top-level declarations of a first-class-language file; returns [] for other files. Results are sorted by line. */
export function findDeclarations(path: string, source: string): Declaration[] {
  const oracle = oracleFor(path)
  if (!oracle) return []
  return oracle
    .findDeclarations(source.split(/\r?\n/))
    .sort((a, b) => a.line - b.line)
}

/** Applies a regex to every line and maps matches to declarations with 1-based lines. */
function matchLines(
  lines: string[],
  pattern: RegExp,
  toDeclaration: (match: RegExpExecArray) => Omit<Declaration, 'line'>,
): Declaration[] {
  const found: Declaration[] = []
  lines.forEach((text, index) => {
    const match = pattern.exec(text)
    if (!match) return
    found.push({ ...toDeclaration(match), line: index + 1 })
  })
  return found
}

/** Python has no export keyword; a leading underscore marks a name private. */
function pythonDeclaration(name: string): Omit<Declaration, 'line'> {
  return { name, exported: !name.startsWith('_') }
}

const GO_GROUP_START = /^(?:type|var|const)\s*\($/
/** A spec in a top-level group: `\tName`, `\tName Type = x`, `\ta, b = 1, 2`. */
const GO_GROUP_SPEC = /^\t([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)(?=\s|$)/

/**
 * Names declared in top-level `const (`, `var (` and `type (` groups, one tab deep. Groups
 * inside functions are indented, so they never match.
 */
function goGroupedDeclarations(lines: string[]): Declaration[] {
  const found: Declaration[] = []
  let inGroup = false
  lines.forEach((text, index) => {
    if (!inGroup) {
      inGroup = GO_GROUP_START.test(text)
      return
    }
    if (text.startsWith(')')) {
      inGroup = false
      return
    }
    const spec = GO_GROUP_SPEC.exec(text)
    if (!spec) return
    for (const name of spec[1]!.split(/\s*,\s*/))
      if (name !== '_') found.push({ ...goDeclaration(name), line: index + 1 })
  })
  return found
}

/** Go exports capitalised names. */
function goDeclaration(name: string): Omit<Declaration, 'line'> {
  return { name, exported: /^[A-Z]/.test(name) }
}

// ---------------------------------------------------------------------------------------------
// Module references: which modules or packages a file refers to, by text alone
// ---------------------------------------------------------------------------------------------

/** File stems that name their directory rather than themselves. */
const GENERIC_STEMS = new Set(['index', 'mod', '__init__', 'lib', 'main'])

/**
 * Names under which other files refer to the module defined by `path`: its directory name
 * (package, barrel or index import) and, unless generic, its own file stem.
 */
export function moduleNamesOf(path: string): string[] {
  const parts = path.split('/')
  const stem = (parts.at(-1) ?? '').replace(/\.[^.]+$/, '')
  const dir = parts.at(-2)
  return [...(GENERIC_STEMS.has(stem) ? [] : [stem]), ...(dir ? [dir] : [])]
}

/** Modules a first-class file refers to; empty for other files. */
export function moduleReferences(path: string, text: string): ModuleRef[] {
  return oracleFor(path)?.moduleReferences(text) ?? []
}

/** True when `a` and `b` are in the same directory of a language whose directories are packages. */
export function samePackage(a: string, b: string): boolean {
  const oracle = oracleFor(a)
  if (!oracle?.directoryIsPackage || oracleFor(b) !== oracle) return false
  return (
    a.slice(0, a.lastIndexOf('/') + 1) === b.slice(0, b.lastIndexOf('/') + 1)
  )
}

/** True when both paths are handled by the same oracle (one language family). */
export function sameLanguageFamily(a: string, b: string): boolean {
  const oracle = oracleFor(a)
  return oracle !== null && oracle === oracleFor(b)
}

/** True for languages where a file's package is its directory (Go). */
export function isPackageLanguage(path: string): boolean {
  return oracleFor(path)?.directoryIsPackage ?? false
}

/**
 * The references by which `userPath` imports the module that defines `targetPath`. Names are
 * compared with the target's stem or directory; Go import paths must also end with the
 * target's last two directory segments, so `access/generated` is not `reports/generated`.
 */
export function referencedModules(
  userPath: string,
  refs: ModuleRef[],
  targetPath: string,
): ModuleRef[] {
  const names = moduleNamesOf(targetPath)
  const packageLanguage = isPackageLanguage(userPath)
  return refs.filter(
    (ref) =>
      names.includes(ref.name) &&
      (!packageLanguage || importPathMatches(ref.spec, targetPath)),
  )
}

function importPathMatches(spec: string, targetPath: string): boolean {
  const dirs = targetPath.split('/').slice(0, -1)
  const tail = dirs.slice(-2).join('/')
  return spec === tail || spec.endsWith(`/${tail}`)
}

/** Last segment of a module specifier, without its extension. */
function lastSegment(spec: string, separator: string | RegExp): string {
  const last = spec.split(separator).filter(Boolean).at(-1) ?? ''
  return last.replace(/\.[A-Za-z0-9]+$/, '')
}

function moduleRef(
  name: string,
  spec: string,
  alias: string | null,
  names: string[] = [],
): ModuleRef {
  return { name, spec, alias, names }
}

/** `a, b as c, type d` → `['a', 'b', 'd']` (imported names, not local aliases). */
function namedList(list: string): string[] {
  return list
    .split(',')
    .map((item) =>
      item
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+|\s*:\s*/)[0]!
        .trim(),
    )
    .filter((name) => /^[A-Za-z_$][\w$]*$/.test(name))
}

const JS_IMPORT =
  /\bimport\s+(?:type\s+)?([^'"`;]*?)\s*\bfrom\s*(['"`])([^'"`\n]+)\2/g
const JS_EXPORT_FROM =
  /\bexport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*(['"`])([^'"`\n]+)\2/g
const JS_REQUIRE =
  /\b(?:const|let|var)\s+(\{[^}]*\}|[A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*(['"`])([^'"`\n]+)\2/g
const JS_EXPORT_STAR =
  /\bexport\s+(?:type\s+)?\*(?:\s+as\s+[A-Za-z_$][\w$]*)?\s+from\s*(['"`])([^'"`\n]+)\1/g
const JS_BARE = /(?:^\s*import\s+|\bimport\s*\(\s*)(['"`])([^'"`\n]+)\1/gm

/** Import, export-from and require statements with the names they bind. */
function jsModuleReferences(text: string): ModuleRef[] {
  const refs: ModuleRef[] = []
  for (const m of text.matchAll(JS_IMPORT)) {
    const clause = m[1]!
    const braces = /\{([^}]*)\}/.exec(clause)?.[1]
    const namespace = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(clause)?.[1] ?? null
    refs.push(
      moduleRef(
        lastSegment(m[3]!, '/'),
        m[3]!,
        namespace,
        braces ? namedList(braces) : [],
      ),
    )
  }
  for (const m of text.matchAll(JS_EXPORT_FROM))
    refs.push(moduleRef(lastSegment(m[3]!, '/'), m[3]!, null, namedList(m[1]!)))
  for (const m of text.matchAll(JS_REQUIRE)) {
    const binding = m[1]!
    const destructured = binding.startsWith('{')
    refs.push(
      moduleRef(
        lastSegment(m[3]!, '/'),
        m[3]!,
        destructured ? null : binding,
        destructured ? namedList(binding.slice(1, -1)) : [],
      ),
    )
  }
  for (const m of text.matchAll(JS_EXPORT_STAR))
    refs.push(moduleRef(lastSegment(m[2]!, '/'), m[2]!, null))
  for (const m of text.matchAll(JS_BARE))
    refs.push(moduleRef(lastSegment(m[2]!, '/'), m[2]!, null))
  return refs
}

const PYTHON_FROM = /^\s*from\s+([.\w]+)\s+import\s+\(?([^)\n]+)/gm
const PYTHON_IMPORT =
  /^\s*import\s+([\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*)/gm

/**
 * `from a.b import c` binds `c` from `b` (and `c` may itself be a submodule, bound as a
 * namespace); `import a.b [as x]` binds the module `b` as `x` (or `b`).
 */
function pythonModuleReferences(text: string): ModuleRef[] {
  const refs: ModuleRef[] = []
  for (const match of text.matchAll(PYTHON_FROM)) {
    const names = namedList(match[2]!)
    refs.push(moduleRef(lastSegment(match[1]!, '.'), match[1]!, null, names))
    for (const name of names)
      refs.push(moduleRef(name, `${match[1]}.${name}`, name))
  }
  for (const match of text.matchAll(PYTHON_IMPORT)) {
    for (const item of match[1]!.split(',')) {
      const [spec, , alias] = item.trim().split(/\s+/)
      const name = lastSegment(spec!, '.')
      refs.push(moduleRef(name, spec!, alias ?? name))
    }
  }
  return refs
}

const GO_IMPORT_BLOCK = /^import\s*\(([\s\S]*?)^\)/gm
const GO_IMPORT_LINE = /^import\s+((?:[\w.]+\s+)?"[^"]+")/gm
const GO_IMPORT_SPEC = /(?:([\w.]+)\s+)?"([^"]+)"/g

/** Each import path and the name its package is bound to (alias, or the last segment). */
function goModuleReferences(text: string): ModuleRef[] {
  const refs: ModuleRef[] = []
  const add = (source: string) => {
    for (const m of source.matchAll(GO_IMPORT_SPEC)) {
      const name = lastSegment(m[2]!, '/')
      const alias = m[1] && m[1] !== '_' && m[1] !== '.' ? m[1] : name
      refs.push(moduleRef(name, m[2]!, alias))
    }
  }
  for (const block of text.matchAll(GO_IMPORT_BLOCK)) add(block[1]!)
  for (const line of text.matchAll(GO_IMPORT_LINE)) add(line[1]!)
  return refs
}

const RUST_USE = /\buse\s+([\w:]+?)(::\{([^}]*)\}|::\*)?\s*;/g
const RUST_MOD = /\bmod\s+(\w+)\s*;/g

/**
 * `use a::b::c;` binds `c` from module `b`; `use a::b::{c, d};` binds `c` and `d` from `b`;
 * `use a::b::*;` binds nothing by name. Every module segment is also usable as `b::Name`.
 */
function rustModuleReferences(text: string): ModuleRef[] {
  const refs: ModuleRef[] = []
  for (const m of text.matchAll(RUST_USE)) {
    const segments = m[1]!.split('::').filter(Boolean)
    const list = m[3]
    const glob = m[2] === '::*'
    const names =
      list !== undefined ? namedList(list) : glob ? [] : segments.slice(-1)
    const modules =
      list !== undefined || glob ? segments : segments.slice(0, -1)
    for (const module of modules)
      refs.push(moduleRef(module, m[1]!, module, names))
    if (list === undefined && !glob) {
      const last = segments.at(-1)!
      refs.push(moduleRef(last, m[1]!, last))
    }
  }
  for (const m of text.matchAll(RUST_MOD))
    refs.push(moduleRef(m[1]!, `self::${m[1]}`, m[1]!))
  return refs
}
