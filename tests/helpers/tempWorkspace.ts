import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConfigSchema, type Config } from 'src/config/schema'
import type { Workspace } from 'src/config/workspace'
import { resolveRoot } from 'src/utils/paths'
import { initWorkspace } from 'src/config/init'

export type TempWorkspace = Workspace & {
  write(path: string, content: string | Uint8Array): Promise<void>
  cleanup(): Promise<void>
}

/** Creates a temporary workspace containing `files`, optionally as a git repository and initialised (`init`). */
export async function createTempWorkspace(
  files: Record<string, string | Uint8Array>,
  options: { git?: boolean; config?: Partial<Config>; init?: boolean } = {},
): Promise<TempWorkspace> {
  const root = resolveRoot(await mkdtemp(join(tmpdir(), 'idxr-test-')))
  const write = async (path: string, content: string | Uint8Array) => {
    await Bun.write(join(root, path), content)
  }
  for (const [path, content] of Object.entries(files))
    await write(path, content)
  if (options.git) await git(root, 'init', '--quiet')
  // For tests that run the CLI, which refuses to work on a workspace without `init`.
  if (options.init) await initWorkspace(root)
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

/** Stages everything and commits it, with a throwaway identity. */
export async function commitAll(cwd: string, message: string): Promise<void> {
  await git(cwd, 'add', '-A')
  await git(
    cwd,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'commit',
    '-qm',
    message,
  )
}
