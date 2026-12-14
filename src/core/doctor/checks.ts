import type { ScannedFile } from './scan'
import { referencedModules, sameLanguageFamily, samePackage } from './oracles'
import type { MentionScan } from './scan'
import { isSearchableName } from './textScan'
import type {
  Example,
  IndexedFileInfo,
  IndexReader,
  TargetResult,
} from './types'

/** One target's outcome plus examples and context notes. */
export type CheckResult = {
  target: TargetResult
  examples: Example[]
  notes: string[]
}

/** Minimum recall targets from the plan's *Verification* section. */
export const EXPORT_RECALL_TARGET = 0.99
export const USAGE_RECALL_TARGET = 0.97

/** A symbol whose usages are measured: an exported declaration found by the oracle. */
export type UsageTarget = { filePath: string; name: string; line: number }

/** Formats a ratio as `87.1% (913/1048)`. */
export function formatRatio(hits: number, total: number): string {
  if (total === 0) return 'n/a (0/0)'
  return `${((hits / total) * 100).toFixed(1)}% (${hits}/${total})`
}

/** Builds a target that must be zero. */
function zeroTarget(id: string, label: string, count: number): TargetResult {
  return { id, label, value: String(count), target: '0', pass: count === 0 }
}

/** Builds a target that requires a minimum ratio; an empty denominator passes. */
function ratioTarget(
  id: string,
  label: string,
  hits: number,
  total: number,
  min: number,
): TargetResult {
  return {
    id,
    label,
    value: formatRatio(hits, total),
    target: `≥ ${(min * 100).toFixed(0)}%`,
    pass: total === 0 || hits / total >= min,
  }
}

/** Ghost files: indexed paths that are gone from disk, now ignored, or should have been skipped as binary or oversized. */
export function checkGhostFiles(
  indexedFiles: IndexedFileInfo[],
  scansByPath: Map<string, ScannedFile>,
  existingOnDisk: ReadonlySet<string>,
): CheckResult {
  const examples: Example[] = []
  for (const file of indexedFiles) {
    const scan = scansByPath.get(file.path)
    if (!scan) {
      const detail = existingOnDisk.has(file.path) ? 'ignored' : 'deleted'
      examples.push({ location: file.path, detail })
      continue
    }
    if (scan.content === 'text' || file.status === 'skipped') continue
    examples.push({
      location: file.path,
      detail: `${scan.content}, not marked skipped`,
    })
  }
  return {
    target: zeroTarget('ghost_files', 'Ghost files', examples.length),
    examples,
    notes: [],
  }
}

/** Workspace files the index does not know about at all. */
export function checkUnindexedFiles(scans: ScannedFile[]): CheckResult {
  const missing = scans.filter((scan) => !scan.indexed)
  const firstClass = missing.filter((scan) => scan.firstClass).length
  return {
    target: zeroTarget(
      'unindexed_files',
      'Workspace files missing from index',
      missing.length,
    ),
    examples: missing.map((scan) => ({
      location: scan.path,
      detail: scan.content,
    })),
    notes: missing.length
      ? [`${firstClass} of the missing files are first-class source files.`]
      : [],
  }
}

/** Indexed text files whose content no longer matches the stored hash. */
export function checkHashMismatches(scans: ScannedFile[]): CheckResult {
  const stale = scans.filter((scan) => scan.hashMatches === false)
  return {
    target: zeroTarget('hash_mismatches', 'Hash mismatches', stale.length),
    examples: stale.map((scan) => ({ location: scan.path })),
    notes: [],
  }
}

/** Symbols at the wrong line in files the index believes are fresh. */
export function checkStaleSymbols(scans: ScannedFile[]): CheckResult {
  const examples = scans.flatMap((scan) =>
    scan.staleSymbols.map((symbol) => ({
      location: `${scan.path}:${symbol.line}`,
      detail: symbol.name,
    })),
  )
  const checkedFiles = scans.filter((scan) => scan.hashMatches === true).length
  return {
    target: zeroTarget(
      'stale_symbols',
      'Symbols at wrong line in fresh files',
      examples.length,
    ),
    examples,
    notes: [`Position check covered ${checkedFiles} files whose hash matches.`],
  }
}

/** Rows that change when fresh files are re-extracted with the current extractor. */
export function checkReextractDiffs(
  scans: ScannedFile[],
  reader: IndexReader,
): CheckResult {
  const target = zeroTarget('reextract_diffs', 'Re-extract diffs', 0)
  if (!reader.reextractDiff) {
    return {
      target: {
        ...target,
        value: '-',
        pass: true,
        unavailable: 'index cannot be re-extracted',
      },
      examples: [],
      notes: [],
    }
  }
  const differing = scans.filter((scan) => (scan.reextractDiff ?? 0) > 0)
  const total = differing.reduce((sum, scan) => sum + scan.reextractDiff!, 0)
  return {
    target: zeroTarget('reextract_diffs', 'Re-extract diffs', total),
    examples: differing.map((scan) => ({
      location: scan.path,
      detail: `${scan.reextractDiff} rows`,
    })),
    notes: [],
  }
}

/** Indexed first-class files with no symbols although the oracle sees declarations. */
export function checkFilesWithoutSymbols(scans: ScannedFile[]): CheckResult {
  const indexedSource = scans.filter(
    (scan) => scan.firstClass && scan.content === 'text' && scan.indexed,
  )
  const empty = indexedSource.filter((scan) => scan.symbols.length === 0)
  const missing = empty.filter((scan) => scan.declarations.length > 0)
  return {
    target: zeroTarget(
      'files_without_symbols',
      'Source files without symbols (oracle finds declarations)',
      missing.length,
    ),
    examples: missing.map((scan) => ({
      location: scan.path,
      detail: `${scan.declarations.length} declarations`,
    })),
    notes: [
      `${empty.length} of ${indexedSource.length} indexed source files have no symbols; ${empty.length - missing.length} of those look genuinely empty.`,
    ],
  }
}

/** Share of exported declarations (oracle) that the index has as a symbol in the same file. */
export function checkExportRecall(scans: ScannedFile[]): CheckResult {
  const examples: Example[] = []
  let total = 0
  for (const scan of scans) {
    const names = new Set(scan.symbols.map((symbol) => symbol.name))
    for (const declaration of scan.declarations) {
      if (!declaration.exported) continue
      total++
      if (names.has(declaration.name)) continue
      examples.push({
        location: `${scan.path}:${declaration.line}`,
        detail: declaration.name,
      })
    }
  }
  return {
    target: ratioTarget(
      'export_recall',
      'Exported-declaration recall',
      total - examples.length,
      total,
      EXPORT_RECALL_TARGET,
    ),
    examples,
    notes: [],
  }
}

/**
 * Lists the exported declarations whose usages are measured, one per (file, name).
 * Unexported Go names are not measured: as words they collide with locals, comments and
 * strings in sibling files (`day := ...`, "record attendance"), which a line-based oracle
 * cannot tell apart from uses.
 */
export function usageTargets(scans: ScannedFile[]): UsageTarget[] {
  const seen = new Set<string>()
  const targets: UsageTarget[] = []
  for (const scan of scans) {
    for (const declaration of scan.declarations) {
      if (!declaration.exported || declaration.member) continue
      if (!isSearchableName(declaration.name)) continue
      const key = `${scan.path}#${declaration.name}`
      if (seen.has(key)) continue
      seen.add(key)
      targets.push({
        filePath: scan.path,
        name: declaration.name,
        line: declaration.line,
      })
    }
  }
  return targets
}

/** Maps each declared name to the files that declare it (any declaration, exported or not). */
export function declaringFiles(scans: ScannedFile[]): Map<string, Set<string>> {
  const byName = new Map<string, Set<string>>()
  for (const scan of scans) {
    for (const declaration of scan.declarations) {
      const set = byName.get(declaration.name) ?? new Set<string>()
      set.add(scan.path)
      byName.set(declaration.name, set)
    }
  }
  return byName
}

/**
 * Usage recall: for each exported declaration, the files that use it by text alone, versus
 * the files the index links to the symbol, over (symbol, file) pairs.
 *
 * A file counts as a text user when it mentions the name as a word, does not declare the same
 * name itself, and refers to the defining module or package: an import path naming the
 * module's file or directory, or the same package directory (Go). Without that last condition
 * every same-named symbol elsewhere (`New`, `Service`, `Props`) would count as a usage.
 * Same-name references the index could not link are reported in a note, not counted.
 */
export async function checkUsageRecall(
  targets: UsageTarget[],
  scan: MentionScan,
  declaredBy: Map<string, Set<string>>,
  reader: IndexReader,
): Promise<CheckResult> {
  const examples: Example[] = []
  let textPairs = 0
  let hitPairs = 0
  let nameOnlyPairs = 0
  let unbackedPairs = 0
  let symbolsWithUsers = 0
  const { mentions } = scan
  for (const target of targets) {
    const declarers = declaredBy.get(target.name) ?? new Set<string>()
    const textUsers = [...(mentions.get(target.name) ?? [])].filter((path) =>
      usesByText(path, target, declarers, scan),
    )
    if (textUsers.length === 0) continue
    const indexUsers = new Set(await reader.usageFiles(target))
    indexUsers.delete(target.filePath)
    const nameOnly = reader.nameOnlyFiles
      ? await reader.nameOnlyFiles(target)
      : new Set<string>()
    const hits = textUsers.filter((path) => indexUsers.has(path)).length
    textPairs += textUsers.length
    hitPairs += hits
    nameOnlyPairs += textUsers.filter(
      (path) => !indexUsers.has(path) && nameOnly.has(path),
    ).length
    unbackedPairs += [...indexUsers].filter(
      (path) => !mentions.get(target.name)?.has(path),
    ).length
    symbolsWithUsers++
    if (hits > 0) continue
    examples.push({
      location: `${target.filePath}:${target.line}`,
      detail: `${target.name}: 0 of ${textUsers.length} using files found`,
    })
  }
  const notes = [
    `${targets.length} exported symbols measured; ${symbolsWithUsers} are used by text in other files (name mentioned and defining module imported, or same package); ${examples.length} of those get no usage from the index.`,
    `${unbackedPairs} (symbol, file) usages reported by the index have no word-boundary mention in that file.`,
  ]
  if (reader.nameOnlyFiles && textPairs > 0)
    notes.push(
      `${nameOnlyPairs} more (symbol, file) pairs have a same-name reference the index could not link (${formatRatio(hitPairs + nameOnlyPairs, textPairs)} counting those).`,
    )
  return {
    target: ratioTarget(
      'usage_recall',
      'Usage recall vs word-boundary search',
      hitPairs,
      textPairs,
      USAGE_RECALL_TARGET,
    ),
    examples,
    notes,
  }
}

/**
 * True when `path` uses `target` by text alone: it is in the same language family, is not
 * the defining file, does not declare the name itself (in Go: its package does not), and
 * either shares the target's package (Go: with an unqualified mention) or imports the
 * defining module in a way that reaches the name: by name (`import { Name }`, `from m import
 * Name`, `use m::{Name}`), or as a namespace used as `ns.Name` (Go packages always).
 */
function usesByText(
  path: string,
  target: UsageTarget,
  declarers: Set<string>,
  scan: MentionScan,
): boolean {
  if (path === target.filePath || declarers.has(path)) return false
  if (!sameLanguageFamily(path, target.filePath)) return false
  if (samePackage(path, target.filePath))
    return scan.bareByFile.get(path)?.has(target.name) ?? false
  if ([...declarers].some((declarer) => samePackage(declarer, path)))
    return false
  const qualified = scan.qualifiedByFile.get(path)
  return referencedModules(
    path,
    scan.modulesByFile.get(path) ?? [],
    target.filePath,
  ).some(
    (ref) =>
      ref.names.includes(target.name) ||
      (ref.alias !== null &&
        (qualified?.has(`${ref.alias}.${target.name}`) ?? false)),
  )
}
