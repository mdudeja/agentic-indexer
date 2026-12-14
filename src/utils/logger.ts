import { FileLogger } from './FileLogger'

/** Log levels in increasing severity. */
export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARNING = 2,
  ERROR = 3,
  NONE = 4,
}

let currentLevel = parseLogLevel(process.env.IDXR_LOG_LEVEL)
let fileLogger: FileLogger | null = null

/** Parses a level name such as `debug` or `warn`; unknown or missing values mean WARNING. */
export function parseLogLevel(level: string | undefined): LogLevel {
  switch (level?.toUpperCase()) {
    case 'DEBUG':
      return LogLevel.DEBUG
    case 'INFO':
      return LogLevel.INFO
    case 'ERROR':
      return LogLevel.ERROR
    case 'NONE':
      return LogLevel.NONE
    default:
      return LogLevel.WARNING
  }
}

/** Sets the minimum level that is emitted. */
export function setLogLevel(level: LogLevel): void {
  currentLevel = level
}

/** Mirrors every emitted line into a rotating log file, or stops doing so when given null. */
export function setLogFile(path: string | null): void {
  fileLogger = path ? new FileLogger(path) : null
}

/** Formats an argument for a log line; errors include their stack. */
function formatArg(arg: unknown): string {
  if (arg instanceof Error) return `${arg.name}: ${arg.message}\n${arg.stack}`
  if (typeof arg !== 'object') return String(arg)
  try {
    return JSON.stringify(arg, null, 2)
  } catch {
    return String(arg)
  }
}

/** Builds one log line with timestamp and level. */
export function formatLogLine(
  level: string,
  message: string,
  args: unknown[],
): string {
  const suffix = args.length > 0 ? ' ' + args.map(formatArg).join(' ') : ''
  return `[AgIdxr] [${new Date().toISOString()}] [${level}] ${message}${suffix}`
}

/** Emits a line on stderr (stdout is reserved for MCP and command output) and to the log file if enabled. */
function emit(
  level: LogLevel,
  label: string,
  message: string,
  args: unknown[],
): void {
  if (level < currentLevel) return
  const line = formatLogLine(label, message, args)
  console.error(line)
  void fileLogger?.write(line)
}

export const logError = (message: string, ...args: unknown[]) =>
  emit(LogLevel.ERROR, 'ERROR', message, args)
export const logWarning = (message: string, ...args: unknown[]) =>
  emit(LogLevel.WARNING, 'WARNING', message, args)
export const logInfo = (message: string, ...args: unknown[]) =>
  emit(LogLevel.INFO, 'INFO', message, args)
export const logDebug = (message: string, ...args: unknown[]) =>
  emit(LogLevel.DEBUG, 'DEBUG', message, args)
