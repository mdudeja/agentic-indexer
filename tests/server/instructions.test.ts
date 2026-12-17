import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { z } from 'zod'
import { flagName } from 'src/cli/toolCommand'
import { SKILL_DIR } from 'src/cli/instructionsCommand'
import { AGENT_INSTRUCTIONS, SERVER_INSTRUCTIONS } from 'src/server'
import { TOOLS } from 'src/tools'
import type { ToolDefinition } from 'src/tools/tool'

describe('instructions', () => {
  test('every tool has a nudge line in both texts', () => {
    for (const tool of TOOLS) {
      expect(tool.nudge).toMatch(/^[a-z].*\.$/)
      expect(SERVER_INSTRUCTIONS).toContain(`- ${tool.name}: ${tool.nudge}`)
      expect(AGENT_INSTRUCTIONS).toContain(`- \`${tool.name}\`: ${tool.nudge}`)
    }
  })

  test('the snippet stays small', () => {
    expect(AGENT_INSTRUCTIONS.split('\n').length).toBeLessThanOrEqual(20)
    expect(AGENT_INSTRUCTIONS.length).toBeLessThanOrEqual(2600)
  })
})

describe('skill', async () => {
  const skill = await Bun.file(join(SKILL_DIR, 'SKILL.md')).text()
  const spans = [...skill.matchAll(/`([^`]+)`/g)].map((m) => m[1]!)
  const byName = new Map(TOOLS.map((t) => [t.name, t]))

  test('has frontmatter naming the skill', () => {
    expect(skill).toMatch(/^---\nname: agentic-indexer\ndescription: .+\n---\n/)
  })

  test('mentions every tool', () => {
    for (const { name } of TOOLS)
      expect(spans.some((s) => s.split(' ')[0] === name)).toBe(true)
  })

  test('every flag and value it shows exists in the tool it is used with', () => {
    const problems: string[] = []
    for (const span of spans) {
      const words = span.split(/\s+/)
      const tool = byName.get(words[0]!)
      const candidates = tool ? [tool] : TOOLS
      words.forEach((word, i) => {
        if (!word.startsWith('--')) return
        const value = words[i + 1]
        if (!candidates.some((t) => accepts(t, word.slice(2), value)))
          problems.push(`${span}: ${word}${value ? ` ${value}` : ''}`)
      })
    }
    expect(problems).toEqual([])
  })
})

/** True when the tool has the flag and, if a literal value follows, the field accepts it (as a number, or as one item of a repeatable flag). */
function accepts(tool: ToolDefinition, flag: string, value?: string): boolean {
  const field = Object.keys(tool.input).find((f) => flagName(f) === flag)
  if (!field) return false
  if (!value || value.startsWith('-') || value.startsWith('<')) return true
  const schema = tool.input[field] as z.ZodType
  return [value, Number(value), [value]].some(
    (v) => schema.safeParse(v).success,
  )
}
