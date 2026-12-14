import { openWorkspace, type Workspace } from 'src/config/workspace'
import {
  doctorPassed,
  formatDoctorReport,
  runDoctor,
  V1IndexReader,
  type IndexReader,
} from 'src/core/doctor'
import { StoreIndexReader } from 'src/core/doctor/storeReader'
import { ensureFresh } from 'src/core/freshness'
import { expandHome } from 'src/utils/paths'
import { openWorkspaceIndex } from './openContext'

export type DoctorCommandOptions = {
  cwd: string
  v1Db?: string
  json: boolean
  examples: number
  /** Check the v2 index as stored, without bringing it up to date first. */
  noRefresh: boolean
}

/**
 * Runs `doctor` and prints the report. Returns 0 when every target passes. For the v2 index
 * it first brings the index up to date, as every tool does, so it checks what tools would
 * actually answer from; `--no-refresh` checks the stored state as is.
 */
export async function doctorCommand(
  options: DoctorCommandOptions,
): Promise<number> {
  const { ws, reader, close } = await openReader(options)
  try {
    const report = await runDoctor(ws, reader, {
      exampleLimit: options.examples,
    })
    console.log(
      options.json
        ? JSON.stringify(report, null, 2)
        : formatDoctorReport(report),
    )
    return doctorPassed(report) ? 0 : 1
  } finally {
    close()
  }
}

type OpenedReader = { ws: Workspace; reader: IndexReader; close: () => void }

/** Opens the index to check: a v1 database when `--v1-db` is given, the v2 store otherwise. */
async function openReader(
  options: DoctorCommandOptions,
): Promise<OpenedReader> {
  if (options.v1Db) {
    const reader = new V1IndexReader(expandHome(options.v1Db))
    const ws = await openWorkspace(options.cwd)
    return { ws, reader, close: () => reader.close() }
  }
  const ctx = await openWorkspaceIndex(options.cwd)
  if (!options.noRefresh) await ensureFresh(ctx, 'repo')
  return {
    ws: ctx.ws,
    reader: new StoreIndexReader(ctx),
    close: () => ctx.store.close(),
  }
}
