import { execFileSync, spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { ProcessGuard } from './process'
import { FILE_PROPOSAL_RULE } from '@shared/artifacts'
import { EFFORT_LEVELS, estimateTokens, type CommandAccess, type EffortLevel, type ProviderConfig } from '@shared/domain'
import { AppError } from '../errors'
import { startApprovalBridge, type ApprovalBridge, type BridgeLauncher } from './approval-bridge/server'
import { ClaudeStreamParser, SESSION_ID } from './claude-stream'
import { commandAccessArgs, describeToolCall, isClaudeCli, sandboxEnv, sandboxScratchFor } from './command-access'
import { childEnv, findExecutable } from './executable'
import { sandboxReadable } from './sandbox-reads'
import { namesPathOutside } from './tool-paths'
import type { Chunk, GenerateRequest, ModelProvider } from './types'

/** How long one MCP tool call (a question to the user) may stay open: a day, so a person who steps away can still answer. */
const APPROVAL_TOOL_TIMEOUT_MS = '86400000'

const STDERR_LIMIT = 8_000

/** Claude CLI flag that stops it loading its own skills and slash commands. */
const DISABLE_OWN_SKILLS = '--disable-slash-commands'

/**
 * Claude CLI flag that loads only the MCP servers named by `--mcp-config` (the approval bridge) and none from the user's own settings, a
 * connector account or the project's `.mcp.json`. Those would be started around the app's trust gate, and their tool lists are written to the
 * cache on every call: on one trivial call, 22,965 tokens without the flag against 6,412 with it.
 */
const STRICT_MCP = '--strict-mcp-config'

/** Makes the Claude CLI ignore the `advisorModel` of the person's own settings, for this process only (ADR-0173). */
const DISABLE_ADVISOR = 'CLAUDE_CODE_DISABLE_ADVISOR_TOOL'

/** Claude CLI output format that carries real usage and the subscription limits (ADR-0069). It needs `--verbose` in print mode. */
const STREAM_JSON = 'stream-json'

/**
 * What the app remembers of the Claude CLI sessions it continues across steps (ADR-0132), for this process's life: the session's
 * total cost so far (the CLI reports a running total on resume) and the digests of the stable text already in the conversation, so
 * it is not sent again. Lost on restart: the next call then sends everything and reports no cost, which is the safe side.
 */
interface SessionMemory {
  cost?: number
  sent: Set<string>
}
const SESSIONS = new Map<string, SessionMemory>()
const MAX_REMEMBERED_SESSIONS = 200

function remember(id: string): SessionMemory {
  let entry = SESSIONS.get(id)
  if (!entry) {
    if (SESSIONS.size >= MAX_REMEMBERED_SESSIONS) SESSIONS.delete(SESSIONS.keys().next().value as string)
    entry = { sent: new Set() }
    SESSIONS.set(id, entry)
  }
  return entry
}

/** The session flags for one call: a new session the app names, or one it continues. Before a trailing `-` like every other flag. */
export function sessionArgs(args: string[], session: { newId?: string; resume?: string }): string[] {
  const flags = session.resume ? ['--resume', session.resume] : session.newId ? ['--session-id', session.newId] : []
  if (!flags.length) return args
  const out = [...args]
  out.splice(out.at(-1) === '-' ? out.length - 1 : out.length, 0, ...flags)
  return out
}

/**
 * The effort flag for one call (ADR-0135): only for the Claude CLI, only when the step asks for one, and never over an `--effort` the
 * person put in the provider's own arguments. Before a trailing `-` like every other flag. The CLI keeps it for that call only.
 */
export function effortArgs(config: ProviderConfig, args: string[], effort: EffortLevel | undefined): string[] {
  if (!effort || !isClaudeCli(config) || !EFFORT_LEVELS.includes(effort) || args.some((a) => a === '--effort' || a.startsWith('--effort='))) return args
  const out = [...args]
  out.splice(out.at(-1) === '-' ? out.length - 1 : out.length, 0, '--effort', effort)
  return out
}

/** The turn limit for one call (ADR-0166): only for the Claude CLI, only when the step has one, and never over a `--max-turns` of the provider's own arguments. */
export function maxTurnsArgs(config: ProviderConfig, args: string[], maxTurns: number | undefined): string[] {
  if (!maxTurns || !Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 1000 || !isClaudeCli(config) || args.some((a) => a === '--max-turns' || a.startsWith('--max-turns='))) return args
  const out = [...args]
  out.splice(out.at(-1) === '-' ? out.length - 1 : out.length, 0, '--max-turns', String(maxTurns))
  return out
}

/**
 * The Claude CLI's permission mode and settings sources for one call (ADR-0140), before a trailing `-` like every other flag:
 * - a call that may not edit runs in `dontAsk`, so a mode from the person's own settings (`auto`, say) cannot let a read-only step run
 *   commands or write files; a call that edits keeps the provider's `editArgs` (`acceptEdits`);
 * - an unattended call loads the person's own settings only, never the project's `.claude/settings*.json`: those are files in the
 *   worktree the agent can write, and their allow rules and hooks would apply before the app is asked.
 * A flag the person put in the provider's own arguments is kept.
 */
export function claudeModeArgs(config: ProviderConfig, args: string[], call: { edits: boolean; unattended: boolean }): string[] {
  if (!isClaudeCli(config)) return args
  const has = (flag: string): boolean => args.some((a) => a === flag || a.startsWith(`${flag}=`))
  const extra: string[] = []
  if (!call.edits && !has('--permission-mode')) extra.push('--permission-mode', 'dontAsk')
  if (call.unattended && !has('--setting-sources')) extra.push('--setting-sources', 'user')
  if (!extra.length) return args
  const out = [...args]
  out.splice(out.at(-1) === '-' ? out.length - 1 : out.length, 0, ...extra)
  return out
}

/** Told to a CLI that may not edit, so it proposes files the user applies instead of answering that its edits were refused. */
export const READ_ONLY_RULE = `You cannot modify files in this run: do not try to edit or write them. Propose every change in your answer instead. ${FILE_PROPOSAL_RULE}`

/** Told to a CLI that may not edit and only judges (a review): it reads what it needs, proposes no file and answers with its findings. */
export const READ_ONLY_REVIEW_RULE = 'You cannot modify files in this run and a review does not propose any: read the files you need, change nothing, write no file in your answer, and give your findings.'

/** Whether this run lets the provider edit the project: it must be allowed, have a folder to run in, and know how. */
export function canEditProject(config: ProviderConfig, request: { allowEdits?: boolean; cwd?: string }): boolean {
  return config.kind === 'cli' && !!request.allowEdits && !!request.cwd && !!config.editArgs?.length
}

/** Whether this run gives the provider command access (ADR-0034): the Claude CLI, allowed to edit, at a level above `edits`. */
/**
 * Whether the Claude CLI's sandbox can start on this machine (ADR-0158): on macOS it uses the system's own; on Linux it needs `bwrap` and
 * `socat`, and `bwrap` must really start (a kernel or AppArmor that refuses user namespaces makes it fail even when installed); nowhere
 * else. The CLI is also told to fail rather than run a command unsandboxed, so a wrong answer here is a failed step, never an unsandboxed
 * command. The Linux answer is worked out once per app start.
 */
export function sandboxAvailable(
  platform: NodeJS.Platform = process.platform,
  find: (command: string) => string | null = (c) => findExecutable(c),
  starts: (bwrap: string) => boolean = bwrapStarts
): boolean {
  if (platform === 'darwin') return true
  if (platform !== 'linux') return false
  const bwrap = find('bwrap')
  return bwrap !== null && find('socat') !== null && starts(bwrap)
}

let bwrapAnswer: boolean | undefined

/** One empty run of `bwrap` with the namespaces the sandbox uses, as an argument vector, a few seconds at most. */
function bwrapStarts(bwrap: string): boolean {
  if (bwrapAnswer !== undefined) return bwrapAnswer
  try {
    execFileSync(bwrap, ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-all', '--die-with-parent', '--', 'true'], { stdio: 'ignore', timeout: 5000, env: {} })
    bwrapAnswer = true
  } catch {
    bwrapAnswer = false
  }
  return bwrapAnswer
}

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
  if (isClaudeCli(config) && !args.includes(STRICT_MCP)) args.splice(args.at(-1) === '-' ? args.length - 1 : args.length, 0, STRICT_MCP)
  // The same for the output format: the app reads real usage and limits from stream-json, whatever format the saved provider names.
  if (isClaudeCli(config)) {
    const flag = args.indexOf('--output-format')
    if (flag !== -1 && flag + 1 < args.length) args[flag + 1] = STREAM_JSON
    else args.splice(args.at(-1) === '-' ? args.length - 1 : args.length, 0, '--output-format', STREAM_JSON)
    if (!args.includes('--verbose')) args.splice(args.at(-1) === '-' ? args.length - 1 : args.length, 0, '--verbose')
  }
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

  /**
   * The Claude CLI keeps a conversation across steps when the engine asks for one (ADR-0132): `session.key` starts a new session under
   * an id the app chooses, `session.resume` continues one. A resume that fails before any answer starts a new session once, with the
   * whole prompt. Every other CLI ignores sessions.
   */
  async *generate(request: GenerateRequest): AsyncGenerator<Chunk> {
    const keeps = isClaudeCli(this.config) && (request.session?.key !== undefined || request.session?.resume !== undefined)
    if (!keeps) {
      yield* this.call(request, {})
      return
    }
    const resume = request.session?.resume?.toLowerCase()
    if (resume && SESSION_ID.test(resume)) {
      let answered = false
      try {
        for await (const chunk of this.call(request, { resume })) {
          if (chunk.type === 'text') answered = true
          yield chunk
        }
        return
      } catch (error) {
        if (answered || request.signal.aborted || !(error instanceof AppError) || error.code !== 'unknown') throw error
      }
      yield* this.call(request, { newId: randomUUID(), notes: ['The earlier session could not be continued, so this step started a new one.'] })
      return
    }
    yield* this.call(request, { newId: randomUUID() })
  }

  private async *call(request: GenerateRequest, session: { newId?: string; resume?: string; notes?: string[] }): AsyncGenerator<Chunk> {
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
    const system = [request.system, request.cwd && !edits ? (request.proposeFiles === false ? READ_ONLY_REVIEW_RULE : READ_ONLY_RULE) : undefined].filter(Boolean).join('\n\n')
    // In a continued session, the instructions and the stable start of the prompt (task, project map) are already in the conversation
    // when the same text was sent before: they are not sent again (the same rule as the ACP client).
    const sessionId = session.resume ?? session.newId
    const memory = sessionId ? remember(sessionId) : undefined
    const stable = Math.min(request.stablePromptChars ?? 0, request.prompt.length)
    const digest = memory && stable > 0 ? createHash('sha256').update(system).update('\u0000').update(request.prompt.slice(0, stable)).digest('hex') : undefined
    const unchanged = !!session.resume && digest !== undefined && !!memory?.sent.has(digest)
    const body = unchanged
      ? `[The instructions and project context are unchanged since earlier in this conversation (${system.length + stable} characters, sha256 ${(digest as string).slice(0, 12)}). Use what you already have.]\n\n---\n\n${request.prompt.slice(stable)}`
      : system
        ? `${system}\n\n---\n\n${request.prompt}`
        : request.prompt
    const fullPrompt = body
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
              const outside = request.cwd ? await namesPathOutside(request.cwd, input).catch(() => true) : false
              return await onPermission({ tool, text: describeToolCall(tool, input), ...(outside ? { outsideProject: true } : {}) })
            } finally {
              if (--waiting === 0) resume()
            }
          })
        : undefined

    // The sandbox is asked for only on the autopilot's runs (`resolveRunAccess`); where it cannot start, the allowed list applies as before.
    const env = bridge ? { ...childEnv(), MCP_TOOL_TIMEOUT: APPROVAL_TOOL_TIMEOUT_MS } : childEnv()
    if (request.disableAdvisor && isClaudeCli(this.config)) env[DISABLE_ADVISOR] = '1'
    const folder = access?.sandbox && request.cwd && sandboxAvailable() ? request.cwd : undefined
    // The scratch folder next to the working folder, the one place outside it a sandboxed command may write (ADR-0158). Reads outside the
    // folder are blocked, so the scratch folder and what the tools need (their installs, browser caches, the repository's `.git`) are reopened.
    const scratch = folder ? sandboxScratchFor(folder) : undefined
    const sandbox = folder && scratch ? { folder, envNames: Object.keys(env), readable: [scratch, ...sandboxReadable(folder)] } : undefined
    if (sandbox && scratch) {
      await mkdir(scratch, { recursive: true, mode: 0o700 }).catch(async (error: unknown) => {
        await bridge?.close()
        throw error
      })
      Object.assign(env, sandboxEnv(scratch))
    }
    const built = buildCliArgs(this.config, model, fullPrompt, edits, access ? commandAccessArgs(access, bridge, sandbox) : [])
    const args = maxTurnsArgs(this.config, effortArgs(this.config, sessionArgs(claudeModeArgs(this.config, built, { edits, unattended: request.unattended === true }), session), request.effort), request.maxTurns)
    if (sessionId) yield { type: 'session', sessionId, how: session.resume ? 'resume' : 'new', notes: session.notes ?? [] }
    const child = (() => {
      try {
        return spawn(executable, args, {
          cwd: request.cwd,
          env,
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
      guard.touch()
    })

    let spawnError: Error | undefined
    child.on('error', (e) => (spawnError = e))
    // The time limit is a limit on silence (ADR-0075): any output restarts it, and it stops while a question waits for the user.
    const guard = new ProcessGuard(child, this.config.timeoutSec * 1000)
    const onAbort = () => guard.killTree()
    request.signal.addEventListener('abort', onAbort, { once: true })
    pause = guard.disarm
    resume = guard.arm
    guard.arm()

    child.stdin.on('error', () => undefined) // EPIPE when the CLI exits before reading
    if (this.config.promptVia === 'stdin') child.stdin.end(fullPrompt)
    else child.stdin.end()

    let produced = 0
    // Claude CLI output is stream-json lines; every other CLI's stdout is the answer as it comes.
    const stream = isClaudeCli(this.config)
      ? new ClaudeStreamParser({ reportCost: this.config.billing !== 'subscription', providerArgs: this.config.args, ...(request.cwd ? { folder: request.cwd } : {}), ...(session.resume ? { resumed: { ...(memory?.cost !== undefined ? { costBefore: memory.cost } : {}) } } : {}) })
      : undefined
    try {
      child.stdout.setEncoding('utf8')
      for await (const text of child.stdout as AsyncIterable<string>) {
        guard.touch()
        produced += text.length
        if (stream) yield* stream.push(text)
        else yield { type: 'text', text }
      }
      const code = await guard.exit
      if (request.signal.aborted) throw new AppError('Cancelled', 'cancelled')
      if (spawnError) throw new AppError(`Could not start "${command}": ${spawnError.message}`, 'config')
      if (guard.timedOut) throw new AppError(`${this.name} stopped responding: no output for ${this.config.timeoutSec}s.`, 'timeout')
      if (code !== 0) {
        // The CLI says why on its output, such as a login that expired or a limit, and often nothing on stderr.
        stream?.end()
        if (stream?.error) throw new AppError(`${this.name} reported an error: ${stream.error}`, 'unknown')
        const tail = stderr.trim().split('\n').slice(-6).join('\n')
        throw new AppError(`${this.name} exited with code ${code}${tail ? `:\n${tail}` : ''}`, 'unknown')
      }
      if (stream) {
        const rest = stream.end()
        for (const chunk of rest) if (chunk.type === 'text') produced = chunk.text.length
        yield* rest
        if (stream.error) throw new AppError(`${this.name} reported an error: ${stream.error}`, 'unknown')
        if (memory) {
          if (stream.sessionCost !== undefined) memory.cost = stream.sessionCost
          if (digest !== undefined) memory.sent.add(digest)
        }
        if (stream.sawResult) return // its usage came with the answer
      }
      yield { type: 'usage', usage: { inputTokens: estimateTokens(fullPrompt), outputTokens: Math.ceil(produced / 4) } }
    } finally {
      guard.stop()
      request.signal.removeEventListener('abort', onAbort)
      guard.killTree()
      await bridge?.close()
    }
  }
}
