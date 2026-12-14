#!/usr/bin/env bun
/**
 * A tiny language server for tests, speaking LSP over stdio. After `didOpen`/`didChange` it
 * reports work-done progress and then diagnostics, like real servers that load a project
 * asynchronously. `textDocument/references` returns every whole-word occurrence of the word
 * at the position in the workspace's `.ts` files (open documents from their synced text),
 * except the position itself; `textDocument/hover` returns the word in a fenced block.
 * `FAKE_LSP_LOG` (a file path) records the methods received, one per line.
 */
import { appendFileSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

let root = process.cwd()
const documents = new Map<string, string>()
let buffer = Buffer.alloc(0)
let progress = 0

function send(message: object) {
  const json = JSON.stringify({ jsonrpc: '2.0', ...message })
  process.stdout.write(
    `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`,
  )
}

function textOf(uri: string): string {
  return documents.get(uri) ?? readFileSync(fileURLToPath(uri), 'utf8')
}

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name.startsWith('.')) return []
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return tsFiles(path)
    return name.endsWith('.ts') ? [path] : []
  })
}

function wordAt(text: string, line: number, character: number): string {
  const source = text.split('\n')[line] ?? ''
  let start = character
  let end = character
  while (start > 0 && /\w/.test(source[start - 1]!)) start--
  while (end < source.length && /\w/.test(source[end]!)) end++
  return source.slice(start, end)
}

function analysed(uri: string) {
  const token = `load-${++progress}`
  send({
    method: '$/progress',
    params: { token, value: { kind: 'begin', title: 'Loading' } },
  })
  send({ method: '$/progress', params: { token, value: { kind: 'end' } } })
  send({
    method: 'textDocument/publishDiagnostics',
    params: { uri, diagnostics: [] },
  })
}

function handle(message: any) {
  if (process.env.FAKE_LSP_LOG && message.method)
    appendFileSync(process.env.FAKE_LSP_LOG, `${message.method}\n`)
  const { id, method, params } = message
  switch (method) {
    case 'initialize':
      root = fileURLToPath(params.rootUri)
      return send({
        id,
        result: {
          capabilities: { referencesProvider: true, hoverProvider: true },
        },
      })
    case 'textDocument/didOpen':
      documents.set(params.textDocument.uri, params.textDocument.text)
      return setTimeout(() => analysed(params.textDocument.uri), 20)
    case 'textDocument/didChange':
      documents.set(params.textDocument.uri, params.contentChanges[0].text)
      return setTimeout(() => analysed(params.textDocument.uri), 20)
    case 'textDocument/didClose':
      documents.delete(params.textDocument.uri)
      return
    case 'textDocument/hover': {
      const word = wordAt(
        textOf(params.textDocument.uri),
        params.position.line,
        params.position.character,
      )
      return send({
        id,
        result: {
          contents: {
            kind: 'markdown',
            value: `\`\`\`ts\nfunction ${word}\n\`\`\``,
          },
        },
      })
    }
    case 'textDocument/references': {
      const { uri } = params.textDocument
      const { line, character } = params.position
      const word = wordAt(textOf(uri), line, character)
      const result: object[] = []
      for (const path of tsFiles(root)) {
        const fileUri = pathToFileURL(path).href
        textOf(fileUri)
          .split('\n')
          .forEach((text, row) => {
            for (const match of text.matchAll(
              new RegExp(`\\b${word}\\b`, 'g'),
            )) {
              if (
                fileUri === uri &&
                row === line &&
                match.index! <= character &&
                character <= match.index! + word.length
              )
                continue
              result.push({
                uri: fileUri,
                range: {
                  start: { line: row, character: match.index },
                  end: { line: row, character: match.index! + word.length },
                },
              })
            }
          })
      }
      return send({ id, result })
    }
    case 'shutdown':
      return send({ id, result: null })
    case 'exit':
      return process.exit(0)
    default:
      if (id !== undefined) send({ id, result: null })
  }
}

process.stdin.on('data', (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    const headerEnd = buffer.indexOf('\r\n\r\n')
    if (headerEnd < 0) return
    const length = Number(
      /Content-Length: (\d+)/i.exec(
        buffer.subarray(0, headerEnd).toString(),
      )![1],
    )
    if (buffer.length < headerEnd + 4 + length) return
    const body = buffer
      .subarray(headerEnd + 4, headerEnd + 4 + length)
      .toString()
    buffer = buffer.subarray(headerEnd + 4 + length)
    handle(JSON.parse(body))
  }
})
