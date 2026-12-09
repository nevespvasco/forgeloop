/**
 * An ACP agent as a model provider (ADR-0053, ADR-0054, ADR-0055): the app is the client, the agent is a program the user installed.
 *
 * One agent process holds one session. By default a model step gets its own, started for the step and closed after it. When the
 * run asks for shared sessions (`request.session.key`), the process stays in a pool for the run, so the next step continues the
 * same conversation, and the engine closes the pool when the run ends. What the agent asks permission for comes back through
 * `onPermission`; files and terminals are offered through `workspace` only when the policy asks for it.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import * as acp from '@agentclientprotocol/sdk'
import { estimateTokens, type AgentToolCall, type ProviderConfig } from '@shared/domain'
import { AppError } from '../../errors'
import { createHash } from 'node:crypto'
import { READ_ONLY_RULE } from '../cli'
import { childEnv, findExecutable } from '../executable'
import { ProcessGuard } from '../process'
import type { AgentWorkspace, Chunk, GenerateRequest, ModelProvider } from '../types'
import { MODE_WORDS, parseConfigOptions, pickConfigValue, THOUGHT_LEVEL_WORDS, type ConfigOption } from './config'
import type { McpServerSpec } from '../../mcp/host'
import { ChunkQueue } from './queue'
import { MAX_MESSAGE_BYTES, parsePermission, parseUpdate, pickOption } from './schemas'

const STDERR_LIMIT = 8_000
/** How long a polite `session/cancel` gets before the process is stopped. */
const CANCEL_GRACE_MS = 2000
/** The only protocol version spoken here (ADR-0053). */
const SUPPORTED_VERSION = 1

type Ctx = Parameters<Parameters<ReturnType<typeof acp.client>['connectWith']>[1]>[0]

/** Everything that belongs to one prompt: what the connection's handlers need to answer the agent while it runs. */
interface Turn {
  request: GenerateRequest
  queue: ChunkQueue<Chunk>
  cancelling: boolean
  openPermission?: () => void
  permissionChain: Promise<unknown>
  produced: number
  thought: string
  costReported: boolean
  toolState: Map<string, AgentToolCall>
  toolTerminals: Map<string, string[]>
  emitted: Set<string>
  lastSent: Map<string, AgentToolCall>
}

/** Past this share of the agent's context window, instructions are sent again in full instead of pointing back at the earlier message. */
const DEDUPE_MAX_FILL = 0.5

/** Identifies the instructions and stable context of a step: if it matches an earlier one, the text did not change. */
export const contextDigest = (system: string, stableBlock: string): string => createHash('sha256').update(system).update('\0').update(stableBlock).digest('hex')

/** Agents with a session that outlives one step, by `session.key` (the run and the provider). */
const POOL = new Map<string, AgentProcess>()

/** Closes the shared sessions of a run. Safe to call when there are none. */
export async function closeAgentSessions(prefix: string): Promise<void> {
  const mine = [...POOL.entries()].filter(([key]) => key.startsWith(prefix))
  for (const [key] of mine) POOL.delete(key)
  await Promise.allSettled(mine.map(([, agent]) => agent.close()))
}

class AgentProcess {
  turn: Turn | undefined
  dead = false
  sessionId = ''
  /** How the session was obtained: `new`, or `resume` / `load` of an earlier one. */
  how: 'new' | 'resume' | 'load' = 'new'
  options: ConfigOption[] = []
  readonly applied = new Map<string, string>()
  canClose = false
  takesImages = false
  /** The session's running cost as the agent last reported it (USD). */
  private lastCost = 0
  /** Digests of the instructions and stable context this live session has already been sent in full (see `contextDigest`). */
  readonly sentContext = new Set<string>()
  /** How full the agent said its context window is, 0 to 1. */
  contextFill = 0
  stderr = ''
  spawnError: Error | undefined
  private ctx!: Ctx
  private release!: () => void
  private connection!: Promise<void>
  private failure: unknown

  private constructor(
    readonly name: string,
    readonly child: ChildProcess,
    readonly guard: ProcessGuard,
    private readonly scratch: string | undefined,
    private readonly timeoutSec: number
  ) {}

  static async open(config: ProviderConfig, executable: string, cwd: string, scratch: string | undefined, resume: string | undefined, workspace: boolean, terminals: boolean, mcpServers: McpServerSpec[], elicit: boolean): Promise<AgentProcess> {
    const child = spawn(executable, config.args, { cwd, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'], detached: true })
    const agent = new AgentProcess(config.name, child, new ProcessGuard(child, config.timeoutSec * 1000), scratch, config.timeoutSec)
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (d: string) => {
      agent.stderr = (agent.stderr + d).slice(-STDERR_LIMIT)
      agent.guard.touch()
    })
    child.on('error', (e) => (agent.spawnError = e))
    child.stdin.on('error', () => undefined) // EPIPE when the agent exits first
    const stream = acp.ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>, {
      maxMessageBytes: MAX_MESSAGE_BYTES
    })
    // Anything the agent writes shows it is alive: the time limit is a limit on silence (ADR-0075).
    child.stdout.on('data', agent.guard.touch)
    const closed = new Promise<void>((resolve) => (agent.release = resolve))
    void agent.guard.exit.then(() => agent.release())
    const ready = new Promise<Ctx>((resolve, reject) => {
      agent.connection = acp
        .client({ name: 'forgeloop' })
        .onRequest(acp.methods.client.session.requestPermission, (ctx) => agent.handlePermission(ctx.params))
        .onNotification(acp.methods.client.session.update, (ctx) => agent.onUpdate(ctx.params.update))
        .onRequest(acp.methods.client.fs.readTextFile, async (ctx) => ({ content: await agent.workspace().readFile(ctx.params.path, { line: ctx.params.line, limit: ctx.params.limit }) }))
        .onRequest(acp.methods.client.fs.writeTextFile, async (ctx) => {
          await agent.workspace().writeFile(ctx.params.path, ctx.params.content)
          return {}
        })
        .onRequest(acp.methods.client.elicitation.create, (ctx) => agent.handleElicitation(ctx.params))
        .onRequest(acp.methods.client.terminal.create, async (ctx) => {
          const p = ctx.params
          return { terminalId: await agent.terminals().create({ command: p.command, args: p.args ?? [], cwd: p.cwd, outputByteLimit: p.outputByteLimit }) }
        })
        .onRequest(acp.methods.client.terminal.output, (ctx) => agent.terminals().output(ctx.params.terminalId))
        .onRequest(acp.methods.client.terminal.waitForExit, (ctx) => agent.terminals().waitForExit(ctx.params.terminalId))
        .onRequest(acp.methods.client.terminal.kill, (ctx) => (agent.terminals().kill(ctx.params.terminalId), {}))
        .onRequest(acp.methods.client.terminal.release, (ctx) => (agent.terminals().release(ctx.params.terminalId), {}))
        .connectWith(stream, async (ctx) => {
          resolve(ctx)
          await closed
        })
        .then(
          () => void (agent.dead = true),
          (error) => {
            agent.dead = true
            agent.failure = error
            reject(error)
            agent.turn?.queue.fail(error)
          }
        )
    })
    try {
      agent.ctx = await ready
      const capabilities: acp.ClientCapabilities = {
        ...(workspace ? { fs: { readTextFile: true, writeTextFile: true }, ...(terminals ? { terminal: true } : {}) } : {}),
        ...(elicit ? { elicitation: { form: {} } } : {})
      }
      const init = await agent.ctx.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: capabilities })
      if (init.protocolVersion !== SUPPORTED_VERSION)
        throw new AppError(`${config.name} speaks ACP version ${init.protocolVersion}; Forgeloop supports version ${SUPPORTED_VERSION}.`, 'config')
      const caps = init.agentCapabilities
      const servers: acp.McpServer[] = mcpServers.map((m) => ({ name: m.name, command: m.command, args: m.args, env: m.env }))
      agent.canClose = !!caps?.sessionCapabilities?.close
      agent.takesImages = !!caps?.promptCapabilities?.image
      let response: { sessionId?: string; configOptions?: unknown } | undefined
      if (resume && caps?.sessionCapabilities?.resume) {
        response = await agent.ctx.request(acp.methods.agent.session.resume, { sessionId: resume, cwd, mcpServers: servers }).catch(() => undefined)
        if (response) (agent.sessionId = resume), (agent.how = 'resume')
      } else if (resume && caps?.loadSession) {
        // The agent replays the old conversation as updates; with no turn open they are dropped.
        response = await agent.ctx.request(acp.methods.agent.session.load, { sessionId: resume, cwd, mcpServers: servers }).catch(() => undefined)
        if (response) (agent.sessionId = resume), (agent.how = 'load')
      }
      if (!agent.sessionId) {
        const created = await agent.ctx.request(acp.methods.agent.session.new, { cwd, mcpServers: servers })
        agent.sessionId = created.sessionId
        response = created
      }
      agent.options = parseConfigOptions(response?.configOptions)
      return agent
    } catch (error) {
      await agent.close()
      throw agent.spawnError ?? error
    }
  }

  private workspace(): AgentWorkspace {
    const w = this.turn?.request.workspace
    if (!w) throw new AppError('Files through the app were not offered.', 'invalid')
    return w
  }

  private terminals(): NonNullable<AgentWorkspace['terminals']> {
    const t = this.turn?.request.workspace?.terminals
    if (!t) throw new AppError('Terminals through the app were not offered.', 'invalid')
    return t
  }

  private handlePermission(raw: unknown): Promise<acp.RequestPermissionResponse> {
    const turn = this.turn
    const cancelled: acp.RequestPermissionResponse = { outcome: { outcome: 'cancelled' } }
    if (!turn) return Promise.resolve(cancelled)
    const run = async (): Promise<acp.RequestPermissionResponse> => {
      if (turn.cancelling) return cancelled
      const ask = parsePermission(raw)
      const onPermission = turn.request.onPermission
      if (!ask || !onPermission) {
        // Nobody to ask, or something we cannot read: refuse. A refusal goes back as a plain "no", the turn carries on.
        const id = ask ? pickOption(ask.options, false) : undefined
        return id ? { outcome: { outcome: 'selected', optionId: id } } : cancelled
      }
      this.guard.disarm() // the time limit counts the agent's own time, not a person's
      try {
        const answer = await new Promise<Awaited<ReturnType<typeof onPermission>> | 'cancelled'>((resolve, reject) => {
          turn.openPermission = () => resolve('cancelled')
          onPermission({ tool: ask.tool, text: ask.text, toolKind: ask.toolKind }).then(resolve, reject)
        })
        if (answer === 'cancelled') return cancelled
        const id = pickOption(ask.options, answer.allow)
        return id ? { outcome: { outcome: 'selected', optionId: id } } : cancelled
      } catch {
        // A failed question is a refusal, never a yes.
        const id = pickOption(ask.options, false)
        return id ? { outcome: { outcome: 'selected', optionId: id } } : cancelled
      } finally {
        turn.openPermission = undefined
        this.guard.arm()
      }
    }
    const result = turn.permissionChain.then(run, run)
    turn.permissionChain = result.catch(() => undefined)
    return result
  }

  /** The agent asks for a value. Only a form with exactly one text field is supported; anything else is declined. */
  private async handleElicitation(raw: unknown): Promise<acp.CreateElicitationResponse> {
    const turn = this.turn
    const ask = turn?.request.onElicit
    const params = raw as { mode?: string; message?: unknown; requestedSchema?: { properties?: Record<string, { type?: string }> } }
    const fields = Object.entries(params.requestedSchema?.properties ?? {})
    const only = fields.length === 1 ? fields[0] : undefined
    if (!turn || !ask || params.mode !== 'form' || !only || only[1]?.type !== 'string' || typeof params.message !== 'string') return { action: 'decline' }
    this.guard.disarm()
    try {
      const answer = await new Promise<string | undefined | 'cancelled'>((resolve, reject) => {
        turn.openPermission = () => resolve('cancelled')
        ask({ message: params.message as string, field: only[0] }).then(resolve, reject)
      })
      if (answer === 'cancelled') return { action: 'cancel' }
      return answer === undefined ? { action: 'decline' } : { action: 'accept', content: { [only[0]]: answer.slice(0, 8000) } }
    } catch {
      return { action: 'decline' }
    } finally {
      turn.openPermission = undefined
      this.guard.arm()
    }
  }

  private flushThought(turn: Turn): void {
    if (turn.thought) turn.queue.push({ type: 'thought', text: turn.thought })
    turn.thought = ''
  }

  private onTool(turn: Turn, incoming: AgentToolCall, terminalIds: string[]): void {
    const isFinal = (c: AgentToolCall): boolean => c.status === 'completed' || c.status === 'failed'
    const before = turn.toolState.get(incoming.id)
    const merged: AgentToolCall = { ...before, ...incoming, title: incoming.title || before?.title || '', ...(incoming.diffs ? {} : before?.diffs ? { diffs: before.diffs } : {}) }
    turn.toolState.set(incoming.id, merged)
    if (terminalIds.length) turn.toolTerminals.set(incoming.id, terminalIds)
    if (!turn.emitted.has(incoming.id) || isFinal(merged)) {
      if (isFinal(merged)) turn.emitted.add(`${incoming.id}:final`)
      turn.emitted.add(incoming.id)
      turn.queue.push({ type: 'tool', call: isFinal(merged) ? this.withOutput(turn, merged) : merged })
      turn.lastSent.set(incoming.id, merged)
    }
  }

  private withOutput(turn: Turn, call: AgentToolCall): AgentToolCall {
    const ids = turn.toolTerminals.get(call.id)
    const terminals = turn.request.workspace?.terminals
    if (!ids?.length || !terminals) return call
    try {
      const output = ids.map((id) => terminals.output(id).output).join('\n').slice(-4000)
      return output ? { ...call, output } : call
    } catch {
      return call
    }
  }

  private flushTools(turn: Turn): void {
    for (const [id, call] of turn.toolState)
      if (!turn.emitted.has(`${id}:final`) && call.status !== 'completed' && call.status !== 'failed' && turn.lastSent.get(id) !== call) turn.queue.push({ type: 'tool', call: this.withOutput(turn, call) })
  }

  /** One update from the agent, for the turn that is open. With none open (a replayed history, a late message) it is dropped. */
  private onUpdate(raw: unknown): void {
    const turn = this.turn
    if (!turn) return
    const update = parseUpdate(raw)
    if (!update) return
    if (update.kind === 'text') {
      turn.produced += update.text.length
      turn.queue.push({ type: 'text', text: update.text })
    } else if (update.kind === 'thought') turn.thought += update.text
    else if (update.kind === 'tool') {
      this.flushThought(turn)
      this.onTool(turn, update.call, update.terminalIds)
    } else if (update.kind === 'plan') {
      turn.queue.push({ type: 'plan', entries: update.entries })
    } else if (update.kind === 'context') {
      if (update.size > 0) this.contextFill = update.used / update.size
      turn.queue.push({ type: 'context', used: update.used, size: update.size })
    } else if (update.currency === 'USD') {
      // The agent reports what the whole session has cost; the engine wants what is new.
      // The running total lives on the session, not the turn: a pooled session answers several steps and its total never resets.
      const delta = update.amount >= this.lastCost ? update.amount - this.lastCost : update.amount
      this.lastCost = update.amount
      turn.costReported = true
      turn.queue.push({ type: 'usage', usage: { inputTokens: 0, outputTokens: 0, costUsd: delta } })
    }
  }

  /** Apply the model, thinking level and mode this step wants, when the agent offers something that fits. Returns what was done, for the log. */
  private async configure(wanted: NonNullable<GenerateRequest['session']>['config'], notes: string[]): Promise<void> {
    if (!wanted) return
    const attempts: { category: string; words: readonly string[]; label: string }[] = []
    if (wanted.model) attempts.push({ category: 'model', words: [wanted.model], label: `model ${wanted.model}` })
    if (wanted.thoughtLevel) attempts.push({ category: 'thought_level', words: THOUGHT_LEVEL_WORDS[wanted.thoughtLevel], label: `thinking level for a ${wanted.thoughtLevel} step` })
    const modeWords = wanted.mode ? MODE_WORDS[wanted.mode] : undefined
    if (modeWords) attempts.push({ category: 'mode', words: modeWords, label: `${wanted.mode} mode` })
    for (const a of attempts) {
      const pick = pickConfigValue(this.options, a.category, a.words)
      if (!pick) {
        if (a.category === 'model') notes.push(`${this.name} does not offer ${a.label}; its own default is used.`)
        continue
      }
      if (this.applied.get(pick.configId) === pick.value) continue
      const current = this.options.find((o) => o.id === pick.configId)?.current
      if (current === pick.value && !this.applied.has(pick.configId)) {
        this.applied.set(pick.configId, pick.value)
        continue
      }
      try {
        await this.ctx.request(acp.methods.agent.session.setConfigOption, { sessionId: this.sessionId, configId: pick.configId, value: pick.value })
        this.applied.set(pick.configId, pick.value)
      } catch {
        notes.push(`${this.name} did not accept ${a.label}; its current setting is used.`)
      }
    }
  }

  /** One prompt on this session. Yields what the agent sends; the process stays open for the next one. */
  async *run(request: GenerateRequest, prompt: string): AsyncGenerator<Chunk> {
    const turn: Turn = {
      request, queue: new ChunkQueue<Chunk>(), cancelling: false, permissionChain: Promise.resolve(), produced: 0, thought: '',
      costReported: false, toolState: new Map(), toolTerminals: new Map(), emitted: new Set(), lastSent: new Map()
    }
    this.turn = turn
    this.guard.reset()
    this.guard.arm()
    let cancelTimer: NodeJS.Timeout | undefined
    const onAbort = (): void => {
      turn.cancelling = true
      turn.openPermission?.()
      void this.ctx.notify(acp.methods.agent.session.cancel, { sessionId: this.sessionId }).catch(() => undefined)
      cancelTimer = setTimeout(this.guard.killTree, CANCEL_GRACE_MS)
      cancelTimer.unref()
    }
    if (request.signal.aborted) onAbort()
    else request.signal.addEventListener('abort', onAbort, { once: true })

    const notes: string[] = []
    const yieldSession = (): void => turn.queue.push({ type: 'session', sessionId: this.sessionId, how: this.how, notes })
    const work = (async (): Promise<void> => {
      await this.configure(request.session?.config, notes)
      yieldSession()
      if (turn.cancelling) return
      const blocks: acp.ContentBlock[] = [{ type: 'text', text: prompt }]
      if (this.takesImages) for (const i of request.images ?? []) blocks.push({ type: 'image', mimeType: i.mimeType, data: i.data })
      const response = await this.ctx.request(acp.methods.agent.session.prompt, { sessionId: this.sessionId, prompt: blocks })
      await new Promise((r) => setImmediate(r)) // let the last updates reach the queue before the turn ends
      this.flushThought(turn)
      this.flushTools(turn)
      if (response.stopReason === 'refusal') throw new AppError(`${this.name} declined to answer.`, 'unknown')
      const u = response.usage
      const input = u?.inputTokens ?? estimateTokens(prompt)
      const output = u?.outputTokens ?? Math.ceil(turn.produced / 4)
      turn.queue.push({ type: 'usage', usage: { inputTokens: input, outputTokens: output, ...(turn.costReported ? { costUsd: 0 } : {}) } })
    })()
    work.then(
      () => turn.queue.end(),
      (error) => turn.queue.fail(error)
    )

    try {
      for (;;) {
        const item = await turn.queue.next()
        if (item.done) break
        yield item.value
      }
    } finally {
      request.signal.removeEventListener('abort', onAbort)
      if (cancelTimer) clearTimeout(cancelTimer)
      this.guard.disarm()
      // A cancel was sent: let the agent wind down on its own for a moment before anything is stopped.
      if (turn.cancelling) await Promise.race([work.catch(() => undefined), new Promise((r) => setTimeout(r, CANCEL_GRACE_MS).unref())])
      this.turn = undefined
    }
  }

  async close(): Promise<void> {
    this.dead = true
    if (this.canClose && this.sessionId && !this.guard.hasClosed) {
      await Promise.race([this.ctx?.request(acp.methods.agent.session.close, { sessionId: this.sessionId }).catch(() => undefined), new Promise((r) => setTimeout(r, 1000).unref())])
    }
    this.guard.stop()
    this.release?.()
    this.guard.killTree()
    await Promise.race([this.connection?.catch(() => undefined), new Promise((r) => setTimeout(r, 3000).unref())])
    if (this.scratch) await rm(this.scratch, { recursive: true, force: true }).catch(() => undefined)
  }

  get lastError(): unknown {
    return this.failure
  }
}

export class AcpProvider implements ModelProvider {
  readonly id: string
  readonly name: string

  constructor(private readonly config: ProviderConfig) {
    this.id = config.id
    this.name = config.name
  }

  async closeSessions(prefix: string): Promise<void> {
    await closeAgentSessions(prefix)
  }

  async *generate(request: GenerateRequest): AsyncGenerator<Chunk> {
    const command = this.config.command?.trim()
    if (!command) throw new AppError(`${this.name} has no command configured.`, 'config')
    const executable = findExecutable(command)
    if (!executable)
      throw new AppError(`Command "${command}" was not found. Install it, or set its absolute path in Settings → Providers → ${this.name}.`, 'config')

    const key = request.session?.key
    let agent = key ? POOL.get(key) : undefined
    if (agent?.dead) {
      POOL.delete(key as string)
      agent = undefined
    }
    const reused = agent !== undefined
    // The agent needs a working folder; without a project it gets an empty one that is removed with the process.
    const scratch = !agent && !request.cwd ? await mkdtemp(join(tmpdir(), 'fl-acp-')) : undefined
    const cwd = request.cwd ?? scratch ?? tmpdir()
    const system = [request.system, request.cwd && !request.allowEdits ? READ_ONLY_RULE : undefined].filter(Boolean).join('\n\n')
    const fullPrompt = system ? `${system}\n\n---\n\n${request.prompt}` : request.prompt
    // A shared conversation already holds the instructions and the project context a step sends again. The text is left out only
    // when this live session was sent exactly that text before (same digest), it was not resumed from elsewhere, and the agent's
    // context is far from full, so nothing it needs can have been dropped. Anything else sends everything, as before.
    const stable = request.stablePromptChars ?? 0
    const digest = key && stable > 0 ? contextDigest(system, request.prompt.slice(0, stable)) : undefined
    const unchanged = digest !== undefined && agent?.how === 'new' && agent.sentContext.has(digest) && agent.contextFill < DEDUPE_MAX_FILL
    const prompt = unchanged
      ? `[The instructions and project context are unchanged since earlier in this conversation (${system.length + stable} characters, sha256 ${digest.slice(0, 12)}). Use what you already have.]\n\n---\n\n${request.prompt.slice(stable)}`
      : fullPrompt

    try {
      agent ??= await AgentProcess.open(this.config, executable, cwd, scratch, request.session?.resume, !!request.workspace, !!request.workspace?.terminals, request.mcpServers ?? [], !!request.onElicit)
    } catch (error) {
      if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => undefined)
      throw error instanceof AppError ? error : new AppError(`${this.name} could not start: ${error instanceof Error ? error.message : String(error)}`, 'config')
    }
    if (key && !reused) POOL.set(key, agent)

    let failed = false
    try {
      if (request.signal.aborted) throw new AppError('Cancelled', 'cancelled')
      for await (const chunk of agent.run(request, prompt)) yield chunk
      if (request.signal.aborted) throw new AppError('Cancelled', 'cancelled')
      // Only a turn that finished counts as delivered.
      if (digest !== undefined && !unchanged) agent.sentContext.add(digest)
    } catch (error) {
      failed = true
      throw await this.explain(error, agent, request, command)
    } finally {
      if (!key || failed || agent.dead || agent.guard.hasClosed) {
        if (key && POOL.get(key) === agent) POOL.delete(key)
        await agent.close()
      }
    }
  }

  /** Turns whatever stopped the call into an error the user can read. */
  private async explain(error: unknown, agent: AgentProcess, request: GenerateRequest, command: string): Promise<AppError> {
    if (request.signal.aborted) return new AppError('Cancelled', 'cancelled')
    if (error instanceof AppError) return error
    if (agent.spawnError) return new AppError(`Could not start "${command}": ${agent.spawnError.message}`, 'config')
    if (agent.guard.timedOut) return new AppError(`${this.name} stopped responding: no output for ${this.config.timeoutSec}s.`, 'timeout')
    const tail = agent.stderr.trim().split('\n').slice(-6).join('\n')
    const detail = error instanceof Error ? error.message : String(error)
    if (error instanceof acp.RequestError && /auth/i.test(`${error.message} ${error.code}`))
      return new AppError(`${this.name} needs you to sign in first. Open it once in a terminal and sign in, then try again.`, 'config')
    return new AppError(`${this.name} stopped: ${detail.slice(0, 300)}${tail ? `\n${tail}` : ''}`, 'unknown')
  }
}
