/**
 * An ACP agent as a model provider (ADR-0053): the app is the client, the agent is a program the user installed.
 *
 * One process and one session per model call (a step). The agent's own tools run in the agent; what it asks permission for
 * comes back through `onPermission`. The client declares no `fs` or `terminal` capability, so the agent uses its own.
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import * as acp from '@agentclientprotocol/sdk'
import { estimateTokens, type AgentToolCall, type ProviderConfig } from '@shared/domain'
import { AppError } from '../../errors'
import { READ_ONLY_RULE } from '../cli'
import { childEnv, findExecutable } from '../executable'
import { ProcessGuard } from '../process'
import type { AgentWorkspace, Chunk, GenerateRequest, ModelProvider } from '../types'
import { ChunkQueue } from './queue'
import { MAX_MESSAGE_BYTES, parsePermission, parseUpdate, pickOption } from './schemas'

const STDERR_LIMIT = 8_000
/** How long a polite `session/cancel` gets before the process is stopped. */
const CANCEL_GRACE_MS = 2000
/** The only protocol version spoken here (ADR-0053). */
const SUPPORTED_VERSION = 1

export class AcpProvider implements ModelProvider {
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
      throw new AppError(`Command "${command}" was not found. Install it, or set its absolute path in Settings → Providers → ${this.name}.`, 'config')

    // The agent needs a working folder; without a project it gets an empty one that is removed afterwards.
    const scratch = request.cwd ? undefined : await mkdtemp(join(tmpdir(), 'fl-acp-'))
    const cwd = request.cwd ?? (scratch as string)
    const system = [request.system, request.cwd && !request.allowEdits ? READ_ONLY_RULE : undefined].filter(Boolean).join('\n\n')
    const prompt = system ? `${system}\n\n---\n\n${request.prompt}` : request.prompt

    const child = spawn(executable, this.config.args, { cwd, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'], detached: true })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (d: string) => {
      stderr = (stderr + d).slice(-STDERR_LIMIT)
    })
    let spawnError: Error | undefined
    child.on('error', (e) => (spawnError = e))
    child.stdin.on('error', () => undefined) // EPIPE when the agent exits first
    const guard = new ProcessGuard(child, this.config.timeoutSec * 1000)
    guard.arm()

    const queue = new ChunkQueue<Chunk>()
    let cancelling = false
    let sendCancel: (() => void) | undefined
    let cancelTimer: NodeJS.Timeout | undefined
    // Permission questions are answered one at a time, and a cancel answers the one that is open.
    let permissionChain: Promise<unknown> = Promise.resolve()
    let openPermission: (() => void) | undefined

    const onAbort = (): void => {
      cancelling = true
      openPermission?.()
      if (sendCancel) {
        sendCancel()
        cancelTimer = setTimeout(guard.killTree, CANCEL_GRACE_MS)
        cancelTimer.unref()
      } else guard.killTree()
    }
    if (request.signal.aborted) onAbort()
    else request.signal.addEventListener('abort', onAbort, { once: true })

    let produced = 0
    let thought = ''
    let lastCost = 0
    let costReported = false
    const flushThought = (): void => {
      if (thought) queue.push({ type: 'thought', text: thought })
      thought = ''
    }

    const handlePermission = (raw: unknown): Promise<acp.RequestPermissionResponse> => {
      const run = async (): Promise<acp.RequestPermissionResponse> => {
        const cancelled: acp.RequestPermissionResponse = { outcome: { outcome: 'cancelled' } }
        if (cancelling) return cancelled
        const ask = parsePermission(raw)
        if (!ask || !request.onPermission) {
          // Nobody to ask, or something we cannot read: refuse. A refusal goes back as a plain "no", the turn carries on.
          const id = ask ? pickOption(ask.options, false) : undefined
          return id ? { outcome: { outcome: 'selected', optionId: id } } : cancelled
        }
        guard.disarm() // the time limit counts the agent's own time, not a person's
        try {
          const answer = await new Promise<Awaited<ReturnType<NonNullable<GenerateRequest['onPermission']>>> | 'cancelled'>((resolve, reject) => {
            openPermission = () => resolve('cancelled')
            request.onPermission?.({ tool: ask.tool, text: ask.text, toolKind: ask.toolKind }).then(resolve, reject)
          })
          if (answer === 'cancelled') return cancelled
          const id = pickOption(ask.options, answer.allow)
          return id ? { outcome: { outcome: 'selected', optionId: id } } : cancelled
        } catch {
          // A failed question is a refusal, never a yes.
          const id = pickOption(ask.options, false)
          return id ? { outcome: { outcome: 'selected', optionId: id } } : cancelled
        } finally {
          openPermission = undefined
          guard.arm()
        }
      }
      const result = permissionChain.then(run, run)
      permissionChain = result.catch(() => undefined)
      return result
    }

    const needWorkspace = (): AgentWorkspace => {
      if (!request.workspace) throw new AppError('Files through the app were not offered.', 'invalid')
      return request.workspace
    }
    const needTerminals = (): NonNullable<AgentWorkspace['terminals']> => {
      const t = request.workspace?.terminals
      if (!t) throw new AppError('Terminals through the app were not offered.', 'invalid')
      return t
    }

    // Tool calls: one chunk when a call first shows and one when it ends, with what it did; the updates between are not kept.
    const toolState = new Map<string, AgentToolCall>()
    const toolTerminals = new Map<string, string[]>()
    const emitted = new Set<string>()
    const lastSent = new Map<string, AgentToolCall>()
    const isFinal = (c: AgentToolCall): boolean => c.status === 'completed' || c.status === 'failed'
    const withOutput = (call: AgentToolCall): AgentToolCall => {
      const ids = toolTerminals.get(call.id)
      const terminals = request.workspace?.terminals
      if (!ids?.length || !terminals) return call
      try {
        const output = ids.map((id) => terminals.output(id).output).join('\n').slice(-4000)
        return output ? { ...call, output } : call
      } catch {
        return call
      }
    }
    const onTool = (incoming: AgentToolCall, terminalIds: string[]): void => {
      const before = toolState.get(incoming.id)
      const merged: AgentToolCall = {
        ...before,
        ...incoming,
        title: incoming.title || before?.title || '',
        ...(incoming.diffs ? {} : before?.diffs ? { diffs: before.diffs } : {})
      }
      toolState.set(incoming.id, merged)
      if (terminalIds.length) toolTerminals.set(incoming.id, terminalIds)
      if (!emitted.has(incoming.id) || isFinal(merged)) {
        if (isFinal(merged)) emitted.add(`${incoming.id}:final`)
        emitted.add(incoming.id)
        queue.push({ type: 'tool', call: isFinal(merged) ? withOutput(merged) : merged })
        lastSent.set(incoming.id, merged)
      }
    }
    const flushTools = (): void => {
      for (const [id, call] of toolState) if (!emitted.has(`${id}:final`) && !isFinal(call) && lastSent.get(id) !== call) queue.push({ type: 'tool', call: withOutput(call) })
    }

    const stream = acp.ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>, {
      maxMessageBytes: MAX_MESSAGE_BYTES
    })

    const work = (async (): Promise<void> => {
      await acp
        .client({ name: 'forgeloop' })
        .onRequest(acp.methods.client.session.requestPermission, (ctx) => handlePermission(ctx.params))
        .onRequest(acp.methods.client.fs.readTextFile, async (ctx) => ({ content: await needWorkspace().readFile(ctx.params.path, { line: ctx.params.line, limit: ctx.params.limit }) }))
        .onRequest(acp.methods.client.fs.writeTextFile, async (ctx) => {
          await needWorkspace().writeFile(ctx.params.path, ctx.params.content)
          return {}
        })
        .onRequest(acp.methods.client.terminal.create, async (ctx) => {
          const p = ctx.params
          return { terminalId: await needTerminals().create({ command: p.command, args: p.args ?? [], cwd: p.cwd, outputByteLimit: p.outputByteLimit }) }
        })
        .onRequest(acp.methods.client.terminal.output, (ctx) => needTerminals().output(ctx.params.terminalId))
        .onRequest(acp.methods.client.terminal.waitForExit, (ctx) => needTerminals().waitForExit(ctx.params.terminalId))
        .onRequest(acp.methods.client.terminal.kill, (ctx) => (needTerminals().kill(ctx.params.terminalId), {}))
        .onRequest(acp.methods.client.terminal.release, (ctx) => (needTerminals().release(ctx.params.terminalId), {}))
        .connectWith(stream, async (ctx) => {
          // Files and terminals are declared only when the app offers them; otherwise the agent uses its own (D6).
          const clientCapabilities: acp.ClientCapabilities = request.workspace
            ? { fs: { readTextFile: true, writeTextFile: true }, ...(request.workspace.terminals ? { terminal: true } : {}) }
            : {}
          const init = await ctx.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities })
          if (init.protocolVersion !== SUPPORTED_VERSION)
            throw new AppError(`${this.name} speaks ACP version ${init.protocolVersion}; Forgeloop supports version ${SUPPORTED_VERSION}.`, 'config')
          const session = await ctx.buildSession(cwd).start()
          sendCancel = () => void ctx.notify(acp.methods.agent.session.cancel, { sessionId: session.sessionId }).catch(() => undefined)
          if (cancelling) return onAbort()
          session.prompt(prompt).catch(() => undefined) // a failure also arrives through nextUpdate()
          for (;;) {
            const message = await session.nextUpdate()
            if (message.kind === 'stop') {
              flushThought()
              flushTools()
              if (message.stopReason === 'refusal') throw new AppError(`${this.name} declined to answer.`, 'unknown')
              const u = message.response.usage
              const input = u?.inputTokens ?? estimateTokens(prompt)
              const output = u?.outputTokens ?? Math.ceil(produced / 4)
              queue.push({ type: 'usage', usage: { inputTokens: input, outputTokens: output, ...(costReported ? { costUsd: 0 } : {}) } })
              return
            }
            const update = parseUpdate(message.update)
            if (!update) continue
            if (update.kind === 'text') {
              produced += update.text.length
              queue.push({ type: 'text', text: update.text })
            } else if (update.kind === 'thought') thought += update.text
            else if (update.kind === 'tool') {
              flushThought()
              onTool(update.call, update.terminalIds)
            } else if (update.currency === 'USD') {
              // The agent reports what the whole session has cost; the engine wants what is new.
              const delta = update.amount >= lastCost ? update.amount - lastCost : update.amount
              lastCost = update.amount
              costReported = true
              queue.push({ type: 'usage', usage: { inputTokens: 0, outputTokens: 0, costUsd: delta } })
            }
          }
        })
    })()
    work.then(
      () => queue.end(),
      (error) => queue.fail(error)
    )

    try {
      for (;;) {
        let item: IteratorResult<Chunk>
        try {
          item = await queue.next()
        } catch (error) {
          throw await this.explain(error, { request, guard, stderr, spawnError, command })
        }
        if (item.done) break
        yield item.value
      }
      if (request.signal.aborted) throw new AppError('Cancelled', 'cancelled')
    } finally {
      // A cancel was sent: let the agent wind down on its own for a moment before the process is stopped.
      if (cancelling && sendCancel) await Promise.race([work.catch(() => undefined), new Promise((r) => setTimeout(r, CANCEL_GRACE_MS).unref())])
      guard.stop()
      if (cancelTimer) clearTimeout(cancelTimer)
      request.signal.removeEventListener('abort', onAbort)
      guard.killTree()
      await Promise.race([work.catch(() => undefined), new Promise((r) => setTimeout(r, 3000).unref())])
      if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /** Turns whatever stopped the call into an error the user can read. */
  private async explain(
    error: unknown,
    ctx: { request: GenerateRequest; guard: ProcessGuard; stderr: string; spawnError: Error | undefined; command: string }
  ): Promise<AppError> {
    if (ctx.request.signal.aborted) return new AppError('Cancelled', 'cancelled')
    if (error instanceof AppError) return error
    if (ctx.spawnError) return new AppError(`Could not start "${ctx.command}": ${ctx.spawnError.message}`, 'config')
    if (ctx.guard.timedOut) return new AppError(`${this.name} timed out after ${this.config.timeoutSec}s.`, 'timeout')
    const tail = ctx.stderr.trim().split('\n').slice(-6).join('\n')
    const detail = error instanceof Error ? error.message : String(error)
    if (error instanceof acp.RequestError && /auth/i.test(`${error.message} ${error.code}`))
      return new AppError(`${this.name} needs you to sign in first. Open it once in a terminal and sign in, then try again.`, 'config')
    return new AppError(`${this.name} stopped: ${detail.slice(0, 300)}${tail ? `\n${tail}` : ''}`, 'unknown')
  }
}
