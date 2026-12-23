import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProviderConfigSchema } from '../src/shared/domain'
import { AcpProvider, closeAgentSessions } from '../src/core/providers/acp/provider'
import { parsePermission, parseUpdate, pickOption } from '../src/core/providers/acp/schemas'
import type { Chunk, PermissionAnswer, PermissionAsk } from '../src/core/providers/types'
import { tempDir } from './helpers'

const FIXTURE = resolve('tests/fixtures/fake-acp-agent.mjs')

async function setup(scenario: string, over: { timeoutSec?: number } = {}) {
  const dir = await tempDir('aif-acp-')
  const logFile = join(dir, 'log.txt')
  const provider = new AcpProvider(
    ProviderConfigSchema.parse({ id: 'acp', name: 'Fake ACP', kind: 'acp', command: process.execPath, args: [FIXTURE, scenario, logFile], timeoutSec: over.timeoutSec ?? 30 })
  )
  const log = async (): Promise<string[]> => (await readFile(logFile, 'utf8').catch(() => '')).split('\n').filter(Boolean)
  return { provider, dir, log }
}

async function drain(
  provider: AcpProvider,
  extra: { cwd?: string; onPermission?: (ask: PermissionAsk) => Promise<PermissionAnswer>; signal?: AbortSignal; allowEdits?: boolean } = {}
) {
  const chunks: Chunk[] = []
  for await (const c of provider.generate({ prompt: 'do it', signal: extra.signal ?? new AbortController().signal, ...extra })) chunks.push(c)
  const text = chunks.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('')
  return { chunks, text }
}

describe('AcpProvider against a fake agent (ADR-0053)', () => {
  it('answers a simple prompt, with reasoning, a tool call and the agent’s own token counts', async () => {
    const { provider, dir, log } = await setup('simple')
    const { chunks, text } = await drain(provider, { cwd: dir })
    expect(text).toBe('Hello world')
    expect(chunks.find((c) => c.type === 'thought')).toEqual({ type: 'thought', text: 'thinking…' })
    const tools = chunks.flatMap((c) => (c.type === 'tool' ? [c.call] : []))
    expect(tools.map((t) => [t.id, t.status])).toEqual([
      ['t1', 'in_progress'],
      ['t1', 'completed']
    ])
    expect(tools[0]).toMatchObject({ title: 'Read README.md', kind: 'read', locations: ['README.md'] })
    expect(chunks.at(-1)).toEqual({ type: 'usage', usage: { inputTokens: 12, outputTokens: 3 } })
    // The client claims no file or terminal capability: the agent uses its own (D6).
    expect((await log())[0]).toBe('initialize:{}')
  })

  it('works without a project folder, in a scratch folder that is not left behind', async () => {
    const { provider, log } = await setup('simple')
    expect((await drain(provider)).text).toBe('Hello world')
    expect(await log()).toContain('new:cwd')
  })

  it('estimates tokens when the agent reports none', async () => {
    const { provider } = await setup('nousage')
    const { chunks, text } = await drain(provider)
    expect(text).toBe('a'.repeat(40))
    expect(chunks.at(-1)).toEqual({ type: 'usage', usage: { inputTokens: expect.any(Number), outputTokens: 10 } })
  })

  it('refuses an agent that speaks another protocol version, saying so', async () => {
    const { provider } = await setup('v2')
    await expect(drain(provider)).rejects.toThrow(/version 2.*supports version 1/)
  })

  it('turns a refusal into an error and a crash into an error with the agent’s last words', async () => {
    await expect(drain((await setup('refusal')).provider)).rejects.toThrow(/declined/)
    await expect(drain((await setup('crash')).provider)).rejects.toThrow(/boom: the agent fell over/)
  })

  it('reports a missing command clearly', async () => {
    const provider = new AcpProvider(ProviderConfigSchema.parse({ id: 'a', name: 'Nope', kind: 'acp', command: 'definitely-not-installed-acp', args: [] }))
    await expect(drain(provider)).rejects.toThrow(/was not found/)
  })

  it('stops a cooperative agent with session/cancel and leaves no process behind', async () => {
    const { provider, log } = await setup('cancel')
    const controller = new AbortController()
    const started = Date.now()
    const seen: string[] = []
    const run = (async () => {
      for await (const c of provider.generate({ prompt: 'x', signal: controller.signal })) if (c.type === 'text') seen.push(c.text)
    })()
    while (!seen.length) await new Promise((r) => setTimeout(r, 20))
    controller.abort()
    await expect(run).rejects.toMatchObject({ code: 'cancelled' })
    expect(await log()).toContain('cancel')
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it('kills an agent that ignores session/cancel after the grace period', async () => {
    const { provider } = await setup('hang')
    const controller = new AbortController()
    const seen: string[] = []
    const run = (async () => {
      for await (const c of provider.generate({ prompt: 'x', signal: controller.signal })) if (c.type === 'text') seen.push(c.text)
    })()
    while (!seen.length) await new Promise((r) => setTimeout(r, 20))
    const t0 = Date.now()
    controller.abort()
    await expect(run).rejects.toMatchObject({ code: 'cancelled' })
    expect(Date.now() - t0).toBeLessThan(8000)
  }, 20_000)

  it('forwards a permission question and answers with allow_once when allowed', async () => {
    const { provider, log } = await setup('permission')
    const asked: PermissionAsk[] = []
    const { text } = await drain(provider, {
      onPermission: async (ask) => {
        asked.push(ask)
        return { allow: true }
      }
    })
    expect(asked).toEqual([{ tool: 'execute', toolKind: 'execute', text: 'npm test' }])
    expect(text).toBe('answer:ao')
    expect(await log()).toContain('answer:selected:ao')
  })

  it('answers reject_once when denied, and when nobody can be asked', async () => {
    const { provider } = await setup('permission')
    expect((await drain(provider, { onPermission: async () => ({ allow: false }) })).text).toBe('answer:ro')
    expect((await drain((await setup('permission')).provider)).text).toBe('answer:ro')
  })

  it('treats a failing question as a refusal, never as a yes', async () => {
    const { provider } = await setup('permission')
    expect((await drain(provider, { onPermission: async () => Promise.reject(new Error('ui gone')) })).text).toBe('answer:ro')
  })

  it('never answers allow_always, whatever the user chose (D8)', async () => {
    const { provider } = await setup('always')
    const { text } = await drain(provider, { onPermission: async () => ({ allow: true }) })
    expect(text).toBe('[1:ao][2:ao]')
  })

  describe('shared sessions do not resend text the agent already holds (token-cost review G7)', () => {
    const BLOCK = 'PROJECT-FILES-'.repeat(50)
    const send = async (provider: AcpProvider, key: string | undefined, block = BLOCK, system = 'You are an engineer.') => {
      const prompt = `${block}\n\nNow do step ${Math.random()}`
      for await (const _ of provider.generate({ prompt, system, stablePromptChars: block.length, signal: new AbortController().signal, ...(key ? { session: { key } } : {}) })) void _
    }
    const texts = async (log: () => Promise<string[]>) => (await log()).filter((l) => l.startsWith('text:')).map((l) => JSON.parse(l.slice(5)) as string)

    it('sends it once, then points back at it while nothing changed', async () => {
      const { provider, log } = await setup('ctx')
      const key = `dedupe:${Math.random()}`
      try {
        await send(provider, key)
        await send(provider, key)
        await send(provider, key)
      } finally {
        await closeAgentSessions(key)
      }
      const [first, second, third] = await texts(log)
      expect(first).toContain(BLOCK)
      expect(first).toContain('You are an engineer.')
      for (const later of [second, third]) {
        expect(later).not.toContain(BLOCK)
        expect(later).not.toContain('You are an engineer.')
        expect(later).toMatch(/unchanged since earlier in this conversation .* sha256 [0-9a-f]{12}/)
        expect(later).toContain('Now do step') // the part that changes is always sent
      }
    })

    it('sends everything again when the text changed, even by one character', async () => {
      const { provider, log } = await setup('ctx')
      const key = `dedupe:${Math.random()}`
      try {
        await send(provider, key)
        await send(provider, key, `${BLOCK}!`)
        await send(provider, key, BLOCK, 'You are a reviewer.')
      } finally {
        await closeAgentSessions(key)
      }
      const [, second, third] = await texts(log)
      expect(second).toContain(`${BLOCK}!`)
      expect(third).toContain(BLOCK)
      expect(third).toContain('You are a reviewer.')
    })

    it('sends everything when the agent’s context is getting full', async () => {
      const { provider, log } = await setup('ctx-full')
      const key = `dedupe:${Math.random()}`
      try {
        await send(provider, key)
        await send(provider, key)
      } finally {
        await closeAgentSessions(key)
      }
      expect((await texts(log))[1]).toContain(BLOCK)
    })

    it('never leaves text out of a call that has no shared session', async () => {
      const { provider, log } = await setup('ctx')
      await send(provider, undefined)
      await send(provider, undefined)
      for (const t of await texts(log)) expect(t).toContain(BLOCK)
    })
  })

  it('counts a pooled session’s cost once per step, not again for the earlier steps', async () => {
    const { provider } = await setup('cumulative')
    const key = `cost-test:${Math.random()}`
    const costs: number[] = []
    try {
      for (let i = 0; i < 3; i++) {
        for await (const c of provider.generate({ prompt: 'step', signal: new AbortController().signal, session: { key } }))
          if (c.type === 'usage' && c.usage.costUsd) costs.push(c.usage.costUsd)
      }
    } finally {
      await closeAgentSessions(key)
    }
    // The agent's totals were 1, 2, 3: each step is charged its own $1.
    expect(costs).toEqual([1, 1, 1])
  })

  it('reports cost as increments of the agent’s running total, in USD', async () => {
    const { provider } = await setup('budget')
    const { chunks } = await drain(provider)
    const costs = chunks.flatMap((c) => (c.type === 'usage' && c.usage.costUsd !== undefined ? [c.usage.costUsd] : []))
    expect(costs.slice(0, 3)).toEqual([0.5, 0.5, 0.5])
    // The final usage chunk carries tokens and a zero cost so a provider cost is never added twice or priced from the table.
    expect(chunks.at(-1)).toEqual({ type: 'usage', usage: { inputTokens: 5, outputTokens: 5, costUsd: 0 } })
    expect(costs.reduce((a, b) => a + b, 0)).toBeCloseTo(20)
  })

  it('survives hostile input: unknown updates dropped, text and fields capped, bad costs ignored', async () => {
    const { provider } = await setup('hostile')
    const { chunks, text } = await drain(provider)
    expect(text.length).toBeLessThanOrEqual(256 * 1024 + 1)
    expect(text.startsWith('okkk')).toBe(true)
    const tools = chunks.flatMap((c) => (c.type === 'tool' ? [c.call] : []))
    expect(tools).toHaveLength(1)
    expect(tools[0]?.id).toBe('h1')
    expect(tools[0]?.title.length).toBeLessThanOrEqual(501)
    expect(tools[0]?.title).not.toMatch(/[\u0000-\u001f]/)
    expect(['other', undefined]).toContain(tools[0]?.kind) // the SDK's own validation may already have dropped an unknown kind
    expect(tools[0]?.status).toBeUndefined()
    expect(tools[0]?.input?.length).toBeLessThanOrEqual(2001)
    expect(chunks.some((c) => c.type === 'usage' && c.usage.costUsd !== undefined && c.usage.costUsd !== 0)).toBe(false)
  })

  it('ends the call when one message is larger than the limit', async () => {
    const { provider } = await setup('oversize')
    await expect(drain(provider)).rejects.toThrow()
  }, 20_000)
})

describe('what the app accepts from an agent', () => {
  it('only ever picks a once-only option', () => {
    const options = [
      { optionId: 'a', kind: 'allow_always' },
      { optionId: 'b', kind: 'allow_once' },
      { optionId: 'c', kind: 'reject_always' },
      { optionId: 'd', kind: 'reject_once' }
    ]
    expect(pickOption(options, true)).toBe('b')
    expect(pickOption(options, false)).toBe('d')
    expect(pickOption([{ optionId: 'a', kind: 'allow_always' }], true)).toBeUndefined()
  })

  it('drops updates that are not valid and unknown kinds', () => {
    expect(parseUpdate({ sessionUpdate: 'nonsense' })).toBeNull()
    expect(parseUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'image' } })).toBeNull()
    expect(parseUpdate({ sessionUpdate: 'usage_update', cost: { amount: -1, currency: 'USD' } })).toBeNull()
    expect(parseUpdate({ sessionUpdate: 'usage_update', cost: { amount: 1.5, currency: 'EUR' } })).toEqual({ kind: 'cost', amount: 1.5, currency: 'EUR' })
  })

  it('keeps the whole text of a permission question, its lines and its arguments, and caps only what the timeline shows', () => {
    const ask = (rawInput: unknown, title = 'Run') => parsePermission({ toolCall: { toolCallId: 't', kind: 'execute', title, rawInput }, options: [] })?.text
    const long = `echo ${'x'.repeat(30_000)}\ngit push`
    expect(ask({ command: long })).toBe(long)
    expect(ask(long)).toBe(long)
    expect(ask({ command: 'git', args: ['push', 'origin'] })).toBe('git push origin')
    expect(ask({ command: 'git', args: 'push' })).toBe('git push')
    expect(ask({ command: 'git', args: ['push', 1, { a: 2 }] })).toBe('git push 1 {"a":2}')
    expect(ask({ command: ['git', 'push'] })).toBe('git push')
    expect(ask(undefined, long)).toBe(long)
    expect(ask({ command: '' }, 'Run')).toBe('{"command":""}')
    const update = parseUpdate({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'Run', rawInput: { command: long } })
    expect(update?.kind === 'tool' && update.call.input?.length).toBe(2001)
  })

  it('rejects a permission request with no usable shape', () => {
    expect(parsePermission({})).toBeNull()
    expect(parsePermission({ toolCall: { toolCallId: 't' }, options: 'all' })).toBeNull()
    expect(parsePermission({ toolCall: { toolCallId: 't', kind: 'edit', title: 'Edit a.ts' }, options: [{ optionId: 'o', kind: 'allow_once' }] })).toMatchObject({ toolKind: 'edit', text: 'Edit a.ts' })
  })
})
