import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { LspServerConfig } from 'src/config/schema'
import type { IndexContext } from 'src/core/context'
import type { FreshnessReport } from 'src/core/freshness'
import type { SymbolRow } from 'src/store/schema'
import { logInfo, logWarning } from 'src/utils/logger'
import { toPosix } from 'src/utils/paths'
import { LspClient, LspError, RETRYABLE_CODES } from './LspClient'

/** An answer from a language server, or why there is none. */
export type LspAnswer<T> =
  { ok: true; server: string; value: T } | { ok: false; reason: string }

/** A location reported by a server, workspace-relative, 1-based. */
export type LspLocation = { path: string; line: number; col: number }

/** LSP language ids that differ from the pack id. */
const LANGUAGE_IDS: Record<string, string> = {
  tsx: 'typescriptreact',
  jsx: 'javascriptreact',
}

type Running = {
  client: Promise<LspClient>
  idle: ReturnType<typeof setTimeout> | null
}

/**
 * Language servers on demand (`addons.lsp`). A server starts on the first precise request for
 * one of its languages, is kept in step with the files the index sees change, and stops after
 * `idle_shutdown_ms` without use. Packs sharing a command share one server.
 */
export class LspManager {
  private readonly running = new Map<string, Running>()

  constructor(private readonly ctx: IndexContext) {}

  private get config() {
    return this.ctx.ws.config.addons.lsp
  }

  /** Why precise answers are unavailable for a file, or null when a server is configured. */
  unavailableFor(path: string): string | null {
    if (!this.config.enabled)
      return 'language servers are off (set addons.lsp.enabled in config.json)'
    const language = this.ctx.store.getFile(path)?.language
    if (!language) return `${path} has no language`
    if (!this.config.servers[language])
      return `no language server configured for ${language}`
    return null
  }

  /** References to a symbol, from the server for its language (declaration excluded). */
  references(symbol: SymbolRow): Promise<LspAnswer<LspLocation[]>> {
    return this.atSymbol(symbol, async (client, params) => {
      const result = await this.request<LocationLike[] | null>(
        client,
        'textDocument/references',
        { ...params, context: { includeDeclaration: false } },
      )
      return (result ?? []).flatMap((location) => this.toLocation(location))
    })
  }

  /** Hover text for a symbol's name (usually its type), as plain text. */
  hover(symbol: SymbolRow): Promise<LspAnswer<string>> {
    return this.atSymbol(symbol, async (client, params) => {
      const result = await this.request<{ contents?: unknown } | null>(
        client,
        'textDocument/hover',
        params,
      )
      return hoverText(result?.contents)
    })
  }

  /** Keeps running servers in step with files the index saw change on disk. */
  async notifyChanged(report: FreshnessReport): Promise<void> {
    if (this.running.size === 0) return
    const changes = [
      ...report.added.map((path) => ({ path, type: 1 })),
      ...report.indexed.map((path) => ({ path, type: 2 })),
      ...report.removed.map((path) => ({ path, type: 3 })),
    ]
    if (changes.length === 0) return
    for (const running of this.running.values()) {
      const client = await running.client.catch(() => null)
      if (!client?.alive) continue
      for (const change of changes) {
        const abs = join(this.ctx.ws.root, change.path)
        if (!client.isOpen(abs)) continue
        if (change.type === 3) client.close(abs)
        else client.sync(abs, this.languageId(change.path), await readText(abs))
      }
      client.notify('workspace/didChangeWatchedFiles', {
        changes: changes.map((change) => ({
          uri: Bun.pathToFileURL(join(this.ctx.ws.root, change.path)).href,
          type: change.type,
        })),
      })
    }
  }

  /** Stops every running server. */
  async stop(): Promise<void> {
    const running = [...this.running.values()]
    this.running.clear()
    await Promise.all(
      running.map(async ({ client, idle }) => {
        if (idle) clearTimeout(idle)
        await (await client.catch(() => null))?.stop()
      }),
    )
  }

  // -------------------------------------------------------------------------------------------

  /** Opens the symbol's file in its server and runs `ask` at the symbol's name. */
  private async atSymbol<T>(
    symbol: SymbolRow,
    ask: (client: LspClient, params: PositionParams) => Promise<T>,
  ): Promise<LspAnswer<T>> {
    const unavailable = this.unavailableFor(symbol.filePath)
    if (unavailable) return { ok: false, reason: unavailable }
    const language = this.ctx.store.getFile(symbol.filePath)!.language!
    const server = this.config.servers[language]!
    const { command } = server
    const abs = join(this.ctx.ws.root, symbol.filePath)
    const text = await readText(abs)
    const position = namePosition(text, symbol)
    if (!position)
      return {
        ok: false,
        reason: `${symbol.name} not found at its indexed line`,
      }
    try {
      const client = await this.clientFor(server)
      client.sync(abs, this.languageId(symbol.filePath), text)
      await client.waitUntilAnalysed(abs, this.config.request_timeout_ms)
      const value = await ask(client, {
        textDocument: { uri: Bun.pathToFileURL(abs).href },
        position,
      })
      return { ok: true, server: command[0]!, value }
    } catch (error) {
      return {
        ok: false,
        reason: `${command[0]} failed: ${(error as Error).message}`,
      }
    }
  }

  /** Sends a request, retrying once after the server settles if it cancelled it. */
  private async request<T>(
    client: LspClient,
    method: string,
    params: unknown,
  ): Promise<T> {
    const timeout = this.config.request_timeout_ms
    try {
      return await client.request<T>(method, params, timeout)
    } catch (error) {
      if (!(error instanceof LspError) || !RETRYABLE_CODES.has(error.code))
        throw error
      await client.waitUntilSettled(timeout)
      return client.request<T>(method, params, timeout)
    }
  }

  private async clientFor(server: LspServerConfig): Promise<LspClient> {
    const { command } = server
    const key = JSON.stringify(server)
    const existing = this.running.get(key)
    if (existing) {
      this.touch(key, existing)
      return existing.client.then((client) => {
        if (client.alive) return client
        this.running.delete(key)
        return this.clientFor(server)
      })
    }
    const client = new LspClient(
      command,
      this.ctx.ws.root,
      server.initialization_options,
    )
    const started = client
      .start(this.config.request_timeout_ms)
      .then(() => {
        logInfo(`[lsp] started ${command.join(' ')}`)
        return client
      })
      .catch(async (error) => {
        this.running.delete(key)
        await client.stop().catch(() => {})
        throw new Error(
          `could not start ${command.join(' ')}: ${(error as Error).message}`,
        )
      })
    const running: Running = { client: started, idle: null }
    this.running.set(key, running)
    this.touch(key, running)
    return started
  }

  /** Restarts the idle timer of a server. */
  private touch(key: string, running: Running): void {
    if (running.idle) clearTimeout(running.idle)
    running.idle = setTimeout(() => {
      if (this.running.get(key) !== running) return
      this.running.delete(key)
      void running.client
        .then((client) => client.stop())
        .catch((error) => logWarning('[lsp] stop failed', error))
    }, this.config.idle_shutdown_ms)
    running.idle.unref?.()
  }

  private languageId(path: string): string {
    const language = this.ctx.store.getFile(path)?.language ?? 'plaintext'
    return LANGUAGE_IDS[language] ?? language
  }

  private toLocation(location: LocationLike): LspLocation[] {
    const uri = location.uri ?? location.targetUri
    const range = location.range ?? location.targetSelectionRange
    if (!uri?.startsWith('file:') || !range) return []
    const path = toPosix(relative(this.ctx.ws.root, fileURLToPath(uri)))
    if (path.startsWith('../')) return []
    return [
      { path, line: range.start.line + 1, col: range.start.character + 1 },
    ]
  }
}

type PositionParams = {
  textDocument: { uri: string }
  position: { line: number; character: number }
}

type LocationLike = {
  uri?: string
  targetUri?: string
  range?: { start: { line: number; character: number } }
  targetSelectionRange?: { start: { line: number; character: number } }
}

/**
 * LSP position (0-based line, UTF-16 column) of a symbol's name: the occurrence on its name
 * line closest to the indexed column. Computed from the text, so it is independent of how
 * the parser counts columns.
 */
export function namePosition(
  text: string,
  symbol: Pick<SymbolRow, 'name' | 'nameLine' | 'nameCol'>,
): { line: number; character: number } | null {
  const line = text.split('\n')[symbol.nameLine - 1]
  if (line === undefined) return null
  const word = new RegExp(
    `(?<![\\w$])${symbol.name.replace(/[$.*+?^(){}|[\]\\]/g, '\\$&')}(?![\\w$])`,
    'g',
  )
  let best: number | null = null
  for (const match of line.matchAll(word)) {
    const distance = Math.abs(match.index - (symbol.nameCol - 1))
    if (best === null || distance < Math.abs(best - (symbol.nameCol - 1)))
      best = match.index
  }
  return best === null ? null : { line: symbol.nameLine - 1, character: best }
}

/** Plain text of hover contents (`MarkupContent`, `MarkedString` or an array of them). */
export function hoverText(contents: unknown): string {
  const parts = Array.isArray(contents) ? contents : [contents]
  return parts
    .map((part) => {
      if (typeof part === 'string') return part
      if (part && typeof part === 'object' && 'value' in part)
        return String((part as { value: unknown }).value)
      return ''
    })
    .join('\n')
    .replace(/^```\w*\n?|```$/gm, '')
    .trim()
}

async function readText(abs: string): Promise<string> {
  try {
    return await Bun.file(abs).text()
  } catch {
    return ''
  }
}
