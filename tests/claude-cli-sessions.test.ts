import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProviderConfigSchema, type ProviderConfig, type Step, type StepRun } from '../src/shared/domain'
import { ClaudeStreamParser } from '../src/core/providers/claude-stream'
import { CliProvider, sessionArgs } from '../src/core/providers/cli'
import type { Chunk, GenerateRequest } from '../src/core/providers/types'
import { createRun, executeRun } from '../src/core/engine/engine'
import { HANDOFF_TOKENS, phaseOf, previousSession, sharesSession, tooFullToContinue } from '../src/core/engine/sessions'
import { factory, host, step } from './engine-helpers'
import { tempDir } from './helpers'

/** ADR-0132: the Claude CLI continues one conversation per phase, and hands a conversation that grew too large to a fresh one. */

const ID = '0b0f1c2a-3d4e-4f50-8a6b-7c8d9e0f1a2b'
const lines = (...objects: unknown[]): string => objects.map((o) => `${JSON.stringify(o)}\n`).join('')
const parse = (input: string, options: ConstructorParameters<typeof ClaudeStreamParser>[0] = { reportCost: true }) => {
  const parser = new ClaudeStreamParser(options)
  const chunks = [...parser.push(input), ...parser.end()]
  return { parser, chunks }
}

describe('the stream parser for sessions', () => {
  it('takes the session id from the init line, and only when it is a UUID', () => {
    expect(parse(lines({ type: 'system', subtype: 'init', session_id: ID })).parser.sessionId).toBe(ID)
    expect(parse(lines({ type: 'system', subtype: 'init', session_id: '--dangerously-skip-permissions' })).parser.sessionId).toBeUndefined()
    expect(parse(lines({ type: 'system', subtype: 'hook_started', session_id: ID })).parser.sessionId).toBeUndefined()
  })

  it('says how full the context was at the last turn, against the window the CLI names', () => {
    const { chunks } = parse(
      lines(
        { type: 'assistant', message: { usage: { input_tokens: 2, cache_read_input_tokens: 30_000, cache_creation_input_tokens: 8_000 } } },
        { type: 'assistant', message: { usage: { input_tokens: 5, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 1_000 } } },
        { type: 'result', result: 'ok', usage: { input_tokens: 7, output_tokens: 3 }, modelUsage: { 'claude-x': { contextWindow: 200_000 } } }
      )
    )
    expect(chunks.find((c) => c.type === 'context')).toEqual({ type: 'context', used: 41_005, size: 200_000 })
  })

  it('reports only what a resumed session cost in this call, and nothing when the earlier total is unknown', () => {
    const result = lines({ type: 'result', result: 'ok', total_cost_usd: 0.5, usage: { input_tokens: 1, output_tokens: 1 } })
    const cost = (options: ConstructorParameters<typeof ClaudeStreamParser>[0]) => {
      const usage = parse(result, options).chunks.find((c) => c.type === 'usage')
      return usage?.type === 'usage' ? usage.usage.costUsd : 'none'
    }
    expect(cost({ reportCost: true })).toBe(0.5)
    expect(cost({ reportCost: true, resumed: { costBefore: 0.2 } })).toBeCloseTo(0.3)
    expect(cost({ reportCost: true, resumed: {} })).toBeUndefined()
    expect(parse(result, { reportCost: true, resumed: {} }).parser.sessionCost).toBe(0.5)
  })
})

/** A fake `claude`: logs its arguments and stdin, fails a `--resume` of a session named in FAIL, and answers in stream-json. */
async function fakeClaude(): Promise<{ command: string; log: string }> {
  const dir = await tempDir('aif-cli-sess-')
  const log = join(dir, 'log.txt')
  const command = join(dir, 'claude')
  await writeFile(
    command,
    `#!/bin/sh
prompt=$(cat)
echo "ARGS $*" >> ${log}
echo "PROMPT $(printf '%s' "$prompt" | head -c 60 | tr '\\n' ' ')" >> ${log}
case "$*" in *"--resume 99999999-9999-4999-8999-999999999999"*) echo "No conversation found" >&2; exit 1;; esac
echo '{"type":"assistant","message":{"usage":{"input_tokens":1,"cache_read_input_tokens":1000,"cache_creation_input_tokens":0}}}'
echo '{"type":"result","result":"done","total_cost_usd":0.1,"usage":{"input_tokens":1,"output_tokens":1},"modelUsage":{"m":{"contextWindow":200000}}}'
`
  )
  await chmod(command, 0o755)
  return { command, log }
}

const claude = (command: string): ProviderConfig =>
  ProviderConfigSchema.parse({ id: 'claude-cli', name: 'Claude CLI', kind: 'cli', command, args: ['-p', '-'], promptVia: 'stdin', billing: 'metered' })

async function call(provider: CliProvider, request: Partial<GenerateRequest>): Promise<Chunk[]> {
  const out: Chunk[] = []
  for await (const c of provider.generate({ prompt: 'STABLE-START then the step', signal: new AbortController().signal, ...request })) out.push(c)
  return out
}

describe('the Claude CLI provider continues a session', () => {
  it('puts the session flags before a trailing dash', () => {
    expect(sessionArgs(['-p', '-'], { newId: ID })).toEqual(['-p', '--session-id', ID, '-'])
    expect(sessionArgs(['-p'], { resume: ID })).toEqual(['-p', '--resume', ID])
    expect(sessionArgs(['-p', '-'], {})).toEqual(['-p', '-'])
  })

  it('starts a session under an id it chooses, continues it, and does not send the unchanged start again', async () => {
    const { command, log } = await fakeClaude()
    const provider = new CliProvider(claude(command))
    const first = await call(provider, { session: { key: 'run:cli' }, stablePromptChars: 12 })
    const started = first.find((c) => c.type === 'session')
    expect(started).toMatchObject({ type: 'session', how: 'new' })
    const id = started?.type === 'session' ? started.sessionId : ''
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(first.find((c) => c.type === 'context')).toEqual({ type: 'context', used: 1001, size: 200_000 })

    const second = await call(provider, { session: { key: 'run:cli', resume: id }, stablePromptChars: 12 })
    expect(second.find((c) => c.type === 'session')).toMatchObject({ how: 'resume', sessionId: id })
    // The CLI's total was 0.1 after the first call and 0.1 again after the second: this call added nothing.
    expect(second.find((c) => c.type === 'usage')).toMatchObject({ usage: { costUsd: 0 } })

    const entries = (await readFile(log, 'utf8')).split('\n')
    expect(entries[0]).toContain(`--session-id ${id}`)
    expect(entries[1]).toContain('PROMPT STABLE-START')
    expect(entries[2]).toContain(`--resume ${id}`)
    expect(entries[3]).toContain('PROMPT [The instructions and project context are unchanged')
  })

  it('starts a new session once, with the whole prompt, when the earlier one cannot be continued', async () => {
    const { command, log } = await fakeClaude()
    const chunks = await call(new CliProvider(claude(command)), { session: { key: 'k', resume: '99999999-9999-4999-8999-999999999999' }, stablePromptChars: 12 })
    expect(chunks.find((c) => c.type === 'text')).toEqual({ type: 'text', text: 'done' })
    const sessions = chunks.filter((c) => c.type === 'session')
    expect(sessions.at(-1)).toMatchObject({ how: 'new', notes: [expect.stringMatching(/could not be continued/)] })
    const entries = (await readFile(log, 'utf8')).split('\n')
    expect(entries[2]).toContain('--session-id')
    expect(entries[3]).toContain('PROMPT STABLE-START')
  })

  it('adds no session flag when the engine asks for none, and never takes a resume id that is not a UUID', async () => {
    const { command, log } = await fakeClaude()
    await call(new CliProvider(claude(command)), {})
    await call(new CliProvider(claude(command)), { session: { resume: '--help' } })
    const entries = (await readFile(log, 'utf8')).split('\n').filter((l) => l.startsWith('ARGS'))
    expect(entries[0]).not.toMatch(/--session-id|--resume/)
    expect(entries[1]).not.toContain('--resume')
    expect(entries[1]).toContain('--session-id')
  })
})

describe('which conversation a step continues', () => {
  const steps = [
    step({ id: 'explore', prompt: '', kind: 'parallel' as Step['kind'], steps: [step({ id: 'r1', prompt: 'x' })] }),
    step({ id: 'build', prompt: '', kind: 'loop' as Step['kind'] }),
    step({ id: 'verify', prompt: '', kind: 'loop' as Step['kind'], steps: [step({ id: 'group', prompt: '', kind: 'parallel' as Step['kind'], steps: [step({ id: 'g1', prompt: 'x' })] })] })
  ]
  const ran = (path: string, kind: string, id: string, used?: number) =>
    ({ path, stepId: path, title: path, kind, status: 'succeeded', output: '', providerId: 'cli', agentSessionId: id, ...(used ? { context: { used, size: 1_000_000 } } : {}) }) as StepRun

  it('keeps reviews, tests and concurrent steps out of shared conversations', () => {
    expect(sharesSession('by-phase', 'generate', 'build/slice', steps)).toBe(true)
    expect(sharesSession('by-phase', 'review', 'verify/security', steps)).toBe(false)
    expect(sharesSession('by-phase', 'plan', 'explore/r1', steps)).toBe(false)
    expect(sharesSession('by-phase', 'generate', 'verify#2/group/g1', steps)).toBe(false)
    expect(sharesSession('per-step', 'generate', 'build/slice', steps)).toBe(false)
    expect(sharesSession(undefined, 'generate', 'build/slice', steps)).toBe(false)
    expect(phaseOf('verify/fixes')).toBe('verify')
    expect(phaseOf('verify#3/fixes')).toBe('verify')
  })

  it('continues the last conversation of the same phase only', () => {
    const runs = [ran('build/slice', 'generate', 'A'), ran('verify/security', 'review', 'R'), ran('verify/fixes', 'refine', 'B')]
    expect(previousSession(runs, { path: 'verify/fixes', providerId: 'cli' }, 'by-phase', steps)?.agentSessionId).toBe('B')
    expect(previousSession(runs.slice(0, 2), { path: 'verify/fixes', providerId: 'cli' }, 'by-phase', steps)).toBeUndefined()
    expect(previousSession(runs.slice(0, 2), { path: 'verify/fixes', providerId: 'cli' }, 'by-kind', steps)?.agentSessionId).toBe('A')
    expect(previousSession(runs, { path: 'build/slice', providerId: 'other' }, 'by-phase', steps)).toBeUndefined()
  })

  it('hands a conversation past the threshold to a fresh one, whatever the size of the window', () => {
    expect(tooFullToContinue({ used: HANDOFF_TOKENS - 1, size: 1_000_000 })).toBeUndefined()
    expect(tooFullToContinue({ used: HANDOFF_TOKENS, size: 1_000_000 })).toMatch(/fresh conversation/)
    expect(tooFullToContinue({ used: 90_000, size: 100_000 })).toMatch(/90k tokens/)
    expect(tooFullToContinue(undefined)).toBeUndefined()
  })
})

describe('the engine with a provider that continues its own sessions', () => {
  /** Answers like the CLI: continues the session it is asked to, else starts `s<n>`, and reports `used` tokens of context. */
  function cliLike(used: (call: number) => number) {
    const requests: GenerateRequest[] = []
    const provider = {
      id: 'cli', name: 'CLI',
      async *generate(req: GenerateRequest): AsyncGenerator<Chunk> {
        requests.push(req)
        const id = req.session?.resume ?? (req.session?.key ? `s${requests.length}` : undefined)
        if (id) yield { type: 'session', sessionId: id, how: req.session?.resume ? 'resume' : 'new', notes: [] }
        yield { type: 'context', used: used(requests.length), size: 1_000_000 }
        yield { type: 'text', text: 'ok' }
      }
    }
    return { provider, requests }
  }

  async function runWith(used: (call: number) => number, sessions: 'by-phase' | 'none' = 'by-phase') {
    const { provider, requests } = cliLike(used)
    const { h } = host(provider, { resolveProvider: async () => ({ provider, providerId: 'cli', providerName: 'CLI', continuesSessions: true }) })
    const f = factory(
      [
        step({ id: 'plan', prompt: 'p', kind: 'plan' }),
        step({ id: 'build', prompt: '', kind: 'loop', maxIterations: 3, steps: [step({ id: 'slice', prompt: 'build {{each}}', kind: 'generate' })] }),
        step({ id: 'check', prompt: 'judge', kind: 'review' })
      ],
      sessions === 'none' ? {} : { sessions }
    )
    const finished = await executeRun({ run: createRun(f, 'task', { trigger: 'manual' }), host: h, signal: new AbortController().signal })
    return { requests, finished }
  }

  it('continues one conversation through the passes of a loop, starts fresh at the next phase, and keeps the review apart', async () => {
    const { requests } = await runWith(() => 10_000)
    expect(requests.map((r) => r.session)).toEqual([
      { key: expect.stringContaining('phase:plan') },
      { key: expect.stringContaining('phase:build') },
      { key: expect.stringContaining('phase:build'), resume: 's2' },
      { key: expect.stringContaining('phase:build'), resume: 's2' },
      undefined
    ])
  })

  it('starts a fresh conversation, and says so, when the last one grew past the threshold', async () => {
    const { requests, finished } = await runWith((n) => (n === 3 ? HANDOFF_TOKENS + 1 : 10_000))
    expect(requests[3]?.session?.resume).toBeUndefined()
    expect(requests[3]?.session?.key).not.toEqual(requests[2]?.session?.key)
    const fresh = finished.stepRuns.filter((s) => s.stepId === 'slice')[2]
    expect(fresh?.agentNotes?.some((n) => /fresh conversation/.test(n))).toBe(true)
  })

  it('leaves sessions alone when the factory does not ask for them', async () => {
    const { requests } = await runWith(() => 10_000, 'none')
    expect(requests.every((r) => r.session === undefined)).toBe(true)
  })
})
