import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProviderConfigSchema, type AutonomyPolicy } from '../src/shared/domain'
import { autonomousPolicy, guardedPolicy, supervisedPolicy } from '../src/shared/autonomy-helpers'
import { createRun, executeRun, type EngineHost } from '../src/core/engine/engine'
import { AcpProvider } from '../src/core/providers/acp/provider'
import { tempDir } from './helpers'
import { factory, host, scripted, step, type ApprovalDecision } from './engine-helpers'

const FIXTURE = resolve('tests/fixtures/fake-acp-agent.mjs')

/** A one-step factory whose model is a real `AcpProvider` talking to the fake agent. */
async function runAgent(
  scenario: string,
  options: { files?: Record<string, string>; autonomy?: AutonomyPolicy; trigger?: 'manual' | 'schedule'; answer?: ApprovalDecision; extra?: Partial<EngineHost> } = {}
) {
  const dir = await tempDir('aif-acp-engine-')
  const logFile = join(await tempDir('aif-acp-log-'), 'log.txt')
  for (const [name, text] of Object.entries(options.files ?? {})) await writeFile(join(dir, name), text)
  const provider = new AcpProvider(ProviderConfigSchema.parse({ id: 'acp', name: 'Fake ACP', kind: 'acp', command: process.execPath, args: [FIXTURE, scenario, logFile], timeoutSec: 30 }))
  const asked: string[] = []
  const { h, events } = host(scripted(() => ''), {
    resolveProvider: async () => ({ provider, providerId: 'acp', providerName: 'Fake ACP', asksPermission: true, supportsCommandAccess: true }),
    requestApproval: async (_path, gate) => {
      asked.push(gate)
      return options.answer ?? { action: 'approve' }
    },
    ...options.extra
  })
  const project = { context: { projectPath: dir, include: [], exclude: [], maxBytes: 60_000, includeTree: true }, unattendedCommandAccess: true, commandAccess: { level: 'allowed' as const, allowed: [], ask: [] } }
  const run = createRun(factory([step({ id: 'a', prompt: 'go' })], project), 'task', { trigger: options.trigger ?? 'manual', autonomy: options.autonomy })
  const finished = await executeRun({ run, host: h, signal: new AbortController().signal })
  const log = (await readFile(logFile, 'utf8').catch(() => '')).split('\n').filter(Boolean)
  return { dir, finished, events, asked, log, output: finished.stepRuns[0]?.output ?? '' }
}

describe('an ACP agent inside a run (ADR-0053)', () => {
  it('runs a plain step and records the agent’s reasoning and tool calls in the audit trail', async () => {
    const { finished, events, output } = await runAgent('simple')
    expect(finished.status).toBe('succeeded')
    expect(output).toBe('Hello world')
    expect(events.find((e) => e.type === 'step.thought')).toMatchObject({ path: 'a', text: 'thinking…' })
    expect(events.filter((e) => e.type === 'step.tool')).toHaveLength(2)
    expect(finished.stepRuns[0]?.usage).toMatchObject({ inputTokens: 12, outputTokens: 3 })
  })

  it('under supervised, asks a person about every tool call and passes the answer on', async () => {
    const { asked, output, events } = await runAgent('permission')
    expect(asked).toEqual(['command'])
    expect(events.find((e) => e.type === 'approval.requested')).toMatchObject({ gate: 'command', step: { pendingCommand: { tool: 'execute', text: 'npm test' } } })
    expect(output).toBe('answer:ao')
    expect(events.some((e) => e.type === 'policy.decision')).toBe(false)
    const denied = await runAgent('permission', { answer: { action: 'reject', reason: 'no' } })
    expect(denied.output).toBe('answer:ro')
    expect(denied.finished.status).toBe('succeeded') // a refusal is told to the agent, it does not stop the run
  })

  it('shows a long command whole, and refuses one over the limit without asking', async () => {
    const { asked, output, events } = await runAgent('long')
    expect(asked).toEqual(['command'])
    const shown = events.flatMap((e) => (e.type === 'approval.requested' ? [e.step.pendingCommand?.text ?? ''] : []))
    expect(shown.map((t) => t.length)).toEqual([20_000])
    expect(shown[0]?.endsWith('\ngit push origin main')).toBe(true)
    expect(output).toBe('[20000:ao][20001:ro]')
    expect(events.filter((e) => e.type === 'policy.decision')).toMatchObject([{ verdict: 'deny', ruleId: 'ask.too-long', program: 'echo' }])
  })

  it('lets the policy answer for a person, and records it', async () => {
    const { asked, output, events } = await runAgent('permission', { autonomy: autonomousPolicy() })
    expect(asked).toEqual([])
    expect(output).toBe('answer:ao')
    expect(events.find((e) => e.type === 'policy.decision')).toMatchObject({ request: 'tool execute', verdict: 'allow' })
  })

  it('refuses what the policy would ask about when nobody is there', async () => {
    const policy = autonomousPolicy()
    policy.permissions.askFirst = ['npm test']
    const { asked, output, events } = await runAgent('permission', { autonomy: policy, trigger: 'schedule' })
    expect(asked).toEqual([])
    expect(output).toBe('answer:ro')
    expect(events.find((e) => e.type === 'policy.decision')).toMatchObject({ verdict: 'deny' })
  })

  it('remembers an "always allow" for the rest of the run, in the app: the agent only ever hears allow_once', async () => {
    const { asked, output, log } = await runAgent('always', { autonomy: guardedPolicy(), answer: { action: 'approve', always: true } })
    expect(asked).toHaveLength(1)
    expect(output).toBe('[1:ao][2:ao]')
    expect(log.filter((l) => l.startsWith('answer'))).toEqual(['answer1:ao', 'answer2:ao'])
  })

  it('asks again each time when "always" is off', async () => {
    const { asked } = await runAgent('always', { autonomy: supervisedPolicy(), answer: { action: 'approve', always: true } })
    expect(asked).toHaveLength(2)
  })

  it('cuts the agent off mid-answer when the step goes over its budget, and fails the step with that reason', async () => {
    const policy = autonomousPolicy()
    policy.budget.perStepUsd = 2
    const { finished, log } = await runAgent('budget', { autonomy: policy })
    expect(finished.status).toBe('failed')
    expect(finished.error).toMatch(/Budget exceeded/)
    expect(log).toContain('cancel')
    expect(finished.stepRuns[0]?.usage?.costUsd).toBeGreaterThan(2)
    expect(finished.stepRuns[0]?.usage?.costUsd).toBeLessThan(10) // stopped long before the agent's own 20
  })

  it('does not stop mid-answer under supervised: the budget is still checked between steps', async () => {
    const { finished } = await runAgent('budget')
    expect(finished.status).toBe('succeeded')
    expect(finished.stepRuns[0]?.usage?.costUsd).toBeCloseTo(20)
  })

  it('shows an unusable agent as a failed step with its own words', async () => {
    const { finished } = await runAgent('crash')
    expect(finished.status).toBe('failed')
    expect(finished.error).toMatch(/boom/)
  })
})

describe('files and terminals through the app (ADR-0054)', () => {
  const files = { 'note.txt': 'project note', '.env': 'TOKEN=secret' }

  it('offers nothing under supervised: the agent uses its own tools', async () => {
    const { log } = await runAgent('simple')
    expect(log[0]).toBe('initialize:{"elicitation":{"form":{}}}')
  })

  it('declares the capabilities the policy asks for', async () => {
    const { log } = await runAgent('simple', { autonomy: autonomousPolicy() })
    expect(log[0]).toBe('initialize:{"fs":{"readTextFile":true,"writeTextFile":true},"terminal":true,"elicitation":{"form":{}}}')
  })

  it('reads through the app, hides credentials, refuses paths outside, and reads back what it staged', async () => {
    const { output, dir, finished, events } = await runAgent('workspace', { files, autonomy: guardedPolicy(), answer: { action: 'approve' } })
    expect(output).toBe('[read:project note][env:refused][outside:refused][write:ok][back:staged text]')
    // overlay-gate: nothing is on disk yet, the change is a proposal stored in the run
    expect(await readFile(join(dir, 'out', 'new.txt'), 'utf8').catch(() => 'absent')).toBe('absent')
    expect(finished.stepRuns[0]?.staged).toEqual([{ file: 'out/new.txt', content: 'staged text' }])
    const edit = finished.stepRuns[0]?.toolCalls?.find((c) => c.id === 'e1')
    expect(edit).toMatchObject({ status: 'completed', diffs: [{ newText: 'staged text' }] })
    expect(events.some((e) => e.type === 'artifact.applied')).toBe(false)
  })

  it('applies staged files at the end of the step under overlay-auto, and records it', async () => {
    const { dir, events, finished } = await runAgent('workspace', { files, autonomy: autonomousPolicy() })
    expect(finished.status).toBe('succeeded')
    expect(await readFile(join(dir, 'out', 'new.txt'), 'utf8')).toBe('staged text')
    expect(events.find((e) => e.type === 'artifact.applied')).toMatchObject({ file: 'out/new.txt' })
  })

  it('writes at once under direct, still path-checked', async () => {
    const policy = guardedPolicy()
    policy.files.writes = 'direct'
    const { dir, output } = await runAgent('workspace', { files, autonomy: policy })
    expect(output).toContain('[write:ok]')
    expect(await readFile(join(dir, 'out', 'new.txt'), 'utf8')).toBe('staged text')
  })

  it('refuses a write to a protected path without asking when nobody is there', async () => {
    const policy = autonomousPolicy()
    policy.files.protectedPaths = ['out/**']
    const { output, dir } = await runAgent('workspace', { files, autonomy: policy, trigger: 'schedule' })
    expect(output).toContain('[write:refused]')
    expect(await readFile(join(dir, 'out', 'new.txt'), 'utf8').catch(() => 'absent')).toBe('absent')
  })

  it('runs a terminal with an argument vector, never a shell, and shows its output on the tool call', async () => {
    const { output, finished } = await runAgent('terminal', { autonomy: autonomousPolicy() })
    expect(output).toBe('[out:from-terminal][shell:hi; echo there]')
    expect(finished.stepRuns[0]?.toolCalls?.find((c) => c.id === 'x1')).toMatchObject({ status: 'completed', output: expect.stringContaining('from-terminal') })
  })

  it('asks before a terminal when the policy leaves it open, and a refusal reaches the agent', async () => {
    const { output, asked } = await runAgent('terminal', { autonomy: guardedPolicy(), answer: { action: 'reject', reason: 'no' } })
    expect(asked).toEqual(['command'])
    expect(output).toMatch(/^\[create:/)
  })
})
