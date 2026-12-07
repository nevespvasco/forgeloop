/**
 * Terminals an ACP agent asks the app to run (ADR-0054). The agent names a program and arguments; the app decides, runs
 * it with an argument vector (never a shell), in a folder inside the workspace, with the allow-listed environment, and
 * keeps its output for the agent to read. Everything is stopped when the step ends.
 */
import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { AppError } from '../errors'
import { runCommand, type CommandResult } from '../exec'
import { splitCommandLine } from '../policy/checks'

export interface TerminalRequest {
  command: string
  args?: string[]
  cwd?: string | null
  outputByteLimit?: number | null
}

export interface TerminalOutput {
  output: string
  truncated: boolean
  exitStatus?: { exitCode: number | null; signal: string | null }
}

interface Entry {
  abort: AbortController
  done: Promise<CommandResult>
  output: string
  limit: number
  truncated: boolean
  result?: CommandResult
}

/** The program and arguments of a request. A bare `npm test` with no arguments is split into words, never run by a shell. */
export function argvOf(request: TerminalRequest): string[] {
  const args = request.args ?? []
  if (args.length === 0 && /\s/.test(request.command.trim())) {
    const words = splitCommandLine(request.command)
    if (!words?.length) throw new AppError('That command line cannot be run without a shell.', 'invalid')
    return words
  }
  return [request.command, ...args]
}

export class TerminalManager {
  private readonly entries = new Map<string, Entry>()
  private counter = 0

  constructor(
    private readonly root: string,
    private readonly limits: { timeoutSec: number; outputLimitBytes: number }
  ) {}

  /** The folder to run in, confined to the workspace. */
  private async folder(cwd: string | null | undefined): Promise<string> {
    const root = await realpath(this.root)
    if (!cwd) return root
    const target = await realpath(isAbsolute(cwd) ? cwd : `${root}${sep}${cwd}`).catch(() => {
      throw new AppError('That folder does not exist.', 'invalid')
    })
    const rel = relative(root, target)
    if (rel.startsWith('..') || isAbsolute(rel)) throw new AppError('Refusing to run outside the workspace.', 'invalid')
    return target
  }

  /** Start a program. The policy was asked before this is called. */
  async create(request: TerminalRequest, signal: AbortSignal): Promise<string> {
    const argv = argvOf(request)
    const [file, ...args] = argv
    if (!file) throw new AppError('The command is empty.', 'invalid')
    const cwd = await this.folder(request.cwd)
    const id = `term_${++this.counter}`
    const abort = new AbortController()
    const relay = (): void => abort.abort()
    signal.addEventListener('abort', relay, { once: true })
    const limit = Math.min(Math.max(request.outputByteLimit ?? this.limits.outputLimitBytes, 1), this.limits.outputLimitBytes)
    const entry: Entry = { abort, output: '', limit, truncated: false, done: undefined as unknown as Promise<CommandResult> }
    entry.done = runCommand(argv.join(' '), {
      cwd,
      timeoutMs: this.limits.timeoutSec * 1000,
      signal: abort.signal,
      argv: { file, args },
      onData: (text) => {
        entry.output += text
        if (Buffer.byteLength(entry.output) > limit) {
          entry.output = Buffer.from(entry.output).subarray(-limit).toString('utf8')
          entry.truncated = true
        }
      }
    }).then(
      (result) => (entry.result = result),
      (error) => (entry.result = { exitCode: null, output: error instanceof Error ? error.message : String(error), timedOut: false })
    )
    void entry.done.finally(() => signal.removeEventListener('abort', relay))
    this.entries.set(id, entry)
    return id
  }

  private get(id: string): Entry {
    const entry = this.entries.get(id)
    if (!entry) throw new AppError('Unknown terminal.', 'invalid')
    return entry
  }

  output(id: string): TerminalOutput {
    const entry = this.get(id)
    return {
      output: entry.output || (entry.result && entry.result.exitCode === null ? entry.result.output : ''),
      truncated: entry.truncated,
      ...(entry.result ? { exitStatus: { exitCode: entry.result.exitCode, signal: entry.result.exitCode === null ? 'SIGTERM' : null } } : {})
    }
  }

  async waitForExit(id: string): Promise<{ exitCode: number | null; signal: string | null }> {
    const entry = this.get(id)
    const result = await entry.done
    return { exitCode: result.exitCode, signal: result.exitCode === null ? 'SIGTERM' : null }
  }

  kill(id: string): void {
    this.get(id).abort.abort()
  }

  release(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    entry.abort.abort()
    this.entries.delete(id)
  }

  /** The end of the step: nothing the agent started keeps running. */
  async dispose(): Promise<void> {
    const all = [...this.entries.values()]
    for (const e of all) e.abort.abort()
    await Promise.allSettled(all.map((e) => e.done))
    this.entries.clear()
  }
}
