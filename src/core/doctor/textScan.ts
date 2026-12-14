/** Identifier-like tokens across the first-class languages (`$` for JS). */
const IDENTIFIER = /[A-Za-z_$][\w$]*/g

/** Returns true when the name is a plain identifier that a word-boundary text search can look for. */
export function isSearchableName(name: string): boolean {
  return /^[A-Za-z_$][\w$]*$/.test(name)
}

/** Returns true when `name` occurs on `line` as a whole identifier (not as part of a longer one). */
export function containsWord(line: string, name: string): boolean {
  for (const match of line.matchAll(IDENTIFIER)) {
    if (match[0] === name) return true
  }
  return false
}

/** Returns which of `names` occur in `text` as whole identifiers. */
export function mentionedNames(
  text: string,
  names: ReadonlySet<string>,
): Set<string> {
  const found = new Set<string>()
  for (const match of text.matchAll(IDENTIFIER)) {
    if (names.has(match[0])) found.add(match[0])
  }
  return found
}

const QUALIFIED = /([A-Za-z_$][\w$]*)(?:\.|::)([A-Za-z_$][\w$]*)/g

/** `qualifier.name` (or `qualifier::name`) pairs in `text` whose name is one of `names`, as `qualifier.name`. */
export function qualifiedMentions(
  text: string,
  names: ReadonlySet<string>,
): Set<string> {
  const found = new Set<string>()
  for (const match of text.matchAll(QUALIFIED)) {
    if (names.has(match[2]!)) found.add(`${match[1]}.${match[2]}`)
  }
  return found
}

/** Which of `names` occur at least once unqualified (not right after a `.`). */
export function bareMentions(
  text: string,
  names: ReadonlySet<string>,
): Set<string> {
  const found = new Set<string>()
  for (const match of text.matchAll(IDENTIFIER)) {
    if (!names.has(match[0])) continue
    const before = text.slice(Math.max(0, match.index! - 2), match.index!)
    if (before.endsWith('.') || before === '::') continue
    found.add(match[0])
  }
  return found
}
