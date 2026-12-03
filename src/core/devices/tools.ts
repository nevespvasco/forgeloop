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
