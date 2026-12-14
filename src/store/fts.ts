/** Splits an identifier into lower-case words: `getHTTPServer_v2` → `get http server v 2`. */
export function splitIdentifier(identifier: string): string[] {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([A-Za-z])([0-9])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase())
}

/** Text indexed for a symbol name: the name itself plus its words, so both `getUserName` and `user name` match. */
export function nameTerms(name: string): string {
  const words = splitIdentifier(name)
  return [name, ...words].join(' ')
}

/** Turns free text into an FTS5 query that matches documents containing every word as a prefix. */
export function toFtsQuery(text: string): string | null {
  const words = text.split(/\s+/).flatMap(splitIdentifier)
  if (words.length === 0) return null
  return words.map((word) => `"${word}"*`).join(' ')
}
