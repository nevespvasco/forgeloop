/**
 * Forgeloop as an ACP agent (ADR-0057). An editor or another ACP client talks to the running app: a session is a project folder,
 * its factories are offered as a configuration option and as slash commands, and a prompt starts a run. The run's steps are the
 * plan and the tool calls; its gates are permission requests the client answers. Nothing here has its own rights: every start
 * goes through the same run manager as the UI, and a gate answered by anything but an explicit approval is a rejection.
 */
import { realpath } from 'node:fs/promises'
import * as acp from '@agentclientprotocol/sdk'
import type { ApprovalDecision } from '@shared/api'
import type { Run, RunEvent, RunSummary } from '@shared/domain'
import { commandName, gateDetail, gateTitle, newTranslateState, translateEvent, type AgentUpdate } from './translate'

export interface BackendProject {
  id: string
  name: string
  path: string
}
export interface BackendFactory {
  id: string
  name: string
  description?: string
}

/** What the server needs from the app. The real one is built in `app-services.ts`; tests pass a fake. */
export interface AgentBackend {
  version: string
  projects(): Promise<BackendProject[]>
  factories(projectId: string): Promise<BackendFactory[]>
  startRun(factoryId: string, input: string): Promise<{ runId: string }>
  cancelRun(runId: string): void
  resolveApproval(runId: string, path: string, decision: ApprovalDecision): void
  onEvent(listener: (event: RunEvent) => void): () => void
  getRun(runId: string): Promise<Run | null>
  events(runId: string): Promise<RunEvent[]>
  recentRuns(limit: number): Promise<RunSummary[]>
}

const MAX_SESSIONS = 16
const MAX_PROMPT_CHARS = 100_000
const MAX_REPLAY_EVENTS = 5000
const MAX_LINE_BYTES = 1024 * 1024
const FACTORY_OPTION = 'factory'

interface Session {
  id: string
  project: BackendProject
  factories: BackendFactory[]
  commands: Map<string, BackendFactory>
  factoryId: string
  runId?: string
  cancelled?: boolean
}

function invalid(message: string): never {
  throw new acp.RequestError(-32602, message)
}

/** The text of a prompt: text blocks and embedded text resources. Anything else the client sent is ignored. */
export function promptText(blocks: readonly unknown[]): string {
  const parts: string[] = []
  for (const block of blocks) {
    const b = block as { type?: string; text?: unknown; resource?: { text?: unknown; uri?: unknown } }
    if (b?.type === 'text' && typeof b.text === 'string') parts.push(b.text)
    else if (b?.type === 'resource' && typeof b.resource?.text === 'string') parts.push(`${typeof b.resource.uri === 'string' ? `${b.resource.uri.slice(0, 300)}:\n` : ''}${b.resource.text}`)
  }
  return parts.join('\n\n').trim()
}

async function samePath(a: string, b: string): Promise<boolean> {
  try {
    return (await realpath(a)) === (await realpath(b))
  } catch {
    return false
  }
}

export async function serveAcpAgent(stream: acp.Stream, backend: AgentBackend): Promise<void> {
  const sessions = new Map<string, Session>()
  let counter = 0
  let ctx: Parameters<Parameters<ReturnType<typeof acp.agent>['connectWith']>[1]>[0] | undefined

  const send = async (sessionId: string, update: AgentUpdate | Record<string, unknown>): Promise<void> => {
    await ctx?.notify(acp.methods.client.session.update, { sessionId, update } as never)
  }

  const optionsFor = (s: Session) => [
    {
      id: FACTORY_OPTION,
      name: 'Factory',
      description: 'The workflow a prompt runs. You can also start a prompt with /name.',
      category: '_forgeloop.factory',
      type: 'select',
      currentValue: s.factoryId,
      options: s.factories.map((f) => ({ value: f.id, name: f.name.slice(0, 100), ...(f.description ? { description: f.description.slice(0, 300) } : {}) }))
    }
  ]

  const open = async (cwd: unknown): Promise<Session> => {
    if (typeof cwd !== 'string' || !cwd.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(cwd)) invalid('The working folder must be an absolute path.')
    if (sessions.size >= MAX_SESSIONS) invalid('Too many sessions on this connection.')
    let project: BackendProject | undefined
    for (const p of await backend.projects()) if (await samePath(p.path, cwd)) project = p
    if (!project) invalid('This folder is not a Forgeloop project. Add it in Forgeloop first.')
    const factories = (await backend.factories(project.id)).slice(0, 100)
    const first = factories[0]
    if (!first) invalid('This project has no factory to run.')
    counter += 1
    const taken = new Set<string>()
    const commands = new Map(factories.map((f) => [commandName(f.name, taken), f] as const))
    return { id: `fl-${Date.now().toString(36)}-${counter}`, project, factories, commands, factoryId: first.id }
  }

  const announce = (s: Session): void => {
    // After the response, so a client that registers the session on `session/new` sees the commands.
    setTimeout(
      () =>
        void send(s.id, {
          sessionUpdate: 'available_commands_update',
          availableCommands: [...s.commands].map(([name, f]) => ({ name, description: (f.description || f.name).slice(0, 200), input: { hint: 'the task' } }))
        }).catch(() => undefined),
      0
    )
  }

  const askGate = async (s: Session, runId: string, event: Extract<RunEvent, { type: 'approval.requested' }>): Promise<void> => {
    const resolve = (decision: ApprovalDecision): void => {
      try {
        backend.resolveApproval(runId, event.path, decision)
      } catch {
        /* the run ended first */
      }
    }
    // A question the model asked a person needs typed text, which this client cannot give: say no instead of hanging.
    if (event.step.pendingCommand && (event.step.pendingCommand as { tool?: string }).tool === 'ask') return resolve({ action: 'reject', reason: 'Questions are not supported over ACP.' })
    // A gate that asks a person to choose an answer (ADR-0145) cannot be answered with Approve: refuse it rather than leave it waiting.
    if (event.step.choices?.length) return resolve({ action: 'reject', reason: 'Choosing an answer is not supported over ACP.' })
    try {
      const answer = await ctx!.request(acp.methods.client.session.requestPermission, {
        sessionId: s.id,
        toolCall: { toolCallId: event.path, title: gateTitle(event.step, event.gate), kind: event.gate === 'command' ? 'execute' : 'other', status: 'pending', content: [{ type: 'content', content: { type: 'text', text: gateDetail(event.step, event.gate) } }] },
        options: [
          { optionId: 'approve', name: 'Approve', kind: 'allow_once' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' }
        ]
      } as never)
      const outcome = (answer as { outcome?: { outcome?: string; optionId?: string } }).outcome
      resolve(outcome?.outcome === 'selected' && outcome.optionId === 'approve' ? { action: 'approve' } : { action: 'reject' })
    } catch {
      resolve({ action: 'reject' })
    }
  }

  const prompt = async (params: { sessionId: string; prompt: readonly unknown[] }): Promise<{ stopReason: 'end_turn' | 'cancelled' }> => {
    const s = sessions.get(params.sessionId)
    if (!s) invalid('Unknown session.')
    if (s.runId) invalid('This session is still working on a prompt.')
    let input = promptText(params.prompt)
    if (!input) invalid('The prompt has no text.')
    if (input.length > MAX_PROMPT_CHARS) invalid('The prompt is too long.')
    let factory = s.factories.find((f) => f.id === s.factoryId)!
    const slash = /^\/([a-z0-9-]{1,40})(?:\s+([\s\S]*))?$/.exec(input)
    const chosen = slash ? s.commands.get(slash[1]!) : undefined
    if (chosen) {
      factory = chosen
      input = (slash![2] ?? '').trim()
      if (!input) invalid('Add the task after the command.')
    }

    const state = newTranslateState()
    let target: string | undefined
    const queued: RunEvent[] = []
    let finished: ((run: Extract<RunEvent, { type: 'run.finished' }>) => void) | undefined
    const done = new Promise<Extract<RunEvent, { type: 'run.finished' }>>((resolve) => (finished = resolve))
    let chain: Promise<unknown> = Promise.resolve()
    const handle = (event: RunEvent): void => {
      if (event.type === 'run.finished') finished?.(event)
      chain = chain
        .then(async () => {
          if (event.type === 'approval.requested') return void askGate(s, event.runId, event)
          for (const update of translateEvent(event, state)) await send(s.id, update)
        })
        .catch(() => undefined)
    }
    const off = backend.onEvent((event) => {
      if (target === undefined) queued.push(event)
      else if (event.runId === target) handle(event)
    })
    try {
      const { runId } = await backend.startRun(factory.id, input)
      s.runId = runId
      target = runId
      for (const event of queued) if (event.runId === runId) handle(event)
      const end = await done
      await chain
      if (end.status === 'failed' && end.error) await send(s.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `\n\nThe run failed: ${end.error.slice(0, 2000)}` } })
      return { stopReason: end.status === 'cancelled' || s.cancelled ? 'cancelled' : 'end_turn' }
    } finally {
      off()
      s.runId = undefined
      s.cancelled = false
    }
  }

  const list = async (cwd: unknown) => {
    const byId = new Map((await backend.projects()).map((p) => [p.id, p]))
    const runs = (await backend.recentRuns(50)).filter((r) => r.trigger === 'acp' && r.projectId && byId.has(r.projectId))
    const sessionsOut = []
    for (const r of runs) {
      const project = byId.get(r.projectId!)!
      if (typeof cwd === 'string' && !(await samePath(project.path, cwd))) continue
      sessionsOut.push({ sessionId: r.id, cwd: project.path, title: `${r.factoryName}: ${r.input}`.replace(/\s+/g, ' ').slice(0, 120), updatedAt: new Date(r.finishedAt ?? r.startedAt).toISOString() })
    }
    return { sessions: sessionsOut }
  }

  const agent = acp
    .agent({ name: 'forgeloop' })
    .onRequest(acp.methods.agent.initialize, () => ({
      protocolVersion: 1,
      agentInfo: { name: 'forgeloop', title: 'Forgeloop', version: backend.version },
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} }, promptCapabilities: {} },
      authMethods: []
    }))
    .onRequest(acp.methods.agent.session.new, async (c) => {
      const s = await open((c.params as { cwd?: unknown }).cwd)
      sessions.set(s.id, s)
      announce(s)
      return { sessionId: s.id, configOptions: optionsFor(s) } as never
    })
    .onRequest(acp.methods.agent.session.load, async (c) => {
      const p = c.params as { sessionId?: unknown; cwd?: unknown }
      const runId = typeof p.sessionId === 'string' && p.sessionId.length <= 100 ? p.sessionId : invalid('Unknown session.')
      const s = await open(p.cwd)
      const run = await backend.getRun(runId)
      if (!run || run.trigger !== 'acp' || !run.factory.context.projectPath || !(await samePath(run.factory.context.projectPath, s.project.path))) invalid('Unknown session.')
      s.id = runId
      sessions.set(s.id, s)
      const state = newTranslateState(true)
      await send(s.id, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: run.input.slice(0, 20_000) } })
      for (const event of (await backend.events(runId)).slice(0, MAX_REPLAY_EVENTS)) for (const update of translateEvent(event, state)) await send(s.id, update)
      announce(s)
      return { configOptions: optionsFor(s) } as never
    })
    .onRequest(acp.methods.agent.session.list, async (c) => (await list((c.params as { cwd?: unknown }).cwd)) as never)
    .onRequest(acp.methods.agent.session.setConfigOption, (c) => {
      const p = c.params as { sessionId?: unknown; configId?: unknown; value?: unknown }
      const s = typeof p.sessionId === 'string' ? sessions.get(p.sessionId) : undefined
      if (!s) invalid('Unknown session.')
      if (p.configId !== FACTORY_OPTION || typeof p.value !== 'string' || !s.factories.some((f) => f.id === p.value)) invalid('That option or value does not exist.')
      s.factoryId = p.value
      return { configOptions: optionsFor(s) } as never
    })
    .onRequest(acp.methods.agent.session.prompt, async (c) => (await prompt(c.params as never)) as never)
    .onNotification(acp.methods.agent.session.cancel, (c) => {
      const s = sessions.get((c.params as { sessionId?: string }).sessionId ?? '')
      if (s?.runId) {
        s.cancelled = true
        backend.cancelRun(s.runId)
      }
    })

  const connection = agent.connect(stream)
  ctx = connection.client
  await connection.closed
  for (const s of sessions.values()) if (s.runId) backend.cancelRun(s.runId) // a client that went away must not leave a run working
}
