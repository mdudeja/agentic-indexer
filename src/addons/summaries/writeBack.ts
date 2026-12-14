import type { DocCommentStyle } from 'src/languages/types'
import type { SymbolRow } from 'src/store/schema'

/** A summary to insert above (or, for Python, inside) a declaration. */
export type Insertion = {
  symbol: Pick<SymbolRow, 'name' | 'startLine' | 'nameLine' | 'endLine'>
  text: string
}

export type InsertResult = {
  text: string
  written: Insertion[]
  skipped: { insertion: Insertion; reason: string }[]
}

const WRAP_COLUMN = 100

/**
 * Inserts doc comments into a file's text in the language's style, bottom-up so earlier
 * insertions don't shift later ones. A declaration that already has a comment directly above
 * it, or whose body can't be located, is skipped rather than guessed.
 */
export function insertDocComments(
  source: string,
  style: DocCommentStyle,
  insertions: Insertion[],
): InsertResult {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = source.split(eol)
  const result: InsertResult = { text: source, written: [], skipped: [] }
  const ordered = [...insertions].sort(
    (a, b) => b.symbol.startLine - a.symbol.startLine,
  )
  for (const insertion of ordered) {
    const placed =
      style.style === 'body-string'
        ? placeInBody(lines, insertion, style.quote)
        : placeAbove(lines, insertion, style)
    if (typeof placed === 'string') {
      result.skipped.push({ insertion, reason: placed })
      continue
    }
    lines.splice(placed.at, 0, ...placed.lines)
    result.written.push(insertion)
  }
  result.text = lines.join(eol)
  return result
}

type Placement = { at: number; lines: string[] }

const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|#|"""|''')|\*\/\s*$/

function placeAbove(
  lines: string[],
  { symbol, text }: Insertion,
  style: Extract<DocCommentStyle, { style: 'block' | 'line' }>,
): Placement | string {
  const at = symbol.startLine - 1
  const declaration = lines[at]
  if (declaration === undefined) return 'declaration line is out of range'
  if (at > 0 && COMMENT_LINE.test(lines[at - 1]!))
    return 'a comment is already directly above'
  const indent = declaration.match(/^\s*/)![0]
  if (style.style === 'line') {
    const width = WRAP_COLUMN - indent.length - style.prefix.length - 1
    return {
      at,
      lines: wrap(text, width).map((l) => `${indent}${style.prefix} ${l}`),
    }
  }
  const safe = text.replaceAll(style.close, style.close.split('').join(' '))
  const single = `${indent}${style.open} ${safe} ${style.close}`
  if (single.length <= WRAP_COLUMN) return { at, lines: [single] }
  const middle = ` ${style.close[0]}`
  return {
    at,
    lines: [
      `${indent}${style.open}`,
      ...wrap(safe, WRAP_COLUMN - indent.length - 3).map(
        (l) => `${indent}${middle} ${l}`,
      ),
      `${indent} ${style.close}`,
    ],
  }
}

/** Python: a docstring as the first statement of the body, at the body's indentation. */
function placeInBody(
  lines: string[],
  { symbol, text }: Insertion,
  quote: string,
): Placement | string {
  const last = symbol.endLine - 1
  let header = -1
  for (let i = symbol.nameLine - 1; i <= last; i++) {
    if (/:\s*(#.*)?$/.test(lines[i] ?? '')) {
      header = i
      break
    }
  }
  if (header < 0 || header >= last)
    return 'body not found (one-line definition?)'
  let first = header + 1
  while (first <= last && !(lines[first] ?? '').trim()) first++
  if (first > last) return 'body not found'
  const indent = lines[first]!.match(/^\s*/)![0]
  const safe = text.replaceAll(quote, quote[0]!)
  const wrapped = wrap(safe, WRAP_COLUMN - indent.length - quote.length * 2)
  const docLines =
    wrapped.length === 1
      ? [`${indent}${quote}${safe}${quote}`]
      : [
          `${indent}${quote}${wrapped[0]}`,
          ...wrapped.slice(1).map((l) => `${indent}${l}`),
          `${indent}${quote}`,
        ]
  return { at: header + 1, lines: docLines }
}

/** Greedy word wrap. */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = []
  let current = ''
  for (const word of text.split(/\s+/)) {
    if (current && current.length + 1 + word.length > Math.max(20, width)) {
      lines.push(current)
      current = word
    } else current = current ? `${current} ${word}` : word
  }
  if (current) lines.push(current)
  return lines
}
