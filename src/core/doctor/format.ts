import { doctorPassed } from './runDoctor'
import type { DoctorReport } from './types'

/** Renders a doctor report as plain text: summary table, examples for failing targets, then notes. */
export function formatDoctorReport(report: DoctorReport): string {
  const { inventory } = report
  const lines = [
    `doctor: ${report.reader}`,
    `workspace: ${report.root}`,
    `inventory: ${inventory.files} files (${inventory.text} text, ${inventory.binary} binary, ${inventory.tooLarge} too large); ${inventory.supported} first-class source files`,
    '',
    ...formatTable(report),
  ]

  for (const target of report.targets) {
    const examples = report.examples[target.id] ?? []
    if (target.pass || examples.length === 0) continue
    lines.push('', `${target.label}, examples:`)
    for (const example of examples) {
      lines.push(
        `  ${example.location}${example.detail ? `  ${example.detail}` : ''}`,
      )
    }
  }

  if (report.notes.length > 0) {
    lines.push('', 'Notes:', ...report.notes.map((note) => `  - ${note}`))
  }
  lines.push('', doctorPassed(report) ? 'RESULT: PASS' : 'RESULT: FAIL')
  return lines.join('\n')
}

/** Aligned table of target, value, required value and status. */
function formatTable(report: DoctorReport): string[] {
  const rows = report.targets.map((target) => [
    target.label,
    target.value,
    target.target,
    target.unavailable
      ? `n/a (${target.unavailable})`
      : target.pass
        ? 'pass'
        : 'FAIL',
  ])
  const header = ['target', 'value', 'required', 'status']
  const widths = header.map((cell, column) =>
    Math.max(cell.length, ...rows.map((row) => row[column]!.length)),
  )
  const render = (row: string[]) =>
    row
      .map((cell, column) => cell.padEnd(widths[column]!))
      .join('  ')
      .trimEnd()
  return [
    render(header),
    render(widths.map((width) => '-'.repeat(width))),
    ...rows.map(render),
  ]
}
