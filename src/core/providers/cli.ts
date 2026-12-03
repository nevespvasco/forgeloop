import { spawn } from 'node:child_process'
import { FILE_PROPOSAL_RULE } from '@shared/artifacts'
import { estimateTokens, type ProviderConfig } from '@shared/domain'
import { AppError } from '../errors'
import { childEnv, findExecutable } from './executable'
import type { Chunk, GenerateRequest, ModelProvider } from './types'

const STDERR_LIMIT = 8_000

/** Told to a CLI that may not edit, so it proposes files the user applies instead of answering that its edits were refused. */
export const READ_ONLY_RULE = `You cannot modify files in this run: do not try to edit or write them. Propose every change in your answer instead. ${FILE_PROPOSAL_RULE}`

/** Whether this run lets the provider edit the project: it must be allowed, have a folder to run in, and know how. */
export function canEditProject(config: ProviderConfig, request: { allowEdits?: boolean; cwd?: string }): boolean {
  return config.kind === 'cli' && !!request.allowEdits && !!request.cwd && !!config.editArgs?.length
}

/**
 * Build argv from the provider config. Exported for tests and for the settings preview. `allowEdits` adds the
 * provider's `editArgs`: before a trailing `-` (read the prompt from stdin) when there is one, else after the static args.
 */
export function buildCliArgs(config: ProviderConfig, model: string | undefined, prompt: string, allowEdits = false): string[] {
  const args = [...config.args]
  if (allowEdits && config.editArgs?.length) args.splice(args.at(-1) === '-' ? args.length - 1 : args.length, 0, ...config.editArgs)
  let usedModel = false
  let usedPrompt = false
  const mapped = args.map((arg) => {
    if (arg.includes('{model}')) {
      usedModel = true
      return arg.replaceAll('{model}', model ?? '')
    }
    if (arg.includes('{prompt}')) {
      usedPrompt = true
      return arg.replaceAll('{prompt}', prompt)
    }
    return arg
  })
  if (model && config.modelFlag && !usedModel) mapped.push(config.modelFlag, model)
  if (config.promptVia === 'arg' && !usedPrompt) mapped.push(prompt)
  return mapped
}

/**
 * Drives a user-installed command-line model (Claude CLI, Codex CLI, Gemini CLI, any script).
 * The prompt goes to stdin (default) or argv; stdout is streamed as the answer.
 */
export class CliProvider implements ModelProvider {
  readonly id: string
  readonly name: string

  constructor(private readonly config: ProviderConfig) {
    this.id = config.id
    this.name = config.name
  }

  async *generate(request: GenerateRequest): AsyncGenerator<Chunk> {
    const command = this.config.command?.trim()
    if (!command) throw new AppError(`${this.name} has no command configured.`, 'config')
    const executable = findExecutable(command)
    if (!executable)
      throw new AppError(
        `Command "${command}" was not found. Install it, or set its absolute path in Settings → Providers → ${this.name}.`,
        'config'
      )

    const model = request.model || this.config.defaultModel || undefined
    const edits = canEditProject(this.config, request)
    // Inside a project, a CLI that may not edit is told so: left alone it tries, is refused, and reports that instead of an answer.
    const system = [request.system, request.cwd && !edits ? READ_ONLY_RULE : undefined].filter(Boolean).join('\n\n')
    const fullPrompt = system ? `${system}\n\n---\n\n${request.prompt}` : request.prompt
    const args = buildCliArgs(this.config, model, fullPrompt, edits)

    const child = spawn(executable, args, {
      cwd: request.cwd,
      env: childEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      // Own process group, so cancelling also stops anything the CLI spawned (shells, tools).
      detached: true
    })

    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (d: string) => {
      stderr = (stderr + d).slice(-STDERR_LIMIT)
    })

    let spawnError: Error | undefined
    child.on('error', (e) => (spawnError = e))
    let closed = false
    const exit = new Promise<number | null>((resolve) =>
      child.on('close', (code) => {
        closed = true
        resolve(code)
      })
    )

    let timedOut = false
    const signalGroup = (signal: NodeJS.Signals) => {
      if (closed) return // never signal a pid that may have been recycled
      try {
        if (child.pid !== undefined) process.kill(-child.pid, signal)
      } catch {
        /* group already gone */
      }
    }
    const killTree = () => {
      signalGroup('SIGTERM')
      setTimeout(() => signalGroup('SIGKILL'), 2000).unref()
    }
    const onAbort = () => killTree()
    request.signal.addEventListener('abort', onAbort, { once: true })
    const timer =
      this.config.timeoutSec > 0
        ? setTimeout(() => {
            timedOut = true
            killTree()
          }, this.config.timeoutSec * 1000)
        : undefined

    child.stdin.on('error', () => undefined) // EPIPE when the CLI exits before reading
    if (this.config.promptVia === 'stdin') child.stdin.end(fullPrompt)
    else child.stdin.end()

    let produced = 0
    try {
      child.stdout.setEncoding('utf8')
      for await (const text of child.stdout as AsyncIterable<string>) {
        produced += text.length
        yield { type: 'text', text }
      }
      const code = await exit
      if (request.signal.aborted) throw new AppError('Cancelled', 'cancelled')
      if (spawnError) throw new AppError(`Could not start "${command}": ${spawnError.message}`, 'config')
      if (timedOut) throw new AppError(`${this.name} timed out after ${this.config.timeoutSec}s.`, 'timeout')
      if (code !== 0) {
        const tail = stderr.trim().split('\n').slice(-6).join('\n')
        throw new AppError(`${this.name} exited with code ${code}${tail ? `:\n${tail}` : ''}`, 'unknown')
      }
      yield { type: 'usage', usage: { inputTokens: estimateTokens(fullPrompt), outputTokens: Math.ceil(produced / 4) } }
    } finally {
      if (timer) clearTimeout(timer)
      request.signal.removeEventListener('abort', onAbort)
      killTree()
    }
  }
}
