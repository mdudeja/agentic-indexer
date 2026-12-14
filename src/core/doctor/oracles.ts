import type { Declaration } from './types'

/**
 * Doctor oracles: line-based regexes that find top-level declarations without tree-sitter.
 *
 * They are deliberately independent of the language packs. If the oracle came from the pack's
 * query, doctor would be grading the extractor against itself. They are approximations
 * (no comment or string awareness) tuned to under-report rather than over-report, so a recall
 * miss is almost always a real index miss.
 */
type Oracle = {
  id: string
  extensions: string[]
  findDeclarations(lines: string[]): Declaration[]
}

const JS_DECLARATION =
  /^(export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const\s+enum|function\*?|class|interface|type|enum|const|let|var|namespace)\s+([A-Za-z_$][\w$]*)/

const PYTHON_DECLARATION = /^(?:async\s+def|def|class)\s+([A-Za-z_]\w*)/
const PYTHON_CONSTANT = /^([A-Z][A-Z0-9_]*)\s*(?::[^=]+)?=(?!=)/

const GO_FUNC = /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/
const GO_TYPE_OR_VALUE = /^(?:type|var|const)\s+([A-Za-z_]\w*)/

const RUST_DECLARATION =
  /^\s*(pub(?:\([^)]*\))?\s+)?(?:default\s+)?(?:async\s+)?(?:const\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?(?:fn|struct|enum|trait|type|const|static|mod|union)\s+(?:mut\s+)?([A-Za-z_]\w*)/

const ORACLES: Oracle[] = [
  {
    id: 'js-family',
    extensions: ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'],
    findDeclarations: (lines) =>
      matchLines(lines, JS_DECLARATION, (m) => ({
        name: m[2]!,
        exported: Boolean(m[1]),
      })),
  },
  {
    id: 'python',
    extensions: ['py', 'pyi'],
    findDeclarations: (lines) => [
      ...matchLines(lines, PYTHON_DECLARATION, (m) => pythonDeclaration(m[1]!)),
      ...matchLines(lines, PYTHON_CONSTANT, (m) => pythonDeclaration(m[1]!)),
    ],
  },
  {
    id: 'go',
    extensions: ['go'],
    findDeclarations: (lines) => [
      ...matchLines(lines, GO_FUNC, (m) => goDeclaration(m[1]!)),
      ...matchLines(lines, GO_TYPE_OR_VALUE, (m) => goDeclaration(m[1]!)),
    ],
  },
  {
    id: 'rust',
    extensions: ['rs'],
    findDeclarations: (lines) =>
      matchLines(lines, RUST_DECLARATION, (m) => ({
        name: m[2]!,
        exported: Boolean(m[1]),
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

/** Go exports capitalised names. */
function goDeclaration(name: string): Omit<Declaration, 'line'> {
  return { name, exported: /^[A-Z]/.test(name) }
}
