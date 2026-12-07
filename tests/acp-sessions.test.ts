import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProviderConfigSchema, type Factory, type StepRun } from '../src/shared/domain'
import { createRun, executeRun, type ModelSelector } from '../src/core/engine/engine'
import { parseConfigOptions, pickConfigValue } from '../src/core/providers/acp/config'
import { AcpProvider } from '../src/core/providers/acp/provider'
import { tempDir } from './helpers'
import { factory, host, scripted, step } from './engine-helpers'

const FIXTURE = resolve('tests/fixtures/fake-acp-agent.mjs')

async function runSteps(
  kinds: ('generate' | 'review' | 'plan')[],
  options: { sessions?: Factory['sessions']; scenario?: string; model?: string; tier?: 'fast' | 'balanced' | 'strong'; seed?: Partial<StepRun>[] } = {}
) {
  const dir = await tempDir('aif-acp-sess-')
  const logFile = join(await tempDir('aif-acp-sess-log-'), 'log.txt')
  const provider = new AcpProvider(
    ProviderConfigSchema.parse({ id: 'acp', name: 'Fake ACP', kind: 'acp', command: process.execPath, args: [FIXTURE, options.scenario ?? 'sess', logFile], timeoutSec: 30 })
  )
  const { h } = host(scripted(() => ''), {
    resolveProvider: async (sel: ModelSelector) => ({
      provider, providerId: 'acp', providerName: 'Fake ACP', asksPermission: true, supportsCommandAccess: true, model: options.model ?? sel.model,
      ...(options.tier ? { source: { provider: 'default', model: 'provider-default', tier: options.tier } as never } : {})
    })
  })
  const project = { context: { projectPath: dir, include: [], exclude: [], maxBytes: 60_000, includeTree: true }, ...(options.sessions ? { sessions: options.sessions } : {}) }
  const f = factory(kinds.map((kind, i) => step({ id: `s${i + 1}`, prompt: 'go', kind })), project)
  const run = createRun(f, 'task', { trigger: 'manual' })
  for (const s of options.seed ?? []) run.stepRuns.push({ path: 'old', stepId: 'old', title: 'old', kind: 'generate', status: 'succeeded', output: '', ...s } as StepRun)
  const finished = await executeRun({ run, host: h, signal: new AbortController().signal })
  const log = (await readFile(logFile, 'utf8').catch(() => '')).split('\n').filter(Boolean)
  const outputs = finished.stepRuns.filter((s) => s.path !== 'old').map((s) => s.output)
  return { finished, log, outputs }
}

describe('agent sessions across steps (ADR-0055)', () => {
  it('gives each step its own session by default', async () => {
    const { outputs, log } = await runSteps(['generate', 'generate'])
    expect(outputs).toEqual(['[turn 1]', '[turn 1]'])
    expect(log.filter((l) => l === 'close')).toHaveLength(2)
  })

  it('keeps one session for the whole run when shared, and closes it at the end', async () => {
    const { outputs, log, finished } = await runSteps(['generate', 'generate', 'generate'], { sessions: 'shared' })
    expect(outputs).toEqual(['[turn 1]', '[turn 2]', '[turn 3]'])
    expect(log.filter((l) => l.startsWith('new:'))).toHaveLength(1)
    expect(log.filter((l) => l === 'close')).toHaveLength(1)
    expect(finished.stepRuns[0]?.agentSessionId).toBe('s1')
  })

  it('shares except for review steps, which start fresh', async () => {
    const { outputs } = await runSteps(['generate', 'review', 'generate'], { sessions: 'by-kind' })
    expect(outputs).toEqual(['[turn 1]', '[turn 1]', '[turn 2]'])
  })

  it('sets the model, the thinking level and the mode the step wants, once, and only from what the agent offers', async () => {
    const { log, finished } = await runSteps(['plan', 'generate'], { sessions: 'shared', model: 'big model', tier: 'strong' })
    expect(log.filter((l) => l.startsWith('config:'))).toEqual(['config:model=m2', 'config:effort=high', 'config:mode=plan'])
    expect(finished.stepRuns[0]?.agentNotes).toBeUndefined()
  })

  it('says so when the agent does not offer the model, and keeps its own', async () => {
    const { log, finished } = await runSteps(['generate'], { model: 'gpt-nothing' })
    expect(log.some((l) => l.startsWith('config:model'))).toBe(false)
    expect(finished.stepRuns[0]?.agentNotes?.[0]).toMatch(/does not offer model gpt-nothing/)
  })

  it('continues an earlier session when the agent can resume, or loads it and ignores the replayed history', async () => {
    const resumed = await runSteps(['generate'], { sessions: 'shared', scenario: 'sess-resume', seed: [{ providerId: 'acp', agentSessionId: 'old-1' }] })
    expect(resumed.log).toContain('resume:old-1')
    expect(resumed.outputs).toEqual(['[turn 1]'])
    expect(resumed.finished.stepRuns.find((s) => s.path === 's1')?.agentNotes?.[0]).toMatch(/Continued/)
    const loaded = await runSteps(['generate'], { sessions: 'shared', scenario: 'sess', seed: [{ providerId: 'acp', agentSessionId: 'old-2' }] })
    expect(loaded.log).toContain('load:old-2')
    expect(loaded.outputs).toEqual(['[turn 1]']) // "[replayed history]" never reached the answer
  })

  it('starts a new session when the earlier one cannot be continued', async () => {
    const { log, outputs } = await runSteps(['generate'], { sessions: 'shared', scenario: 'sess-nocontinue', seed: [{ providerId: 'acp', agentSessionId: 'old-3' }] })
    expect(log.some((l) => l.startsWith('resume') || l.startsWith('load'))).toBe(false)
    expect(outputs).toEqual(['[turn 1]'])
  })

  it('tracks the context window and warns when it is nearly full', async () => {
    const { finished } = await runSteps(['generate', 'generate', 'generate'], { sessions: 'shared' })
    const [a, b, c] = finished.stepRuns
    expect(a?.context).toEqual({ used: 400, size: 1000 })
    expect(b?.agentNotes).toBeUndefined()
    expect(c?.agentNotes?.[0]).toMatch(/context is 120% full/)
  })
})

describe('choosing configuration values', () => {
  const options = parseConfigOptions([
    { id: 'model', category: 'model', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'Fast' }, { group: 'g', name: 'Group', options: [{ value: 'claude-big', name: 'Big one' }] }] },
    { id: 'flag', category: 'x', type: 'boolean', currentValue: true },
    { notAnOption: true }
  ])

  it('flattens groups and ignores what is not a select', () => {
    expect(options).toHaveLength(1)
    expect(options[0]?.values.map((v) => v.value)).toEqual(['a', 'claude-big'])
  })

  it('matches by id or name first, then by part of the name, and never invents a value', () => {
    expect(pickConfigValue(options, 'model', ['claude-big'])).toMatchObject({ value: 'claude-big' })
    expect(pickConfigValue(options, 'model', ['big one'])).toMatchObject({ value: 'claude-big' })
    expect(pickConfigValue(options, 'model', ['big'])).toMatchObject({ value: 'claude-big' })
    expect(pickConfigValue(options, 'model', ['nothing'])).toBeUndefined()
    expect(pickConfigValue(options, 'mode', ['plan'])).toBeUndefined()
  })
})
