/** Errors with a stable `code` so callers can branch without parsing messages. */
export type ErrorCode =
  | 'auth'
  | 'rate-limit'
  | 'overloaded'
  | 'network'
  | 'bad-request'
  | 'not-found'
  | 'timeout'
  | 'cancelled'
  | 'config'
  | 'invalid'
  | 'truncated'
  | 'unknown'

export class AppError extends Error {
  constructor(
    message: string,
    readonly code: ErrorCode = 'unknown',
    readonly options: { retryable?: boolean; cause?: unknown } = {}
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'AppError'
  }

  get retryable(): boolean {
    return this.options.retryable ?? false
  }
}

export function isAbort(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === 'AbortError') ||
    (error instanceof AppError && error.code === 'cancelled')
  )
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : 'Unknown error'
}
