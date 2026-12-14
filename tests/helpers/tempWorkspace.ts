import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConfigSchema, type Config } from 'src/config/schema'
import type { Workspace } from 'src/config/workspace'
import { resolveRoot } from 'src/utils/paths'

export type TempWorkspace = Workspace & {
  write(path: string, content: string | Uint8Array): Promise<void>
  cleanup(): Promise<void>
}

/** Creates a temporary workspace containing `files`, optionally as a git repository. */
export async function createTempWorkspace(
  files: Record<string, string | Uint8Array>,
  options: { git?: boolean; config?: Partial<Config> } = {},
): Promise<TempWorkspace> {
  const root = resolveRoot(await mkdtemp(join(tmpdir(), 'idxr-test-')))
  const write = async (path: string, content: string | Uint8Array) => {
    await Bun.write(join(root, path), content)
  }
  for (const [path, content] of Object.entries(files))
    await write(path, content)
  if (options.git) await git(root, 'init', '--quiet')
  return {
    root,
    dataDir: join(root, '.agentic', 'indexer'),
    config: ConfigSchema.parse(options.config ?? {}),
    write,
    cleanup: () => rm(root, { recursive: true, force: true }),
  }
}

/** Runs a git command in `cwd` and throws on failure. */
export async function git(cwd: string, ...args: string[]): Promise<void> {
  const proc = Bun.spawn(['git', ...args], {
    cwd,
    stdout: 'ignore',
    stderr: 'pipe',
  })
  if ((await proc.exited) !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed: ${await new Response(proc.stderr).text()}`,
    )
  }
}
