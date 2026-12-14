import type { SymbolRow } from 'src/store/schema'
import type { SummaryPrompt } from './providers'

/** Fixed instructions: identical for every call. */
export const SUMMARY_SYSTEM_PROMPT = [
  'You write one-line doc comments for code declarations. Engineers and coding agents read them in an index, next to the declaration name and signature, to decide whether to open the code.',
  '',
  'Rules:',
  '- Write one sentence of about 25 words or fewer.',
  '- Start with a verb ("Loads", "Returns", "Tracks"). For a class or type, say what one instance represents ("Holds", "Describes").',
  '- Say what the declaration is for, plus anything a caller would not guess from the name and signature: side effects, error behaviour, units, ordering, caching.',
  '- Do not repeat the name, the parameter list or the return type.',
  '- Plain text only: no markdown, quotes, code fences or comment markers.',
  '- If the name and signature already say everything (a trivial getter, a re-export, a one-line wrapper), answer exactly SKIP.',
].join('\n')

/** What the prompt needs to know about one declaration. */
export type SummaryInput = {
  symbol: Pick<
    SymbolRow,
    'filePath' | 'name' | 'qualifiedName' | 'kind' | 'parent' | 'signature'
  >
  language: string
  /** The declaration's source text. */
  source: string
  /** Handles of declarations that call it (a few). */
  callers: string[]
}

const MAX_SOURCE_LINES = 120
const MAX_SOURCE_CHARS = 6000

/** System/user prompt for one declaration: path, enclosing symbol, signature, callers, truncated body. */
export function buildSummaryPrompt(input: SummaryInput): SummaryPrompt {
  const { symbol } = input
  const lines = [
    `Language: ${input.language}`,
    `File: ${symbol.filePath}`,
    `Declaration: ${symbol.kind} ${symbol.qualifiedName}${symbol.parent ? ` (member of ${symbol.parent})` : ''}`,
  ]
  if (symbol.signature) lines.push(`Signature: ${symbol.signature}`)
  if (input.callers.length)
    lines.push(`Called from: ${input.callers.join(', ')}`)
  lines.push('', 'Source:', '<source>', truncate(input.source), '</source>')
  return { system: SUMMARY_SYSTEM_PROMPT, user: lines.join('\n') }
}

function truncate(source: string): string {
  const lines = source.split('\n')
  let text = lines.slice(0, MAX_SOURCE_LINES).join('\n')
  if (text.length > MAX_SOURCE_CHARS) text = text.slice(0, MAX_SOURCE_CHARS)
  const shown = text.split('\n').length
  return shown < lines.length
    ? `${text}\n… (${lines.length - shown} more lines)`
    : text
}

/** A model answer after cleaning: a usable summary, a deliberate SKIP, or a rejection. */
export type CleanSummary =
  | { outcome: 'ok'; text: string }
  | { outcome: 'skip' }
  | { outcome: 'rejected'; reason: string }

/** Longest accepted summary, in characters (about twice the requested length). */
export const MAX_SUMMARY_CHARS = 300

/**
 * Cleans a model answer: drops reasoning tags, fences, comment markers and wrapping quotes,
 * and a leading restatement of the name. Rejects several paragraphs or over-long output.
 */
export function sanitizeSummary(raw: string, name: string): CleanSummary {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  if (/^SKIP\.?$/i.test(text)) return { outcome: 'skip' }
  text = text
    .split('\n')
    .filter((line) => !/^\s*```/.test(line))
    .map((line) =>
      line
        .replace(/^\s*(\/\*\*?|\*\/|\*|\/\/+|#+|"""|''')\s?/, '')
        .replace(/\s*(\*\/|"""|''')\s*$/, ''),
    )
    .join('\n')
    .trim()
  if (/\n\s*\n/.test(text))
    return { outcome: 'rejected', reason: 'more than one paragraph' }
  text = text.replace(/\s+/g, ' ').trim()
  text = text.replace(/^(["'`])([\s\S]*)\1$/, '$2').trim()
  const restated = new RegExp(
    `^\`?${escapeRegExp(name)}(\\(\\))?\`?\\s*(:|-|—|is|are)?\\s+`,
    'i',
  )
  text = text.replace(restated, '')
  if (!text) return { outcome: 'rejected', reason: 'empty' }
  if (/^SKIP\.?$/i.test(text)) return { outcome: 'skip' }
  if (text.length > MAX_SUMMARY_CHARS)
    return {
      outcome: 'rejected',
      reason: `longer than ${MAX_SUMMARY_CHARS} characters`,
    }
  text = text[0]!.toUpperCase() + text.slice(1)
  return { outcome: 'ok', text: /[.!?]$/.test(text) ? text : `${text}.` }
}

function escapeRegExp(text: string): string {
  return text.replace(/[$.*+?^(){}|[\]\\]/g, '\\$&')
}
