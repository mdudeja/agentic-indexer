import type { DeclarationContext, LanguagePack } from '../types'
import { resolvePythonImport } from '../_shared/resolvers/python'
import python from './python.scm' with { type: 'text' }

/** Public: no leading underscore, at module level or a member of a public class. Dunder methods count as public. */
function isExported({ name, parent, parentKind }: DeclarationContext): boolean {
  const isDunder = /^__\w+__$/.test(name)
  if (name.startsWith('_') && !isDunder) return false
  if (!parent) return true
  return (
    parentKind === 'class' &&
    !parent.split('.').some((part) => part.startsWith('_'))
  )
}

export const pythonPack: LanguagePack = {
  id: 'python',
  extensions: ['py', 'pyi'],
  grammar: 'python',
  queries: [python],
  docstringStyle: 'body-string',
  docComment: { style: 'body-string', quote: '"""' },
  declarationWrappers: ['decorated_definition'],
  localScopes: ['function_definition', 'lambda'],
  ignoreRefsIn: ['import_statement', 'import_from_statement'],
  isExported,
  resolveImport: resolvePythonImport,
}
