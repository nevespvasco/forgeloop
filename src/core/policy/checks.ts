/**
 * The commands an autonomy policy runs before it approves something by itself (ADR-0052). Each is split into a program
 * and its arguments and started without a shell, so nothing in the text can become shell syntax.
 */
import { splitCommandLine } from '@shared/domain-helpers'
import { runCommand } from '../exec'

export { splitCommandLine }

export interface ChecksOptions {
  cwd: string | undefined
  signal: AbortSignal
  /** Per command. */
  timeoutMs?: number
}

/** True when every command exits with 0. A command that cannot be parsed or started counts as failed. */
export async function runChecks(commands: readonly string[], options: ChecksOptions): Promise<boolean> {
  if (commands.length === 0 || !options.cwd) return false
  for (const line of commands) {
    const words = splitCommandLine(line)
    if (!words) return false
    try {
      const result = await runCommand(line, {
        cwd: options.cwd,
        timeoutMs: options.timeoutMs ?? 10 * 60_000,
        signal: options.signal,
        argv: { file: words[0] as string, args: words.slice(1) }
      })
      if (result.exitCode !== 0 || result.timedOut) return false
    } catch {
      return false
    }
  }
  return true
}
