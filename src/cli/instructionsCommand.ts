import { join } from 'node:path'
import { AGENT_INSTRUCTIONS } from 'src/server/instructions'

/** The bundled skill directory (`skills/agentic-indexer` in this checkout or package). */
export const SKILL_DIR = join(
  import.meta.dir,
  '..',
  '..',
  'skills',
  'agentic-indexer',
)

/** Prints the Markdown snippet for a project's agent instruction file. Reads no config. */
export function instructionsCommand(): number {
  process.stdout.write(AGENT_INSTRUCTIONS)
  return 0
}

/** Prints the absolute path of the bundled skill, for `ln -s "$(agentic-indexer skill)" …`. */
export function skillCommand(): number {
  console.log(SKILL_DIR)
  return 0
}
