import type { ChangeEdge, ChangeGraph } from 'src/core/changes/changeGraph'
import type { FileChange } from 'src/core/changes/fileChanges'
import type {
  ReadingDirection,
  ReadingOrder,
  ReadingStep,
} from 'src/core/changes/readingOrder'
import type { SymbolChange } from 'src/core/changes/symbolDiff'
import type { ChangeStatus } from 'src/core/git'
import { handleOf } from 'src/core/resolve'
import { renderDot } from './diagram/dot'
import { renderMermaid } from './diagram/mermaid'
import {
  capDiagram,
  type Diagram,
  type DiagramEdge,
  type DiagramNode,
  type DiagramStyle,
} from './diagram/model'
import { moreLine, take } from './format'

/** Everything the `changes` renderers need: one analysis, shown three ways. */
export type ChangeReport = {
  /** The revision as given (`HEAD`, a branch, a SHA). */
  since: string
  /** Its commit id. */
  revision: string
  direction: ReadingDirection
  graph: ChangeGraph
  order: ReadingOrder
  testsToRun: string[]
}

const STATUS_LETTER: Record<ChangeStatus, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
}
const CHANGE_MARK: Record<SymbolChange['change'], string> = {
  added: '+',
  removed: '-',
  signature: '~',
  body: '~',
}
const MAX_MARKS = 6
const MORE_HINT = 'raise "limit" or narrow "path"'

/** `HEAD (a1b2c3d)`, or just the short id when a commit id was given. */
export function sinceLabel(since: string, revision: string): string {
  const short = revision.slice(0, 7)
  return revision.startsWith(since) ? short : `${since} (${short})`
}

// ---------------------------------------------------------------------------------------------
// Reading order
// ---------------------------------------------------------------------------------------------

/** Numbered reading order, then unlinked and deleted files, then the tests to run. */
export function renderOrder(report: ChangeReport, limit: number): string {
  const { order, graph } = report
  const byPath = filesByPath(graph)
  const connected = order.steps.reduce(
    (n, s) => n + s.files.length + s.tests.length,
    0,
  )
  const follow =
    report.direction === 'entry-first'
      ? 'each file is followed by what it uses'
      : 'each file is followed by what uses it'
  const lines = [
    `Changes since ${sinceLabel(report.since, report.revision)}: ${graph.files.length} files (${connected} connected, ${order.other.length} other, ${order.removed.length} removed). ${order.steps.length ? `Start at 1; ${follow}.` : ''}`.trim(),
  ]
  const steps = take(order.steps, limit)
  let group = -1
  for (const step of steps.shown) {
    if (step.group !== group && group >= 0) lines.push('')
    group = step.group
    lines.push(...stepLines(step, byPath, graph.edges))
  }
  lines.push(...moreLine(steps.shown.length, order.steps.length, MORE_HINT))
  const list = (title: string, paths: string[]) => {
    if (paths.length === 0) return
    const shown = take(paths, limit)
    lines.push('', `${title}:`)
    lines.push(...shown.shown.map((p) => `  ${fileLine(byPath.get(p)!)}`))
    lines.push(...moreLine(shown.shown.length, paths.length, MORE_HINT))
  }
  list('Other (no link to another changed file)', order.other)
  list('Removed', order.removed)
  const tests = take(report.testsToRun, limit)
  lines.push(
    '',
    `Tests to run: ${tests.shown.length ? tests.shown.join(', ') : '(none found by test_file_patterns)'}`,
    ...moreLine(tests.shown.length, report.testsToRun.length, MORE_HINT),
  )
  return lines.join('\n')
}

function stepLines(
  step: ReadingStep,
  byPath: Map<string, FileChange>,
  edges: ChangeEdge[],
): string[] {
  const links = linkSummary(step.files, edges)
  const tests = step.tests.map((t) => `     test: ${fileLine(byPath.get(t)!)}`)
  if (step.files.length === 1) {
    const file = byPath.get(step.files[0]!)!
    return [`${step.order}. ${fileLine(file)}${links}`, ...tests]
  }
  return [
    `${step.order}. read together (they use each other)${links}`,
    ...step.files.map((f) => `     ${fileLine(byPath.get(f)!)}`),
    ...tests,
  ]
}

/** `src/a.ts  M  ~add (signature) +sub`, with the old path of a rename and a generated tag. */
function fileLine(file: FileChange): string {
  const status =
    file.status === 'renamed'
      ? `R (from ${file.oldPath})`
      : STATUS_LETTER[file.status]
  const generated = file.generated ? '  (generated)' : ''
  return `${file.path}  ${status}  ${symbolMarks(file.symbols)}${generated}`
}

function symbolMarks(symbols: SymbolChange[]): string {
  if (symbols.length === 0) return '(no declaration changes)'
  const { shown, omitted } = take(symbols, MAX_MARKS)
  const marks = shown.map(
    (s) =>
      `${CHANGE_MARK[s.change]}${s.qualifiedName}${s.change === 'signature' ? ' (signature)' : ''}`,
  )
  return [...marks, ...(omitted ? [`+${omitted} more`] : [])].join(' ')
}

/** `  ← used by 2 · uses 1`: other changed files linked to the step. */
function linkSummary(files: string[], edges: ChangeEdge[]): string {
  const { usedBy, uses } = linksOf(files, edges)
  const parts = [
    usedBy.length ? `used by ${usedBy.length}` : '',
    uses.length ? `uses ${uses.length}` : '',
  ].filter(Boolean)
  return parts.length ? `   ← ${parts.join(' · ')}` : ''
}

function linksOf(
  files: string[],
  edges: ChangeEdge[],
): { usedBy: ChangeEdge[]; uses: ChangeEdge[] } {
  const members = new Set(files)
  return {
    usedBy: edges.filter((e) => members.has(e.to) && !members.has(e.from)),
    uses: edges.filter((e) => members.has(e.from) && !members.has(e.to)),
  }
}

function filesByPath(graph: ChangeGraph): Map<string, FileChange> {
  return new Map(graph.files.map((f) => [f.path, f]))
}

// ---------------------------------------------------------------------------------------------
// Diagram (mermaid, dot)
// ---------------------------------------------------------------------------------------------

const DIAGRAM_MARKS = 3

const STYLES: Record<string, DiagramStyle> = {
  added: { fill: '#dafbe1', stroke: '#1a7f37', color: '#1f2328' },
  modified: { fill: '#ddf4ff', stroke: '#0969da', color: '#1f2328' },
  deleted: {
    fill: '#ffebe9',
    stroke: '#cf222e',
    color: '#1f2328',
    dashed: true,
  },
  renamed: { fill: '#fff8c5', stroke: '#9a6700', color: '#1f2328' },
  generated: { fill: '#f6f8fa', stroke: '#8c959f', color: '#57606a' },
}

/**
 * The changed files as a diagram: numbered as in the reading order, a strong edge where a
 * file uses changed declarations of another, a weak one for an import only, a dotted one
 * from a test to the file it tests. Grouped by top-level directory when large; at most
 * `limit` nodes.
 */
export function renderChangesDiagram(
  report: ChangeReport,
  format: 'mermaid' | 'dot',
  limit: number,
): string {
  const { diagram, notShown } = capDiagram(
    changesDiagram(report),
    limit,
    'files',
    MORE_HINT,
  )
  const text = format === 'dot' ? renderDot(diagram) : renderMermaid(diagram)
  if (!notShown) return text
  return format === 'dot' ? `${text}\n// ${notShown}` : `${text}\n${notShown}`
}

export function changesDiagram(report: ChangeReport): Diagram {
  const { order, graph } = report
  const byPath = filesByPath(graph)
  const numbered = new Map<string, number>()
  for (const step of order.steps)
    for (const f of step.files) numbered.set(f, step.order)
  const sequence = [
    ...order.steps.flatMap((s) => [...s.files, ...s.tests]),
    ...order.other,
    ...order.removed,
  ]
  const nodes = sequence.map((path) =>
    fileNode(byPath.get(path)!, numbered.get(path) ?? null),
  )
  const testEdges: DiagramEdge[] = [...order.testOf].map(([test, host]) => ({
    from: test,
    to: host,
    weight: 'dotted',
    label: 'tests',
  }))
  const links = graph.edges
    .filter((e) => !order.testOf.has(e.from))
    .map(linkEdge)
  return {
    name: 'changes',
    direction: 'LR',
    nodes,
    edges: [...testEdges, ...links],
    styles: STYLES,
  }
}

function fileNode(file: FileChange, number: number | null): DiagramNode {
  const { shown, omitted } = take(file.symbols, DIAGRAM_MARKS)
  const marks = [
    ...shown.map((s) => `${CHANGE_MARK[s.change]}${s.qualifiedName}`),
    ...(omitted ? [`+${omitted} more`] : []),
  ].join(' ')
  const dir = file.path.includes('/') ? file.path.split('/')[0]! : '.'
  return {
    key: file.path,
    label: `${number === null ? '' : `${number} · `}${file.path}`,
    detail: marks ? [marks] : [],
    classes: [file.status, ...(file.generated ? ['generated'] : [])],
    group: dir === '.' ? '(root)' : `${dir}/`,
  }
}

function linkEdge(edge: ChangeEdge): DiagramEdge {
  if (edge.kind === 'import')
    return { from: edge.from, to: edge.to, weight: 'weak' }
  const [first] = edge.symbols
  const more = edge.symbols.length > 1 ? ` +${edge.symbols.length - 1}` : ''
  return {
    from: edge.from,
    to: edge.to,
    weight: 'strong',
    label: `${first}${more}`,
  }
}

// ---------------------------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------------------------

type LinkJson = {
  path: string
  symbols: string[]
  weight: number
  kind: ChangeEdge['kind']
}

export type ChangedFileJson = {
  /** Reading-order step; shared by files read together and by a step's tests; null for other and removed files. */
  order: number | null
  path: string
  oldPath?: string
  status: ChangeStatus
  generated: boolean
  test: boolean
  /** For a changed test listed with a file: that file. */
  testOf?: string
  symbols: { handle: string; kind: string; change: string; line: number }[]
  uses: LinkJson[]
  usedBy: LinkJson[]
  /** Changed tests listed with this file. */
  tests: string[]
}

export type ChangesJson = {
  version: 1
  since: string
  revision: string
  direction: ReadingDirection
  files: ChangedFileJson[]
  other: ChangedFileJson[]
  removed: ChangedFileJson[]
  testsToRun: string[]
}

/** The whole report in a stable shape (`version: 1`) for editors and scripts; not truncated. */
export function renderJson(report: ChangeReport): string {
  const { order, graph } = report
  const byPath = filesByPath(graph)
  const entry = (path: string, step: ReadingStep | null): ChangedFileJson => {
    const file = byPath.get(path)!
    const testOf = order.testOf.get(path)
    const { usedBy, uses } = linksOf([path], graph.edges)
    const oldPath = file.oldPath ?? path
    return {
      order: step?.order ?? null,
      path,
      ...(file.oldPath ? { oldPath: file.oldPath } : {}),
      status: file.status,
      generated: file.generated,
      test: file.test,
      ...(testOf ? { testOf } : {}),
      symbols: file.symbols.map((s) => ({
        handle: handleOf({
          filePath: s.change === 'removed' ? oldPath : path,
          qualifiedName: s.qualifiedName,
        }),
        kind: s.kind,
        change: s.change,
        line: s.line,
      })),
      uses: uses.map((e) => linkJson(e, e.to)),
      usedBy: usedBy.map((e) => linkJson(e, e.from)),
      tests: testOf ? [] : (step?.tests ?? []),
    }
  }
  const json: ChangesJson = {
    version: 1,
    since: report.since,
    revision: report.revision,
    direction: report.direction,
    files: order.steps.flatMap((step) => [
      ...step.files.map((f) => entry(f, step)),
      ...step.tests.map((t) => entry(t, step)),
    ]),
    other: order.other.map((p) => entry(p, null)),
    removed: order.removed.map((p) => entry(p, null)),
    testsToRun: report.testsToRun,
  }
  return JSON.stringify(json, null, 2)
}

function linkJson(edge: ChangeEdge, path: string): LinkJson {
  return {
    path,
    symbols: edge.symbols,
    weight: edge.symbols.length,
    kind: edge.kind,
  }
}
