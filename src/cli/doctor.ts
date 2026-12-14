import { openWorkspace } from 'src/config/workspace'
import {
  doctorPassed,
  formatDoctorReport,
  runDoctor,
  V1IndexReader,
  type IndexReader,
} from 'src/core/doctor'
import { expandHome } from 'src/utils/paths'
import { UsageError } from './errors'

export type DoctorCommandOptions = {
  cwd: string
  v1Db?: string
  json: boolean
  examples: number
}

/** Runs `doctor` and prints the report. Returns the process exit code: 0 when every target passes. */
export async function doctorCommand(
  options: DoctorCommandOptions,
): Promise<number> {
  const ws = await openWorkspace(options.cwd)
  const reader = openReader(options)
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
    reader.close()
  }
}

/** Selects the index to check. Only v1 databases are readable until the v2 store exists (Phase 2). */
function openReader(options: DoctorCommandOptions): IndexReader {
  if (options.v1Db) return new V1IndexReader(expandHome(options.v1Db))
  throw new UsageError(
    'No v2 index exists yet (Phase 2). Pass --v1-db <path> to check a v1 index.',
  )
}
