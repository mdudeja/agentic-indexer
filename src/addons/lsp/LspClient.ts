import type { Subprocess } from 'bun'
import { pathToFileURL } from 'node:url'
import { logDebug, logWarning } from 'src/utils/logger'

/** A JSON-RPC error returned by the server. */
export class LspError extends Error {
  override name = 'LspError'
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

/** The server cancelled or invalidated a request because its view changed; worth one retry. */
export const RETRYABLE_CODES = new Set([-32801, -32802])

type Pending = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  method: string
}

type Message = {
  id?: number | string
  method?: string
  params?: any
  result?: unknown
  error?: { code: number; message: string }
}

/**
 * A minimal Language Server Protocol client over stdio (adapted from v1's `LspClient`).
 * Readiness is tracked from the server's own signals (work-done progress and
 * rust-analyzer's `experimental/serverStatus`) and awaited as events, never polled.
 */
export class LspClient {
  private process: Subprocess<'pipe', 'pipe', 'pipe'> | null = null
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private buffer: Buffer = Buffer.alloc(0)
  private readonly listeners = new Set<() => void>()
  private readonly activeProgress = new Set<string | number>()
  private quiescent = true
  /** URIs the server published diagnostics for since they were last opened or changed. */
  private readonly diagnosed = new Set<string>()
  /** Open documents: absolute path → version and the text the server has. */
  private readonly documents = new Map<
    string,
    { version: number; text: string }
  >()
  private exited = false

  constructor(
    readonly command: string[],
    private readonly rootPath: string,
    private readonly initializationOptions?: Record<string, unknown>,
  ) {}

  get alive(): boolean {
    return this.process !== null && !this.exited
  }

  /** Spawns the server and completes the `initialize` handshake. */
  async start(timeoutMs: number): Promise<void> {
    this.process = Bun.spawn(this.command, {
      cwd: this.rootPath,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    void this.readStdout()
    void this.drainStderr()
    void this.process.exited.then(() => this.onExit())
    const rootUri = pathToFileURL(this.rootPath).href
    await this.request(
      'initialize',
      {
        processId: process.pid,
        rootUri,
        rootPath: this.rootPath,
        workspaceFolders: [{ uri: rootUri, name: 'workspace' }],
        initializationOptions: this.initializationOptions,
        capabilities: {
          textDocument: {
            synchronization: { didSave: false },
            hover: { contentFormat: ['markdown', 'plaintext'] },
            definition: { linkSupport: false },
            references: {},
            publishDiagnostics: {},
          },
          workspace: {
            configuration: true,
            workspaceFolders: true,
            didChangeWatchedFiles: { dynamicRegistration: false },
          },
          window: { workDoneProgress: true },
          experimental: { serverStatusNotification: true },
        },
      },
      timeoutMs,
    )
    this.notify('initialized', {})
  }

  /** Sends `didOpen` the first time, `didChange` when the text differs from what the server has. */
  sync(absPath: string, languageId: string, text: string): void {
    const uri = pathToFileURL(absPath).href
    const open = this.documents.get(absPath)
    if (!open) {
      this.diagnosed.delete(uri)
      this.documents.set(absPath, { version: 1, text })
      this.notify('textDocument/didOpen', {
        textDocument: { uri, languageId, version: 1, text },
      })
      return
    }
    if (open.text === text) return
    open.version++
    open.text = text
    this.diagnosed.delete(uri)
    this.notify('textDocument/didChange', {
      textDocument: { uri, version: open.version },
      contentChanges: [{ text }],
    })
  }

  isOpen(absPath: string): boolean {
    return this.documents.has(absPath)
  }

  /** Closes a document (e.g. after the file was deleted). */
  close(absPath: string): void {
    if (!this.documents.delete(absPath)) return
    this.notify('textDocument/didClose', {
      textDocument: { uri: pathToFileURL(absPath).href },
    })
  }

  /** True when the server reports no work in progress. */
  get settled(): boolean {
    return this.activeProgress.size === 0 && this.quiescent
  }

  /** Resolves once the server is settled, or after `timeoutMs` (returns false then). */
  waitUntilSettled(timeoutMs: number): Promise<boolean> {
    return this.waitFor(() => this.settled || !this.alive, timeoutMs)
  }

  /**
   * Resolves once the server has analysed the file's current text (it published diagnostics
   * for it) and has no work in progress, or after `timeoutMs` (returns false then). Servers
   * load projects asynchronously after `didOpen`; asking earlier returns partial answers.
   */
  waitUntilAnalysed(absPath: string, timeoutMs: number): Promise<boolean> {
    const uri = pathToFileURL(absPath).href
    return this.waitFor(
      () => !this.alive || (this.diagnosed.has(uri) && this.settled),
      timeoutMs,
    )
  }

  /** Sends a request; rejects with `LspError` on an error reply, or on timeout or exit. */
  request<T = unknown>(
    method: string,
    params: unknown,
    timeoutMs: number,
  ): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return
        this.notify('$/cancelRequest', { id })
        reject(new Error(`${method} timed out after ${timeoutMs} ms`))
      }, timeoutMs)
      this.pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value as T)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      try {
        this.send({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        this.pending.get(id)?.reject(error as Error)
        this.pending.delete(id)
      }
    })
  }

  notify(method: string, params: unknown): void {
    if (!this.alive) return
    this.send({ jsonrpc: '2.0', method, params })
  }

  /** Asks the server to shut down, then kills it. */
  async stop(timeoutMs = 2000): Promise<void> {
    if (!this.process) return
    if (this.alive) {
      try {
        await this.request('shutdown', null, timeoutMs)
        this.notify('exit', null)
      } catch {
        // The server is stuck or gone; kill it below.
      }
    }
    this.process.kill()
    await this.process.exited
  }

  // -------------------------------------------------------------------------------------------

  private waitFor(
    predicate: () => boolean,
    timeoutMs: number,
  ): Promise<boolean> {
    if (predicate()) return Promise.resolve(true)
    return new Promise((resolve) => {
      const check = () => {
        if (!predicate()) return
        done(true)
      }
      const timer = setTimeout(() => done(false), timeoutMs)
      const done = (ok: boolean) => {
        clearTimeout(timer)
        this.listeners.delete(check)
        resolve(ok)
      }
      this.listeners.add(check)
    })
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private send(message: object): void {
    if (!this.process) throw new Error('language server not started')
    const json = JSON.stringify(message)
    this.process.stdin.write(
      `Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`,
    )
    this.process.stdin.flush()
  }

  private async readStdout(): Promise<void> {
    const reader = this.process!.stdout.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        this.buffer = Buffer.concat([this.buffer, value])
        this.drainBuffer()
      }
    } catch (error) {
      logDebug('[lsp] stdout closed', error)
    }
  }

  private async drainStderr(): Promise<void> {
    const decoder = new TextDecoder()
    const reader = this.process!.stderr.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        logDebug(`[lsp ${this.command[0]}] ${decoder.decode(value).trim()}`)
      }
    } catch {
      // The process exited.
    }
  }

  /** Parses every complete `Content-Length` framed message in the buffer. */
  private drainBuffer(): void {
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n')
      if (headerEnd < 0) return
      const header = this.buffer.subarray(0, headerEnd).toString('utf8')
      const length = /Content-Length:\s*(\d+)/i.exec(header)
      if (!length) {
        this.buffer = this.buffer.subarray(headerEnd + 4)
        continue
      }
      const start = headerEnd + 4
      const end = start + Number(length[1])
      if (this.buffer.length < end) return
      const body = this.buffer.subarray(start, end).toString('utf8')
      this.buffer = this.buffer.subarray(end)
      try {
        this.handle(JSON.parse(body) as Message)
      } catch (error) {
        logWarning('[lsp] unreadable message', error)
      }
    }
  }

  private handle(message: Message): void {
    if (message.method && message.id !== undefined) {
      this.send({
        jsonrpc: '2.0',
        id: message.id,
        result: this.answerServerRequest(message),
      })
      return
    }
    if (message.method) {
      this.onNotification(message.method, message.params)
      return
    }
    const pending = this.pending.get(Number(message.id))
    if (!pending) return
    this.pending.delete(Number(message.id))
    if (message.error)
      pending.reject(new LspError(message.error.code, message.error.message))
    else pending.resolve(message.result ?? null)
  }

  /** Answers requests the server sends us: configuration gets empty settings, the rest null. */
  private answerServerRequest(message: Message): unknown {
    if (message.method === 'workspace/configuration')
      return (message.params?.items ?? []).map(() => null)
    if (message.method === 'workspace/workspaceFolders')
      return [{ uri: pathToFileURL(this.rootPath).href, name: 'workspace' }]
    return null
  }

  private onNotification(method: string, params: any): void {
    if (method === '$/progress' && params?.token !== undefined) {
      const kind = params.value?.kind
      if (kind === 'begin') this.activeProgress.add(params.token)
      if (kind === 'end') this.activeProgress.delete(params.token)
      this.changed()
      return
    }
    if (method === 'textDocument/publishDiagnostics' && params?.uri) {
      this.diagnosed.add(params.uri)
      this.changed()
      return
    }
    if (method === 'experimental/serverStatus') {
      this.quiescent = params?.quiescent !== false
      this.changed()
    }
  }

  private onExit(): void {
    this.exited = true
    for (const pending of this.pending.values())
      pending.reject(new Error(`${this.command[0]} exited`))
    this.pending.clear()
    this.changed()
  }
}
