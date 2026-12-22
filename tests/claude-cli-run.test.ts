import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProviderConfigSchema, type ProviderConfig } from '../src/shared/domain'
import { CliProvider } from '../src/core/providers/cli'
import type { Chunk } from '../src/core/providers/types'
import { executeRun } from '../src/core/engine/engine'
import { factory, host, run as runOf, scripted, step } from './engine-helpers'
import { tempDir } from './helpers'

const FIXTURE = new URL('./fixtures/claude-stream.jsonl', import.meta.url).pathname

const claude = (command: string, extra: Partial<ProviderConfig> = {}): ProviderConfig =>
  ProviderConfigSchema.parse({ id: 'claude-cli', name: 'Claude CLI', kind: 'cli', command, args: ['-p', '--output-format', 'text'], billing: 'subscription', ...extra })

async function fake(body: string, name = 'claude'): Promise<string> {
  const file = join(await tempDir(), name)
  await writeFile(file, `#!/bin/sh\ncat >/dev/null\n${body}\n`)
  await chmod(file, 0o755)
  return file
}

async function run(config: ProviderConfig): Promise<Chunk[]> {
  const chunks: Chunk[] = []
  for await (const c of new CliProvider(config).generate({ prompt: 'hi', signal: new AbortController().signal })) chunks.push(c)
  return chunks
}

describe('the Claude CLI provider reads stream-json', () => {
  it('answers with the final text, real usage and the subscription windows', async () => {
    const chunks = await run(claude(await fake(`cat ${FIXTURE}`)))
    expect(chunks.filter((c) => c.type === 'text')).toEqual([{ type: 'text', text: 'ok' }])
    // Real tokens, no estimate on top of them, and no dollar figure on a subscription.
    expect(chunks.filter((c) => c.type === 'usage')).toEqual([{ type: 'usage', usage: { inputTokens: 52466, outputTokens: 4, cacheReadTokens: 34079, cacheWriteTokens: 18385 } }])
    const quota = chunks.find((c) => c.type === 'quota')
    expect(quota?.type === 'quota' && quota.windows.map((w) => w.kind)).toEqual(['five-hour', 'weekly'])
  })

  it('reports the CLI’s own dollar figure when the provider is billed per token', async () => {
    const chunks = await run(claude(await fake(`cat ${FIXTURE}`), { billing: 'metered' }))
    const usage = chunks.find((c) => c.type === 'usage')
    expect(usage?.type === 'usage' && usage.usage.costUsd).toBeCloseTo(0.00402, 5)
  })

  it('asks the CLI for stream-json whatever format the saved provider names', async () => {
    const chunks = await run(claude(await fake('echo "{\\"type\\":\\"result\\",\\"result\\":\\"args=$*\\"}"')))
    expect(chunks.find((c) => c.type === 'text')).toMatchObject({ text: expect.stringContaining('--output-format stream-json') })
  })

  it('fails the step when the CLI reports an error but exits cleanly', async () => {
    const command = await fake(`echo '{"type":"result","is_error":true,"result":"Credit balance is too low"}'`)
    await expect(run(claude(command))).rejects.toThrow(/Credit balance is too low/)
  })

  it('says what the CLI reported when it also exits with an error', async () => {
    const command = await fake(`echo '{"type":"result","is_error":true,"result":"Please run /login"}'\nexit 1`)
    await expect(run(claude(command))).rejects.toThrow(/reported an error: Please run \/login/)
  })

  it('still answers, with an estimate, when an older CLI prints plain text', async () => {
    const chunks = await run(claude(await fake('echo plain answer')))
    expect(chunks.find((c) => c.type === 'text')).toEqual({ type: 'text', text: 'plain answer\n' })
    expect(chunks.some((c) => c.type === 'usage')).toBe(true)
    expect(chunks.some((c) => c.type === 'quota')).toBe(false)
  })

  it('leaves other CLIs’ output alone', async () => {
    const command = await fake('echo \'{"type":"result","result":"not for you"}\'', 'codex')
    const chunks = await run(ProviderConfigSchema.parse({ id: 'codex-cli', name: 'Codex', kind: 'cli', command, args: ['exec'] }))
    expect(chunks.find((c) => c.type === 'text')).toMatchObject({ text: '{"type":"result","result":"not for you"}\n' })
  })
})

describe('the person’s advisor model stays out of the autopilot’s runs (ADR-0173)', () => {
  const NAME = 'CLAUDE_CODE_DISABLE_ADVISOR_TOOL'
  const ask = async (config: ProviderConfig, extra: { disableAdvisor?: boolean; unattended?: boolean } = {}): Promise<string> => {
    let text = ''
    for await (const c of new CliProvider(config).generate({ prompt: 'hi', signal: new AbortController().signal, ...extra })) if (c.type === 'text') text += c.text
    return text.trim()
  }
  const SAYS = `echo "advisor-off=$${NAME}."`
  afterEach(() => vi.unstubAllEnvs())

  it('switches it off for the Claude CLI only when the run asks for it', async () => {
    vi.stubEnv(NAME, undefined)
    const command = await fake(SAYS)
    expect(await ask(claude(command), { disableAdvisor: true, unattended: true })).toBe('advisor-off=1.')
    expect(await ask(claude(command), { unattended: true })).toBe('advisor-off=.')
    expect(await ask(claude(command))).toBe('advisor-off=.')
    // Only the child's environment changes, never this process's.
    expect(process.env[NAME]).toBeUndefined()
  })

  it('says nothing to another CLI', async () => {
    vi.stubEnv(NAME, undefined)
    const other = ProviderConfigSchema.parse({ id: 'codex-cli', name: 'Codex', kind: 'cli', command: await fake(SAYS, 'codex'), args: ['exec', '-'] })
    expect(await ask(other, { disableAdvisor: true })).toBe('advisor-off=.')
  })

  it('is asked for on autopilot runs, a resumed one included, and on no other', async () => {
    for (const trigger of ['autopilot', 'manual', 'resume', 'schedule', 'ci', 'acp'] as const) {
      const provider = scripted(() => 'ok')
      const r = runOf(factory([step({ id: 'a', prompt: 'x' })]))
      r.trigger = trigger
      await executeRun({ run: r, host: host(provider).h, signal: new AbortController().signal })
      expect(provider.requests.map((q) => q.disableAdvisor), trigger).toEqual([trigger === 'autopilot' ? true : undefined])
    }
  })
})
