import { analyzeTool } from './analyze'
import { changesTool } from './changes'
import { graphTool } from './graph'
import { mapTool } from './map'
import { outlineTool } from './outline'
import { readTool } from './read'
import { referencesTool } from './references'
import { searchTool } from './search'
import { statusTool } from './status'
import type { ToolDefinition } from './tool'

/** Every tool, in the order they are listed to clients. */
export const TOOLS: ToolDefinition[] = [
  searchTool,
  outlineTool,
  readTool,
  referencesTool,
  graphTool,
  mapTool,
  analyzeTool,
  changesTool,
  statusTool,
] as unknown as ToolDefinition[]

export { createToolContext, runTool, type ToolContext } from './tool'
