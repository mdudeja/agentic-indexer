import { describe, expect, test } from 'bun:test'
import {
  commandPattern,
  hintFor,
  hintText,
  searchedIdentifier,
  tokenize,
} from 'src/cli/hint'

const grep = (pattern: string) =>
  JSON.stringify({ tool_name: 'Grep', tool_input: { pattern } })
const bash = (command: string) =>
  JSON.stringify({ tool_name: 'Bash', tool_input: { command } })

describe('hint', () => {
  test('a Grep call for an identifier gets context and no permission decision', () => {
    const out = JSON.parse(hintFor(grep('loadUserEnv'))!)
    expect(out).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        additionalContext: hintText('loadUserEnv'),
      },
    })
    expect(out.hookSpecificOutput.permissionDecision).toBeUndefined()
    expect(hintText('Repo.save')).toContain('`references save`')
  })

  test('grep and rg commands that start a pipeline are recognised', () => {
    expect(searchedIdentifier(JSON.parse(bash('rg -n fooBar src/')))).toBe(
      'fooBar',
    )
    expect(commandPattern('grep -rn --include "*.ts" "parseConfig" .')).toBe(
      'parseConfig',
    )
    expect(commandPattern('cd src && rg -e Repo.save -g "*.ts"')).toBe(
      'Repo.save',
    )
    expect(commandPattern("git grep -w '\\bhandleOf\\b' | head")).toBe(
      'handleOf',
    )
    expect(commandPattern('/usr/bin/grep -A 3 runTool src')).toBe('runTool')
  })

  test('regexes, prose, short words and output filters get nothing', () => {
    expect(searchedIdentifier(JSON.parse(grep('foo.*bar')))).toBeNull()
    expect(searchedIdentifier(JSON.parse(grep('fix the bug')))).toBeNull()
    expect(searchedIdentifier(JSON.parse(grep('id')))).toBeNull()
    expect(commandPattern('ps aux | grep node')).toBeNull()
    expect(commandPattern('rg "TODO|FIXME"')).toBeNull()
    expect(commandPattern('ls -la')).toBeNull()
  })

  test('other tools and malformed input stay silent', () => {
    expect(
      hintFor(
        JSON.stringify({ tool_name: 'Read', tool_input: { pattern: 'x' } }),
      ),
    ).toBeNull()
    expect(hintFor('not json')).toBeNull()
    expect(hintFor('null')).toBeNull()
    expect(hintFor(JSON.stringify({ tool_name: 'Grep' }))).toBeNull()
  })

  test('tokenize handles quotes, escapes and operators', () => {
    expect(tokenize(`a 'b c' "d"e\\ f|g&&h;i`)).toEqual([
      'a',
      'b c',
      'de f',
      '|',
      'g',
      '&&',
      'h',
      ';',
      'i',
    ])
  })
})
