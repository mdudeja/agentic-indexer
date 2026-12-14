import { join } from 'node:path'
import type { Workspace } from 'src/config/workspace'
import { listWorkspaceFiles } from 'src/core/inventory'
import {
  checkExportRecall,
  checkFilesWithoutSymbols,
  checkGhostFiles,
  checkHashMismatches,
  checkReextractDiffs,
  checkStaleSymbols,
  checkUnindexedFiles,
  checkUsageRecall,
  declaringFiles,
  usageTargets,
  type CheckResult,
} from './checks'
import { collectMentions, scanWorkspace, type ScannedFile } from './scan'
import type { DoctorReport, IndexReader } from './types'

export type DoctorOptions = {
  /** Maximum examples kept per target. */
  exampleLimit?: number
}

/** Checks an index against the working tree and returns pass/fail per verification target. */
export async function runDoctor(
  ws: Workspace,
  reader: IndexReader,
  options: DoctorOptions = {},
): Promise<DoctorReport> {
  const exampleLimit = options.exampleLimit ?? 10
  const inventory = await listWorkspaceFiles(ws)
  const indexedFiles = reader.listFiles()
  const indexedByPath = new Map(indexedFiles.map((file) => [file.path, file]))
  const scans = await scanWorkspace(ws, inventory, indexedByPath, reader)
  const scansByPath = new Map(scans.map((scan) => [scan.path, scan]))
  const existingOnDisk = await existingPaths(
    ws.root,
    indexedFiles
      .map((file) => file.path)
      .filter((path) => !scansByPath.has(path)),
  )

  const targets = usageTargets(scans)
  const mentionScan = await collectMentions(
    ws,
    scans,
    new Set(targets.map((t) => t.name)),
  )

  const results: CheckResult[] = [
    checkGhostFiles(indexedFiles, scansByPath, existingOnDisk),
    checkUnindexedFiles(scans),
    checkHashMismatches(scans),
    checkStaleSymbols(scans),
    checkReextractDiffs(scans, reader),
    checkFilesWithoutSymbols(scans),
    checkExportRecall(scans),
    await checkUsageRecall(targets, mentionScan, declaringFiles(scans), reader),
  ]

  return {
    reader: reader.label,
    root: ws.root,
    inventory: summariseInventory(scans),
    targets: results.map((result) => result.target),
    examples: Object.fromEntries(
      results.map((result) => [
        result.target.id,
        result.examples.slice(0, exampleLimit),
      ]),
    ),
    notes: results.flatMap((result) => result.notes),
  }
}

/** Returns the subset of paths that still exist on disk. */
async function existingPaths(
  root: string,
  paths: string[],
): Promise<Set<string>> {
  const exists = await Promise.all(
    paths.map((path) => Bun.file(join(root, path)).exists()),
  )
  return new Set(paths.filter((_, index) => exists[index]))
}

function summariseInventory(scans: ScannedFile[]): DoctorReport['inventory'] {
  const count = (predicate: (scan: ScannedFile) => boolean) =>
    scans.filter(predicate).length
  return {
    files: scans.length,
    text: count((scan) => scan.content === 'text'),
    binary: count((scan) => scan.content === 'binary'),
    tooLarge: count((scan) => scan.content === 'too_large'),
    supported: count((scan) => scan.firstClass && scan.content === 'text'),
  }
}

/** True when every available target passes. */
export function doctorPassed(report: DoctorReport): boolean {
  return report.targets.every((target) => target.pass)
}
