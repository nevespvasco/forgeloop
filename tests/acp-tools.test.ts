import { readFile, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ProviderConfigSchema, type Factory } from '../src/shared/domain'
import { createRun, executeRun, type EngineEvent, type EngineHost } from '../src/core/engine/engine'
import { startForgeloopMcp } from '../src/core/mcp/host'
import { createMcpHandler, TOOLS } from '../src/core/mcp/stdio'
import { createToolHandler, type ToolCapabilities } from '../src/core/mcp/tools'
import { AcpProvider } from '../src/core/providers/acp/provider'
import { tempDir } from './helpers'
import { factory, host, scripted, step, type ApprovalDecision } from './engine-helpers'

const FIXTURE = resolve('tests/fixtures/fake-acp-agent.mjs')

/** The bundled script, written the way the build makes it: a tiny file that runs the stdio entry. */
async function mcpScript(): Promise<string> {
  const dir = await tempDir('aif-mcp-script-')
  const script = join(dir, 'forgeloop-mcp.mjs')
  await writeFile(script, `import { runForgeloopMcpFromEnv } from ${JSON.stringify(pathToFileURL(resolve('src/core/mcp/stdio.ts')).href)}\nawait runForgeloopMcpFromEnv()\n`)
  return script
}

async function runAgent(
  scenario: string,
  options: { trigger?: 'manual' | 'schedule'; answer?: ApprovalDecision; extra?: Partial<EngineHost>; factory?: Partial<Factory>; withTools?: boolean; seedShots?: boolean } = {}
) {
  const dir = await tempDir('aif-acp-tools-')
  const logFile = join(await tempDir('aif-acp-tools-log-'), 'log.txt')
  const provider = new AcpProvider(ProviderConfigSchema.parse({ id: 'acp', name: 'Fake ACP', kind: 'acp', command: process.execPath, args: [FIXTURE, scenario, logFile], timeoutSec: 30 }))
  const script = options.withTools ? await mcpScript() : undefined
  const remembered: string[] = []
  const { h, events } = host(scripted(() => ''), {
    resolveProvider: async () => ({ provider, providerId: 'acp', providerName: 'Fake ACP', asksPermission: true, supportsCommandAccess: true }),
    requestApproval: async () => options.answer ?? { action: 'approve' },
    remember: async (_f, _s, text) => (remembered.push(text), 'mem_1'),
    buildMemory: async () => 'MEMORY NOTES',
    screenshots: { save: async () => undefined, read: async () => Buffer.from('png-bytes') },
    ...(script ? { agentTools: { start: (handler) => startForgeloopMcp({ execPath: process.execPath, script }, handler) } } : {}),
    ...options.extra
  })
  const project = { context: { projectPath: dir, include: [], exclude: [], maxBytes: 60_000, includeTree: true }, unattendedCommandAccess: true, commandAccess: { level: 'allowed' as const, allowed: [], ask: [] }, ...options.factory }
  const run = createRun(factory([step({ id: 'a', prompt: 'go' })], project), 'the task', { trigger: options.trigger ?? 'manual' })
  if (options.seedShots) run.stepRuns.push({ path: 'dev', stepId: 'dev', title: 'dev', kind: 'device', status: 'succeeded', output: '', screenshots: [{ name: 's1.png' }, { name: 's2.png' }] } as never)
  const finished = await executeRun({ run, host: h, signal: new AbortController().signal })
  const log = (await readFile(logFile, 'utf8').catch(() => '')).split('\n').filter(Boolean)
  return { finished, events: events as EngineEvent[], log, remembered, output: finished.stepRuns.find((s) => s.path === 'a')?.output ?? '' }
}

describe('plans, images and questions from an ACP agent (ADR-0056)', () => {
  it('keeps the agent’s plan on the step, capped, and records each report', async () => {
    const { finished, events } = await runAgent('plan')
    const plan = finished.stepRuns[0]?.plan
    expect(plan?.map((e) => e.status)).toEqual(['completed', 'in_progress', 'pending'])
    expect(plan?.[2]?.content.length).toBeLessThanOrEqual(301)
    expect(events.filter((e) => e.type === 'step.plan')).toHaveLength(1)
  })

  it('sends the previous device step’s screenshots only when the factory asks and the agent takes images', async () => {
    expect((await runAgent('images', { factory: { attachScreenshots: true }, seedShots: true })).output).toBe('[images:2]')
    expect((await runAgent('images', { seedShots: true })).output).toBe('[images:0]')
    expect((await runAgent('simple', { factory: { attachScreenshots: true }, seedShots: true })).output).toBe('Hello world')
  })

  it('asks the person for a single text value and declines forms it cannot show', async () => {
    const { output } = await runAgent('elicit', { answer: { action: 'approve', editedOutput: 'postgres' } })
    expect(output).toBe('[two:decline][one:accept:postgres]')
    const declined = await runAgent('elicit', { answer: { action: 'reject' } })
    expect(declined.output).toBe('[two:decline][one:decline:]')
  })

  it('does not ask a question nobody can answer', async () => {
    const { output } = await runAgent('elicit', { trigger: 'schedule' })
    expect(output).toBe('[two:decline][one:decline:]')
  })
})

describe('Forgeloop’s MCP server for agents (ADR-0056)', () => {
  it('lets the agent use the tools through the real script and socket', async () => {
    const { output, log, remembered } = await runAgent('mcp', { withTools: true, answer: { action: 'approve', editedOutput: 'sqlite' } })
    expect(log).toContain('mcp:forgeloop')
    expect(output).toBe(`[tools:${TOOLS.length}][ctx:Task:][save:Saved.][skill:ERR:No trusted skill with that name.][ask:sqlite][bad:Unknown tool.]`)
    expect(remembered).toEqual(['remember this'])
  })

  it('refuses the question and the save when nobody is there and the run may not edit', async () => {
    const { output, remembered } = await runAgent('mcp', { withTools: true, trigger: 'schedule', factory: { unattendedCommandAccess: false } })
    expect(output).toContain('[ask:ERR:Nobody is available to answer.]')
    expect(output).toMatch(/\[save:ERR:/)
    expect(remembered).toEqual([])
  })

  it('offers nothing when the app has no script to start', async () => {
    const { log, output } = await runAgent('mcp')
    expect(log).toContain('mcp:')
    expect(output).toBe('')
  })

  it('answers only a caller that holds the token, and stops listening when closed', async () => {
    const script = await mcpScript()
    const mcp = await startForgeloopMcp({ execPath: process.execPath, script }, async () => ({ ok: true, result: 'hi' }))
    const env = Object.fromEntries(mcp.server.env.map((e) => [e.name, e.value]))
    const ask = (token: string): Promise<string> =>
      new Promise((resolveAsk) => {
        const socket = createConnection(env.FORGELOOP_MCP_SOCKET as string)
        let data = ''
        socket.setEncoding('utf8')
        socket.on('connect', () => socket.write(`${JSON.stringify({ token, tool: 'run_context', input: {} })}\n`))
        socket.on('data', (d: string) => (data += d))
        socket.on('close', () => resolveAsk(data))
        socket.on('error', () => resolveAsk('error'))
      })
    expect(await ask('wrong')).toBe('')
    expect(JSON.parse(await ask(env.FORGELOOP_MCP_TOKEN as string))).toEqual({ ok: true, result: 'hi' })
    await mcp.close()
    expect(await ask(env.FORGELOOP_MCP_TOKEN as string)).toBe('error')
  })

  it('serves only what the handler allows, with every argument validated and every result capped', async () => {
    const caps: ToolCapabilities = {
      context: () => ({ task: 't', factory: 'f', step: 's', kind: 'generate', previous: 'p'.repeat(100_000) }),
      memoryRead: async () => '',
      memorySave: async (text) => (text.includes('bad') ? { saved: false, reason: 'No.' } : { saved: true }),
      skills: () => [{ name: 'lint', description: 'a skill', text: 'USE LINT' }],
      ask: async () => undefined
    }
    const tool = createToolHandler(caps)
    expect((await tool('run_context', {})).ok).toBe(true)
    expect(((await tool('run_context', {})) as { result: string }).result.length).toBeLessThan(20_000)
    expect(await tool('memory_read', {})).toEqual({ ok: true, result: '(no notes yet)' })
    expect(await tool('memory_save', { text: 42 })).toMatchObject({ ok: false })
    expect(await tool('memory_save', { text: 'bad note' })).toEqual({ ok: false, error: 'No.' })
    expect(await tool('skills_get', { name: 'lint' })).toEqual({ ok: true, result: 'USE LINT' })
    expect(await tool('skills_get', { name: ['lint'] })).toMatchObject({ ok: false })
    expect(await tool('human_ask', { question: 'q' })).toMatchObject({ ok: false })
    expect(await tool('shell', { cmd: 'ls' })).toEqual({ ok: false, error: 'Unknown tool.' })
  })

  it('fails closed when the app cannot be reached', async () => {
    const handle = createMcpHandler(async () => Promise.reject(new Error('socket gone')))
    const reply = (await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_context', arguments: {} } })) as { result: { isError: boolean } }
    expect(reply.result.isError).toBe(true)
    expect(await handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'nope' } })).toMatchObject({ error: { code: -32602 } })
  })
})
