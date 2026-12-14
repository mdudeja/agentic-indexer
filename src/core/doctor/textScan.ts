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
