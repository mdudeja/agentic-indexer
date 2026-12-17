import type { SymbolFact } from 'src/store/schema'

/** How a declaration differs between two versions of a file. */
export type SymbolChangeKind = 'added' | 'removed' | 'signature' | 'body'

/** The fields a symbol diff compares; both stored rows and freshly extracted facts have them. */
export type ComparableSymbol = Pick<
  SymbolFact,
  'name' | 'qualifiedName' | 'kind' | 'signature' | 'contentHash' | 'nameLine'
>

export type SymbolChange = {
  qualifiedName: string
  name: string
  kind: string
  change: SymbolChangeKind
  /** Name line in the current file; in the old file for removed symbols. */
  line: number
}

/**
 * Declarations that differ between the old and current version of one file, keyed by
 * qualified name and kind (repeated keys, such as overloads, are paired in order). Moving a
 * declaration is not a change. A container whose only difference is a changed member is
 * not reported itself: its members are. Members of an added or removed container are
 * folded into it. Sorted by line.
 */
export function diffSymbols(
  oldSymbols: ComparableSymbol[],
  current: ComparableSymbol[],
): SymbolChange[] {
  const before = byKey(oldSymbols)
  const changes: SymbolChange[] = []
  for (const [key, now] of byKey(current)) {
    const earlier = before.get(key) ?? []
    now.forEach((symbol, i) => {
      const change = compare(earlier[i], symbol)
      if (change) changes.push(toChange(symbol, change))
    })
    earlier
      .slice(now.length)
      .forEach((symbol) => changes.push(toChange(symbol, 'removed')))
    before.delete(key)
  }
  for (const gone of before.values())
    gone.forEach((symbol) => changes.push(toChange(symbol, 'removed')))
  return foldMembers(withoutContainersOfChanges(changes)).sort(
    (a, b) => a.line - b.line || a.qualifiedName.localeCompare(b.qualifiedName),
  )
}

function compare(
  then: ComparableSymbol | undefined,
  now: ComparableSymbol,
): SymbolChangeKind | null {
  if (!then) return 'added'
  if (then.signature !== now.signature) return 'signature'
  if (then.contentHash !== now.contentHash) return 'body'
  return null
}

function toChange(
  symbol: ComparableSymbol,
  change: SymbolChangeKind,
): SymbolChange {
  return {
    qualifiedName: symbol.qualifiedName,
    name: symbol.name,
    kind: symbol.kind,
    change,
    line: symbol.nameLine,
  }
}

function byKey(symbols: ComparableSymbol[]): Map<string, ComparableSymbol[]> {
  const groups = new Map<string, ComparableSymbol[]>()
  for (const symbol of symbols) {
    const key = `${symbol.kind}\0${symbol.qualifiedName}`
    groups.set(key, [...(groups.get(key) ?? []), symbol])
  }
  return groups
}

/**
 * Drops `body` changes of declarations that contain another change: a container's text
 * includes its members, so its hash changes with theirs.
 */
function withoutContainersOfChanges(changes: SymbolChange[]): SymbolChange[] {
  return changes.filter(
    (change) =>
      change.change !== 'body' ||
      !changes.some((other) =>
        other.qualifiedName.startsWith(`${change.qualifiedName}.`),
      ),
  )
}

/** Drops members of added or removed containers: the container's own entry covers them. */
function foldMembers(changes: SymbolChange[]): SymbolChange[] {
  const whole = changes.filter(
    (c) => c.change === 'added' || c.change === 'removed',
  )
  return changes.filter(
    (change) =>
      !whole.some(
        (container) =>
          container.change === change.change &&
          change.qualifiedName.startsWith(`${container.qualifiedName}.`),
      ),
  )
}
