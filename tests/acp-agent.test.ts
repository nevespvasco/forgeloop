import { spawn } from 'node:child_process'
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Readable, Writable } from 'node:stream'
import * as acp from '@agentclientprotocol/sdk'
import { describe, expect, it } from 'vitest'
import { startAcpEndpoint, ENDPOINT_FILE } from '../src/core/acp-agent/endpoint'
import { promptText, serveAcpAgent, type AgentBackend } from '../src/core/acp-agent/server'
import { commandName, gateDetail, newTranslateState, translateEvent } from '../src/core/acp-agent/translate'
import type { RunEvent } from '../src/shared/domain'
import { tempDir } from './helpers'

type Ev = RunEvent
const step = (path: string, extra: Record<string, unknown> = {}) => ({ path, stepId: path.split('/')[0]!, title: `Step ${path}`, kind: 'generate', status: 'running', output: '', ...extra }) as never
const base = { seq: 1, ts: 1, runId: 'r1' }

/** A backend that plays one scripted run when asked to start. */
function fakeBackend(projectPath: string, script: (emit: (e: Record<string, unknown>) => void, runId: string) => Promise<void> | void) {
  const listeners = new Set<(e: Ev) => void>()
  const calls: string[] = []
  const decisions: { path: string; action: string }[] = []
  let cancelled = false
  const backend: AgentBackend = {
    version: '0.0.0-test',
    projects: async () => [{ id: 'p1', name: 'Proj', path: projectPath }],
    factories: async () => [
      { id: 'f1', name: 'Review PR', description: 'Reviews' },
      { id: 'f2', name: 'Ship it' }
    ],
    startRun: async (factoryId, input) => {
      calls.push(`${factoryId}:${input}`)
      const emit = (e: Record<string, unknown>) => listeners.forEach((l) => l({ ...base, ...e } as Ev))
      setTimeout(() => void script(emit, 'r1'), 5)
      return { runId: 'r1' }
    },
    cancelRun: () => {
      cancelled = true
      listeners.forEach((l) => l({ ...base, type: 'run.finished', status: 'cancelled', usage: { inputTokens: 0, outputTokens: 0 } } as Ev))
    },
    resolveApproval: (_r, path, d) => void decisions.push({ path, action: d.action }),
    onEvent: (l) => (listeners.add(l), () => void listeners.delete(l)),
    getRun: async () => null,
    events: async () => [],
    recentRuns: async () => []
  }
  return { backend, calls, decisions, wasCancelled: () => cancelled }
}

/** A client wired straight to the server, with no socket. */
async function connect(backend: AgentBackend, onPermission: () => 'approve' | 'reject' | 'cancelled' | 'throw' = () => 'approve') {
  const a = new TransformStream<Uint8Array, Uint8Array>()
  const b = new TransformStream<Uint8Array, Uint8Array>()
  void serveAcpAgent(acp.ndJsonStream(b.writable, a.readable), backend).catch(() => undefined)
  const updates: Record<string, unknown>[] = []
  const permissions: unknown[] = []
  let ctx!: Parameters<Parameters<ReturnType<typeof acp.client>['connectWith']>[1]>[0]
  const ready = new Promise<void>((ready2) => {
    void acp
      .client({ name: 'test' })
      .onNotification(acp.methods.client.session.update, (c) => void updates.push((c.params as { update: Record<string, unknown> }).update))
      .onRequest(acp.methods.client.session.requestPermission, (c) => {
        permissions.push(c.params)
        const mode = onPermission()
        if (mode === 'throw') throw new Error('no ui')
        return (mode === 'cancelled' ? { outcome: { outcome: 'cancelled' } } : { outcome: { outcome: 'selected', optionId: mode } }) as never
      })
      .connectWith(acp.ndJsonStream(a.writable, b.readable), async (c) => {
        ctx = c
        ready2()
        await new Promise(() => undefined)
      })
      .catch(() => undefined)
  })
  await ready
  return { ctx, updates, permissions }
}

describe('Forgeloop as an ACP agent (ADR-0057)', () => {
  it('negotiates v1, opens a session on a known project and offers its factories', async () => {
    const dir = await tempDir('aif-acp-agent-')
    const { backend } = fakeBackend(dir, () => undefined)
    const { ctx, updates } = await connect(backend)
    const init = (await ctx.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} } as never)) as { protocolVersion: number; agentCapabilities: { loadSession: boolean } }
    expect(init.protocolVersion).toBe(1)
    expect(init.agentCapabilities.loadSession).toBe(true)
    const session = (await ctx.request(acp.methods.agent.session.new, { cwd: dir, mcpServers: [] } as never)) as { sessionId: string; configOptions: { id: string; currentValue: string; options: { value: string }[] }[] }
    expect(session.configOptions[0]).toMatchObject({ id: 'factory', currentValue: 'f1' })
    expect(session.configOptions[0]?.options.map((o) => o.value)).toEqual(['f1', 'f2'])
    await new Promise((r) => setTimeout(r, 20))
    const commands = updates.find((u) => u.sessionUpdate === 'available_commands_update') as { availableCommands: { name: string }[] }
    expect(commands.availableCommands.map((c) => c.name)).toEqual(['review-pr', 'ship-it'])
  })

  it('refuses a folder that is not a project, a relative path and too many sessions', async () => {
    const dir = await tempDir('aif-acp-agent-')
    const other = await tempDir('aif-acp-other-')
    const { ctx } = await connect(fakeBackend(dir, () => undefined).backend)
    await expect(ctx.request(acp.methods.agent.session.new, { cwd: other, mcpServers: [] } as never)).rejects.toThrow(/not a Forgeloop project/)
    await expect(ctx.request(acp.methods.agent.session.new, { cwd: 'relative/dir', mcpServers: [] } as never)).rejects.toThrow(/absolute/)
    for (let i = 0; i < 16; i += 1) await ctx.request(acp.methods.agent.session.new, { cwd: dir, mcpServers: [] } as never)
    await expect(ctx.request(acp.methods.agent.session.new, { cwd: dir, mcpServers: [] } as never)).rejects.toThrow(/Too many/)
  })

  it('runs a prompt: plan, tool calls, message chunks, and ends the turn', async () => {
    const dir = await tempDir('aif-acp-agent-')
    const { backend, calls } = fakeBackend(dir, (emit) => {
      emit({ type: 'run.started', run: { factory: { steps: [{ id: 'a', title: 'Draft' }, { id: 'b', title: 'Review' }] } } } as never)
      emit({ type: 'step.started', step: step('a') })
      emit({ type: 'step.delta', path: 'a', text: 'Hello' })
      emit({ type: 'step.finished', step: step('a', { status: 'succeeded' }) })
      emit({ type: 'run.finished', status: 'succeeded', usage: { inputTokens: 1, outputTokens: 1 } })
    })
    const { ctx, updates } = await connect(backend)
    const { sessionId } = (await ctx.request(acp.methods.agent.session.new, { cwd: dir, mcpServers: [] } as never)) as { sessionId: string }
    const done = (await ctx.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'fix the bug' }] } as never)) as { stopReason: string }
    expect(done.stopReason).toBe('end_turn')
    expect(calls).toEqual(['f1:fix the bug'])
    const kinds = updates.map((u) => u.sessionUpdate)
    expect(kinds).toEqual(expect.arrayContaining(['plan', 'tool_call', 'agent_message_chunk', 'tool_call_update']))
    const plans = updates.filter((u) => u.sessionUpdate === 'plan') as { entries: { status: string }[] }[]
    expect(plans.at(-1)?.entries.map((e) => e.status)).toEqual(['completed', 'pending'])
  })

  it('chooses the factory by option or by slash command, and needs a task after a command', async () => {
    const dir = await tempDir('aif-acp-agent-')
    const { backend, calls } = fakeBackend(dir, (emit) => emit({ type: 'run.finished', status: 'succeeded', usage: { inputTokens: 0, outputTokens: 0 } }))
    const { ctx } = await connect(backend)
    const { sessionId } = (await ctx.request(acp.methods.agent.session.new, { cwd: dir, mcpServers: [] } as never)) as { sessionId: string }
    await ctx.request(acp.methods.agent.session.setConfigOption, { sessionId, configId: 'factory', value: 'f2' } as never)
    await ctx.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'one' }] } as never)
    await ctx.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: '/review-pr two' }] } as never)
    await expect(ctx.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: '/review-pr' }] } as never)).rejects.toThrow(/task/)
    await expect(ctx.request(acp.methods.agent.session.setConfigOption, { sessionId, configId: 'factory', value: 'nope' } as never)).rejects.toThrow()
    expect(calls).toEqual(['f2:one', 'f1:two'])
  })

  it('turns a gate into a permission request and only an explicit approval approves', async () => {
    const dir = await tempDir('aif-acp-agent-')
    for (const [answer, expected] of [['approve', 'approve'], ['reject', 'reject'], ['cancelled', 'reject'], ['throw', 'reject']] as const) {
      const { backend, decisions } = fakeBackend(dir, async (emit) => {
        emit({ type: 'approval.requested', path: 'a', gate: 'before', step: step('a') })
        await new Promise((r) => setTimeout(r, 50))
        emit({ type: 'run.finished', status: 'succeeded', usage: { inputTokens: 0, outputTokens: 0 } })
      })
      const { ctx, permissions } = await connect(backend, () => answer)
      const { sessionId } = (await ctx.request(acp.methods.agent.session.new, { cwd: dir, mcpServers: [] } as never)) as { sessionId: string }
      await ctx.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'go' }] } as never)
      expect(permissions).toHaveLength(1)
      expect(decisions).toEqual([{ path: 'a', action: expected }])
    }
  })

  it('refuses a gate that asks a person to choose an answer, without asking the client (ADR-0145)', async () => {
    const dir = await tempDir('aif-acp-agent-')
    const { backend, decisions } = fakeBackend(dir, async (emit) => {
      emit({ type: 'approval.requested', path: 'a', gate: 'after', step: step('a', { choices: [{ value: 'ship', label: 'Ship' }, { value: 'redo', label: 'Redo' }] }) })
      await new Promise((r) => setTimeout(r, 50))
      emit({ type: 'run.finished', status: 'failed', usage: { inputTokens: 0, outputTokens: 0 } })
    })
    const { ctx, permissions } = await connect(backend, () => 'approve')
    const { sessionId } = (await ctx.request(acp.methods.agent.session.new, { cwd: dir, mcpServers: [] } as never)) as { sessionId: string }
    await ctx.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'go' }] } as never)
    expect(permissions).toHaveLength(0)
    expect(decisions).toEqual([{ path: 'a', action: 'reject' }])
  })

  it('cancels the run, ends the turn as cancelled, and refuses a second prompt while one runs', async () => {
    const dir = await tempDir('aif-acp-agent-')
    const { backend, wasCancelled } = fakeBackend(dir, () => undefined)
    const { ctx } = await connect(backend)
    const { sessionId } = (await ctx.request(acp.methods.agent.session.new, { cwd: dir, mcpServers: [] } as never)) as { sessionId: string }
    const first = ctx.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'go' }] } as never)
    await new Promise((r) => setTimeout(r, 30))
    await expect(ctx.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'again' }] } as never)).rejects.toThrow(/still working/)
    ctx.notify(acp.methods.agent.session.cancel, { sessionId } as never)
    expect(((await first) as { stopReason: string }).stopReason).toBe('cancelled')
    expect(wasCancelled()).toBe(true)
  })

  it('shows an editor the whole command it is asked to approve', () => {
    const text = `${'x'.repeat(19_991)}\ngit push`
    expect(gateDetail(step('a', { pendingCommand: { tool: 'Bash', text } }), 'command')).toBe(text)
    expect(gateDetail(step('a', { output: 'y'.repeat(9000) }), 'after').length).toBe(4001)
  })

  it('reads only text out of a prompt and caps what a gate shows', () => {
    expect(promptText([{ type: 'text', text: 'a' }, { type: 'image', data: 'x' }, { type: 'resource', resource: { uri: 'file:///x', text: 'body' } }])).toBe('a\n\nfile:///x:\nbody')
    const state = newTranslateState()
    const out = translateEvent({ ...base, type: 'step.started', step: step('a', { title: `bad\u0007\ntitle ${'T'.repeat(1000)}` }) }, state)
    expect((out[0] as { title: string }).title).not.toMatch(/[\u0000-\u001f]/)
    expect((out[0] as { title: string }).title.length).toBeLessThanOrEqual(201)
    expect(commandName('Review PR!', new Set(['review-pr']))).toBe('review-pr-2')
  })
})

describe('the endpoint and the relay (ADR-0057)', () => {
  async function relayScript(): Promise<string> {
    const dir = await tempDir('aif-acp-relay-')
    const script = join(dir, 'forgeloop-acp.mjs')
    await writeFile(script, `import { runAcpRelayFromProcess } from ${JSON.stringify(pathToFileURL(resolve('src/core/acp-agent/relay.ts')).href)}\nawait runAcpRelayFromProcess()\n`)
    return script
  }

  it('listens privately, wants the token, and carries a real session through the relay process', async () => {
    const project = await tempDir('aif-acp-proj-')
    const dataDir = await tempDir('aif-acp-data-')
    const { backend } = fakeBackend(project, (emit) => emit({ type: 'run.finished', status: 'succeeded', usage: { inputTokens: 0, outputTokens: 0 } }))
    const script = await relayScript()
    const endpoint = await startAcpEndpoint({ dataDir, backend, launcher: { execPath: process.execPath, script } })
    try {
      const file = JSON.parse(await readFile(endpoint.file, 'utf8')) as { socket: string; token: string; launch: { args: string[] } }
      expect(endpoint.file).toBe(join(dataDir, ENDPOINT_FILE))
      expect((await stat(endpoint.file)).mode & 0o777).toBe(0o600)
      expect((await stat(file.socket)).mode & 0o777).toBe(0o600)
      expect((await stat(join(file.socket, '..'))).mode & 0o777).toBe(0o700)

      // A wrong token is dropped without a word.
      const bad = await new Promise<string>((done) => {
        const s = createConnection(file.socket)
        let got = ''
        s.on('connect', () => s.write(`${JSON.stringify({ token: 'nope' })}\n`))
        s.on('data', (d) => (got += d))
        s.on('close', () => done(got))
        s.on('error', () => done(got))
      })
      expect(bad).toBe('')

      // The real relay, as an editor would start it.
      const child = spawn(process.execPath, [script, '--endpoint', endpoint.file], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'] })
      const stream = acp.ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>)
      const session = await acp.client({ name: 'editor' }).connectWith(stream, async (ctx) => {
        await ctx.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} } as never)
        const made = (await ctx.request(acp.methods.agent.session.new, { cwd: project, mcpServers: [] } as never)) as { sessionId: string }
        const done = (await ctx.request(acp.methods.agent.session.prompt, { sessionId: made.sessionId, prompt: [{ type: 'text', text: 'hi' }] } as never)) as { stopReason: string }
        return done.stopReason
      })
      child.kill()
      expect(session).toBe('end_turn')
    } finally {
      await endpoint.close()
    }
    await expect(stat(endpoint.file)).rejects.toThrow()
  })

  it('says so, and exits, when the app is not listening', async () => {
    const script = await relayScript()
    const missing = join(await tempDir('aif-acp-none-'), ENDPOINT_FILE)
    const result = await new Promise<{ code: number | null; err: string }>((done) => {
      const child = spawn(process.execPath, [script, '--endpoint', missing], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
      let err = ''
      child.stderr.on('data', (d) => (err += d))
      child.on('close', (code) => done({ code, err }))
    })
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/not listening/)
    await mkdir(join(await tempDir('aif-x-'), 'y'))
    await chmod(script, 0o600)
  })
})
