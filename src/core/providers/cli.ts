import { spawn } from 'node:child_process'
import { FILE_PROPOSAL_RULE } from '@shared/artifacts'
import { estimateTokens, type CommandAccess, type ProviderConfig } from '@shared/domain'
import { AppError } from '../errors'
import { startApprovalBridge, type ApprovalBridge, type BridgeLauncher } from './approval-bridge/server'
import { commandAccessArgs, describeToolCall, isClaudeCli } from './command-access'
import { childEnv, findExecutable } from './executable'
import type { Chunk, GenerateRequest, ModelProvider } from './types'

/** How long one MCP tool call (a question to the user) may stay open: a day, so a person who steps away can still answer. */
const APPROVAL_TOOL_TIMEOUT_MS = '86400000'

const STDERR_LIMIT = 8_000

/** Claude CLI flag that stops it loading its own skills and slash commands. */
const DISABLE_OWN_SKILLS = '--disable-slash-commands'

/** Told to a CLI that may not edit, so it proposes files the user applies instead of answering that its edits were refused. */
export const READ_ONLY_RULE = `You cannot modify files in this run: do not try to edit or write them. Propose every change in your answer instead. ${FILE_PROPOSAL_RULE}`

/** Whether this run lets the provider edit the project: it must be allowed, have a folder to run in, and know how. */
export function canEditProject(config: ProviderConfig, request: { allowEdits?: boolean; cwd?: string }): boolean {
  return config.kind === 'cli' && !!request.allowEdits && !!request.cwd && !!config.editArgs?.length
}

/** Whether this run gives the provider command access (ADR-0034): the Claude CLI, allowed to edit, at a level above `edits`. */
export function activeCommandAccess(config: ProviderConfig, request: Pick<GenerateRequest, 'allowEdits' | 'cwd' | 'commandAccess'>): CommandAccess | undefined {
  const access = request.commandAccess
  if (!access || access.level === 'edits') return undefined
  return canEditProject(config, request) && isClaudeCli(config) ? access : undefined
}

/**
 * Build argv from the provider config. Exported for tests and for the settings preview. `allowEdits` adds the
 * provider's `editArgs`, then `extraArgs` (command access): before a trailing `-` (read the prompt from stdin) when
 * there is one, else after the static args.
 */
export function buildCliArgs(config: ProviderConfig, model: string | undefined, prompt: string, allowEdits = false, extraArgs: readonly string[] = []): string[] {
  const args = [...config.args]
  // The Claude CLI loads skills and slash commands from ~/.claude and the project on its own, around the app's trust gate
  // (ADR-0020). Skills reach it only as text in the prompt, so its own loading is switched off. Done here, not in the preset,
  // because a saved provider keeps the arguments it was saved with.
  if (isClaudeCli(config) && !args.includes(DISABLE_OWN_SKILLS)) args.splice(args.at(-1) === '-' ? args.length - 1 : args.length, 0, DISABLE_OWN_SKILLS)
  if (allowEdits && config.editArgs?.length) args.splice(args.at(-1) === '-' ? args.length - 1 : args.length, 0, ...config.editArgs, ...extraArgs)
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

  /** `bridge` says how to start the approval script; without it a command that needs an answer is refused, as before. */
  constructor(
    private readonly config: ProviderConfig,
    private readonly bridge?: BridgeLauncher
  ) {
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
    const access = activeCommandAccess(this.config, request)

    // Questions the CLI cannot settle with its rules go to the user through a private socket (ADR-0034).
    let waiting = 0
    let pause: () => void = () => undefined
    let resume: () => void = () => undefined
    const onPermission = request.onPermission
    const bridge =
      access && onPermission && this.bridge
        ? await startApprovalBridge(this.bridge, async (tool, input) => {
            if (waiting++ === 0) pause()
            try {
              return await onPermission({ tool, text: describeToolCall(tool, input) })
            } finally {
              if (--waiting === 0) resume()
            }
          })
        : undefined

    const args = buildCliArgs(this.config, model, fullPrompt, edits, access ? commandAccessArgs(access, bridge) : [])
    const child = (() => {
      try {
        return spawn(executable, args, {
          cwd: request.cwd,
          env: bridge ? { ...childEnv(), MCP_TOOL_TIMEOUT: APPROVAL_TOOL_TIMEOUT_MS } : childEnv(),
          stdio: ['pipe', 'pipe', 'pipe'],
          // Own process group, so cancelling also stops anything the CLI spawned (shells, tools).
          detached: true
        })
      } catch (error) {
        void bridge?.close()
        throw error
      }
    })()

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
    // The time limit counts only the time the tool itself spends: it stops while a question waits for the user.
    const limitMs = this.config.timeoutSec * 1000
    let leftMs = limitMs
    let armedAt = 0
    let timer: NodeJS.Timeout | undefined
    let finished = false
    const arm = () => {
      if (limitMs <= 0 || finished) return
      armedAt = Date.now()
      timer = setTimeout(() => {
        timedOut = true
        killTree()
      }, Math.max(leftMs, 1))
    }
    const disarm = () => {
      if (!timer) return
      clearTimeout(timer)
      timer = undefined
      leftMs -= Date.now() - armedAt
    }
    pause = disarm
    resume = arm
    arm()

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
      finished = true
      disarm()
      request.signal.removeEventListener('abort', onAbort)
      killTree()
      await bridge?.close()
    }
  }
}
