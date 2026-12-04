import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'

/** How long one call to a device tool (`adb`, `emulator -list-avds`, `xcrun simctl …`) may take unless told otherwise. */
export const TOOL_TIMEOUT_MS = 15_000

export interface ToolResult {
  ok: boolean
  stdout: string
  stderr: string
}

/**
 * Runs a device tool with `execFile` (never a shell) and a time limit. A failure, a timeout or a cancel is a result, not an
 * exception: the drivers decide what each one means.
 */
export function runTool(file: string, args: string[], env: NodeJS.ProcessEnv, signal?: AbortSignal, timeoutMs = TOOL_TIMEOUT_MS): Promise<ToolResult> {
  return new Promise((resolve) => {
    execFile(file, args, { env, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, ...(signal ? { signal } : {}) }, (error, stdout, stderr) =>
      resolve({ ok: !error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    )
  })
}

export function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** The last few lines of what a tool said, for an error message the user can act on. */
export function tail(text: string, lines = 6): string {
  return text.trim().split('\n').slice(-lines).join('\n')
}

export interface BufferResult {
  ok: boolean
  stdout: Buffer
  stderr: string
}

/** Like `runTool`, for output that is not text (a screenshot). Capped at `maxBytes`; a larger answer counts as a failure. */
export function runToolBuffer(file: string, args: string[], env: NodeJS.ProcessEnv, signal?: AbortSignal, timeoutMs = TOOL_TIMEOUT_MS, maxBytes = 25 * 1024 * 1024): Promise<BufferResult> {
  return new Promise((resolve) => {
    execFile(file, args, { env, timeout: timeoutMs, maxBuffer: maxBytes, encoding: 'buffer', ...(signal ? { signal } : {}) }, (error, stdout, stderr) =>
      resolve({ ok: !error, stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? '')), stderr: String(stderr ?? '') })
    )
  })
}

/**
 * Quotes one value for the shell on an Android device. `adb shell a b c` joins its arguments with spaces and the phone's
 * `sh` parses the result again, so a value with a space, `;`, `$` or a quote would change meaning. Inside single quotes
 * nothing is special; a single quote itself is closed, escaped and reopened. A NUL cannot be quoted and is refused.
 */
export function quoteForDeviceShell(value: string): string {
  if (value.includes('\0')) throw new Error('A value for the device shell contains a NUL byte.')
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** The PNG file signature; a screenshot that does not start with it is not stored. */
export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
export const isPng = (data: Uint8Array): boolean => data.length > PNG_SIGNATURE.length && PNG_SIGNATURE.every((byte, i) => data[i] === byte)
