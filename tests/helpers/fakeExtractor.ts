import type { Extractor } from 'src/core/extractor'
import type { FileFacts } from 'src/store/schema'

/**
 * Line-based stand-in for the language packs, for store and freshness tests:
 * `function name` → exported symbol, `name(` → call ref, `import x from 'm'` → import.
 * Files containing `SYNTAX ERROR` fail to parse. Only `.ts` files have a language.
 */
export const FAKE_EXTRACTOR: Extractor = {
  version: 'fake/1',
  languageFor: (path) => (path.endsWith('.ts') ? 'fake' : null),
  extract: async (_path, text) => {
    if (text.includes('SYNTAX ERROR'))
      throw new Error('unexpected token at 1:1')
    const facts: FileFacts = { symbols: [], refs: [], imports: [] }
    text.split('\n').forEach((line, index) => {
      const lineNo = index + 1
      const fn = /function (\w+)/.exec(line)
      if (fn) {
        facts.symbols.push({
          name: fn[1]!,
          qualifiedName: fn[1]!,
          kind: 'function',
          parent: null,
          startLine: lineNo,
          endLine: lineNo,
          nameLine: lineNo,
          nameCol: fn.index + 10,
          signature: line.trim(),
          docstring: null,
          contentHash: `h-${line.trim()}`,
          exported: true,
        })
      }
      const imp = /import (\w+) from '([^']+)'/.exec(line)
      if (imp) {
        facts.imports.push({
          localName: imp[1]!,
          importedName: 'default',
          sourceModule: imp[2]!,
          kind: 'default',
          line: lineNo,
        })
      }
      for (const call of line.matchAll(/(?<!function )\b(\w+)\(/g)) {
        facts.refs.push({
          name: call[1]!,
          kind: 'call',
          qualifier: null,
          line: lineNo,
          col: call.index! + 1,
          enclosingSymbol: null,
        })
      }
    })
    return { facts, warning: null }
  },
}
