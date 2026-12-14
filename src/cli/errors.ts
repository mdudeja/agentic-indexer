/** An error caused by how the command was invoked; printed without a stack trace. */
export class UsageError extends Error {
  override name = 'UsageError'
}

/** Returns true for errors that should be shown to the user as a plain message. */
export function isUserFacingError(error: unknown): error is Error {
  if (!(error instanceof Error)) return false
  if (error instanceof UsageError || error.name === 'ConfigError') return true
  return 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS')
}
