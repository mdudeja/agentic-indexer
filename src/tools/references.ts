import { z } from 'zod'
import { handleOf, type Usage, type UsageClass } from 'src/core/resolve'
import { searchText } from 'src/core/textSearch'
import type { SymbolRow } from 'src/store/schema'
import { handWrittenFirst } from 'src/core/pathClasses'
import type { LspLocation } from 'src/addons/lsp/LspManager'
import { groupBy, loc, moreLine, SourceLines } from './format'
import {
  defaultPrecise,
  defineTool,
  describe,
  isGenerated,
  type ToolContext,
} from './tool'

const input = {
  target: z.string().min(1).describe('Symbol handle (`path#Name`) or name'),
  limit: z
    .number()
    .int()
    .positive()
    .max(500)
    .default(40)
    .describe('Maximum entries per group'),
  text_mentions: z
    .boolean()
    .default(true)
    .describe(
      'Also list unlinked word matches (comments, strings, object keys, other languages)',
    ),
  precise: z
    .boolean()
    .optional()
    .describe(
      'Also ask the language server (addons.lsp) and compare: usages it confirms, ones only it finds, and linked ones it does not report. Slower on first use while the server loads the project',
    ),
}

const GROUP_TITLES: Record<UsageClass, string> = {
  'same-file': 'Same file',
  imported:
    'Imported (linked through an import that resolves to the definition)',
  'same-package': 'Same package',
  member: 'Member access by name (receiver type not checked)',
  'name-only': 'Same name, not linked (may be a different symbol)',
}

export type ReferenceGroups = {
  symbol: SymbolRow
  others: SymbolRow[]
  usages: Usage[]
  importerFiles: string[]
  /** `path:line` of every import binding of the symbol. */
  importLines: string[]
  mentions: { path: string; line: number; text: string }[]
}

export const referencesTool = defineTool({
  name: 'references',
  title: 'Find references',
  nudge:
    'every usage of a symbol grouped by confidence (same file, imported, same package, member by name, name only), the importing files, and unlinked text mentions. Instead of grepping for a name; run it before renaming, changing or deleting a symbol.',
  description:
    'Everything that uses a symbol, grouped by confidence: same file, imported (import bindings resolved to the definition, re-exports followed), same package, member access by name, and same-name-only. Also lists importing files and, separately, unlinked text mentions. Use before changing or deleting a symbol, instead of grepping its name.',
  input,
  positional: 'target',
  freshness: () => 'repo',
  run: async (tc, args) => {
    const found = await collectReferences(
      tc,
      args.target,
      args.text_mentions,
      args.limit,
    )
    if (!found)
      return {
        text: `No symbol matches ${JSON.stringify(args.target)}. Try search with mode "symbol".`,
      }

    args.precise =
      args.precise === undefined ? defaultPrecise(tc.ctx.ws) : args.precise

    const source = new SourceLines(tc.ctx.ws.root)
    const lines = [`Definition: ${describe(tc, found.symbol)}`]
    if (found.others.length)
      lines.push(
        `Also named "${found.symbol.name}" (pass a handle to choose): ${found.others.map(handleOf).join(', ')}`,
      )
    const linked = found.usages.length
    const files = new Set(found.usages.map((u) => u.ref.filePath))
    lines.push(`${linked} usages in ${files.size} files.`)
    const ordered = handWrittenFirst(
      tc.ctx.ws.config,
      found.usages,
      (u) => u.ref.filePath,
    )
    for (const [cls, usages] of groupBy(ordered, (u) => u.class)) {
      lines.push('', `${GROUP_TITLES[cls as UsageClass]}: ${usages.length}`)
      for (const usage of usages.slice(0, args.limit)) {
        const { ref } = usage
        const where = ref.enclosingSymbol ? ` [${ref.enclosingSymbol}]` : ''
        lines.push(
          `  ${loc(ref.filePath, ref.line)}  ${ref.kind}${where}${isGenerated(tc, ref.filePath) ? ' (generated)' : ''}  ${await source.line(ref.filePath, ref.line)}`,
        )
      }
      lines.push(
        ...moreLine(
          Math.min(usages.length, args.limit),
          usages.length,
          'raise "limit"',
        ).map((l) => `  ${l}`),
      )
    }
    if (found.importerFiles.length) {
      lines.push(
        '',
        `Imported by ${found.importerFiles.length} files: ${found.importerFiles.slice(0, args.limit).join(', ')}`,
      )
      lines.push(
        ...moreLine(
          Math.min(found.importerFiles.length, args.limit),
          found.importerFiles.length,
        ),
      )
    }
    if (found.mentions.length) {
      lines.push(
        '',
        `Text mentions, not linked (comments, strings, keys, other languages): ${found.mentions.length}`,
      )
      for (const mention of found.mentions.slice(0, args.limit))
        lines.push(
          `  ${loc(mention.path, mention.line)}  ${mention.text.trim().slice(0, 140)}`,
        )
      lines.push(
        ...moreLine(
          Math.min(found.mentions.length, args.limit),
          found.mentions.length,
        ).map((l) => `  ${l}`),
      )
    }
    const notes: string[] = []
    if (args.precise) {
      const answer = await tc.addons.lsp.references(found.symbol)
      if (answer.ok)
        lines.push(
          '',
          ...(await compareWithServer(found, answer, source, args.limit)),
        )
      else notes.push(`Precise references unavailable: ${answer.reason}`)
    }
    return {
      text: lines.join('\n'),
      files: [found.symbol.filePath, ...files],
      notes,
    }
  },
})

/** The language server's references set against the index's usages. */
async function compareWithServer(
  found: ReferenceGroups,
  answer: { server: string; value: LspLocation[] },
  source: SourceLines,
  limit: number,
): Promise<string[]> {
  const server = new Set(answer.value.map((l) => loc(l.path, l.line)))
  const at = (u: Usage) => loc(u.ref.filePath, u.ref.line)
  const linked = found.usages.filter((u) => u.class !== 'name-only')
  const nameOnly = found.usages.filter((u) => u.class === 'name-only')
  const known = new Set([...found.usages.map(at), ...found.importLines])
  const onlyServer: LspLocation[] = []
  for (const l of answer.value) {
    if (known.has(loc(l.path, l.line))) continue
    // A JSX closing tag repeats the element whose opening tag is the recorded usage.
    const text = (await source.lines(l.path))[l.line - 1] ?? ''
    if (text.slice(Math.max(0, l.col - 3), l.col - 1) === '</') continue
    onlyServer.push(l)
  }
  const unconfirmed = linked.filter((u) => !server.has(at(u)))
  const files = new Set(answer.value.map((l) => l.path))
  const lines = [
    `Language server (${answer.server}): ${answer.value.length} references in ${files.size} files.`,
    `  Confirms ${linked.length - unconfirmed.length} of ${linked.length} linked usages${
      nameOnly.length
        ? ` and ${nameOnly.filter((u) => server.has(at(u))).length} of ${nameOnly.length} same-name ones`
        : ''
    }.`,
  ]
  const list = async (
    title: string,
    items: { path: string; line: number }[],
  ) => {
    if (items.length === 0) return
    lines.push(`  ${title}: ${items.length}`)
    for (const item of items.slice(0, limit))
      lines.push(
        `    ${loc(item.path, item.line)}  ${await source.line(item.path, item.line)}`,
      )
    lines.push(
      ...moreLine(Math.min(items.length, limit), items.length).map(
        (l) => `    ${l}`,
      ),
    )
  }
  await list('Found only by the server', onlyServer)
  await list(
    'Linked by the index, not reported by the server',
    unconfirmed.map((u) => ({ path: u.ref.filePath, line: u.ref.line })),
  )
  return lines
}

/**
 * Structured usages of the best-matching symbol, plus word matches on lines that no usage,
 * import or the definition already covers. Shared with `doctor`.
 */
export async function collectReferences(
  tc: ToolContext,
  target: string,
  withMentions: boolean,
  mentionLimit = 200,
): Promise<ReferenceGroups | null> {
  const [symbol, ...others] = tc.resolver.findSymbols(target, 6)
  if (!symbol) return null
  const { usages, importers } = await tc.resolver.usagesOf(symbol)
  const covered = new Set([
    ...usages.map((u) => loc(u.ref.filePath, u.ref.line)),
    ...importers.map((i) => loc(i.row.filePath, i.row.line)),
    loc(symbol.filePath, symbol.nameLine),
  ])
  const mentions = withMentions
    ? (
        await searchText(tc.ctx, {
          pattern: symbol.name,
          word: true,
          caseSensitive: true,
          limit: mentionLimit * 4,
        })
      ).hits.filter((hit) => !covered.has(loc(hit.path, hit.line)))
    : []
  return {
    symbol,
    others: target.includes('#')
      ? []
      : others.filter((o) => o.name === symbol.name),
    usages,
    importerFiles: [...new Set(importers.map((i) => i.row.filePath))].sort(),
    importLines: importers.map((i) => loc(i.row.filePath, i.row.line)),
    mentions,
  }
}
