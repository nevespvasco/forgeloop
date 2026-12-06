/**
 * The commands an autonomy policy runs before it approves something by itself (ADR-0052). Each is split into a program
 * and its arguments and started without a shell, so nothing in the text can become shell syntax.
 */
import { runCommand } from '../exec'

/** Splits `npm run test -- --silent` into words. Single and double quotes group words; there is no escaping and no expansion. */
export function splitCommandLine(line: string): string[] | null {
  const words: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  let started = false
  for (const ch of line.trim()) {
    if (quote) {
      if (ch === quote) quote = undefined
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      started = true
    } else if (/\s/.test(ch)) {
      if (started || current) words.push(current)
      current = ''
      started = false
    } else current += ch
  }
  if (quote) return null // an unclosed quote is a mistake, not something to guess at
  if (started || current) words.push(current)
  return words.length > 0 ? words : null
}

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
