import { doctorPassed, formatDoctorReport, runDoctor } from 'src/core/doctor'
import { StoreIndexReader } from 'src/core/doctor/storeReader'
import { ensureFresh } from 'src/core/freshness'
import { openWorkspaceIndex } from './openContext'

export type DoctorCommandOptions = {
  cwd: string
  json: boolean
  examples: number
  /** Check the index as stored, without bringing it up to date first. */
  noRefresh: boolean
}

/**
 * Runs `doctor` and prints the report. Returns 0 when every target passes. It first brings
 * the index up to date, as every tool does, so it checks what tools would actually answer
 * from; `--no-refresh` checks the stored state as is.
 */
export async function doctorCommand(
  options: DoctorCommandOptions,
): Promise<number> {
  const ctx = await openWorkspaceIndex(options.cwd)
  try {
    if (!options.noRefresh) await ensureFresh(ctx, 'repo')
    const report = await runDoctor(ctx.ws, new StoreIndexReader(ctx), {
      exampleLimit: options.examples,
    })
    console.log(
      options.json
        ? JSON.stringify(report, null, 2)
        : formatDoctorReport(report),
    )
    return doctorPassed(report) ? 0 : 1
  } finally {
    ctx.store.close()
  }
}
