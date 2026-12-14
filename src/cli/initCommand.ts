import { initWorkspace } from 'src/config/init'

/** Writes (or refreshes) the workspace config and its JSON Schema, and says what changed. */
export async function initCommand(options: { cwd: string }): Promise<number> {
  const result = await initWorkspace(options.cwd)
  if (!result.existed) {
    console.log(`Created ${result.configPath} with the default settings.`)
  } else if (result.added.length + result.removed.length === 0) {
    console.log(
      `${result.configPath} is up to date; your settings are unchanged.`,
    )
  } else {
    console.log(`Updated ${result.configPath}; your settings are unchanged.`)
    if (result.added.length)
      console.log(`  Added with defaults: ${result.added.join(', ')}`)
    if (result.removed.length)
      console.log(
        `  Removed (no longer supported): ${result.removed.join(', ')}`,
      )
  }
  console.log(`Schema: ${result.schemaPath}`)
  return 0
}
