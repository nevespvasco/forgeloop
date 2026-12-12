import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { autonomousPolicy } from '../src/shared/autonomy-helpers'
import { AppError } from '../src/core/errors'
import { createRun, executeRun, type EngineEvent, type EngineHost } from '../src/core/engine/engine'
import type { Factory, Run, Step } from '../src/shared/domain'
import { factory, host, scripted, step, type ApprovalDecision, type Script } from './engine-helpers'

/**
 * Golden event streams. The engine's output is the audit trail (ADR-0008), so reshaping the engine must not change it:
 * these scenarios record every event (types, order, payloads) with times and ids removed, and compare them with the files in
 * `tests/fixtures/engine-golden/`. `UPDATE_GOLDEN=1 npx vitest run tests/engine-golden.test.ts` rewrites them; read the diff.
 */
const DIR = resolve(__dirname, 'fixtures/engine-golden')

const TIME_KEYS = /(^ts$|At$|^ms$|Ms$|^startedAt$|^bootMs$)/
function normalise(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map((v) => normalise(v))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalise(v, k)]))
  if (typeof value === 'number' && TIME_KEYS.test(key)) return 0
  if (typeof value === 'string' && (key === 'id' || key === 'runId') && /^(run|fac|mem)_/.test(value)) return `<${value.split('_')[0]}>`
  return value
}

/** The events with streamed deltas of one step merged into one entry, so the chunking of the fake model does not matter. */
function compact(events: EngineEvent[]): unknown[] {
  const out: EngineEvent[] = []
  for (const e of events) {
    const last = out.at(-1)
    if (e.type === 'step.delta' && last?.type === 'step.delta' && last.path === e.path) out[out.length - 1] = { ...last, text: last.text + e.text }
    else out.push(e)
  }
  return normalise(out) as unknown[]
}

interface Scenario {
  name: string
  f: Factory
  script?: Script
  host?: Partial<EngineHost>
  run?: Parameters<typeof createRun>[2]
  maxRetries?: number
}

const withProject = { context: { projectPath: '/proj', include: [], exclude: [], maxBytes: 60_000, includeTree: true } }
const approve: ApprovalDecision = { action: 'approve' }
const rejectOnce = () => {
  let n = 0
  return async (): Promise<ApprovalDecision> => (n++ === 0 ? { action: 'reject', reason: 'shorter', retry: true } : approve)
}
const body = (id: string, prompt = `${id} {{input}}`): Step => step({ id, prompt })
const container = (kind: 'loop' | 'parallel' | 'for-each', id: string, steps: Step[], extra: Partial<Step> = {}): Step =>
  ({ ...step({ id, prompt: '' }), kind, title: id, steps, ...extra }) as Step

const scenarios: Scenario[] = [
  { name: 'two-steps-and-memory', f: factory([step({ id: 'plan', prompt: 'plan {{input}}', remember: true }), step({ id: 'build', prompt: 'build {{steps.plan.output}} {{memory}}' })]) },
  { name: 'gate-after-reject-then-approve', f: factory([step({ id: 'work', prompt: 'work {{feedback}}', gate: 'after' })]), host: { requestApproval: rejectOnce() } },
  { name: 'gate-before-approve', f: factory([step({ id: 'work', prompt: 'work', gate: 'before' }), body('after')]) },
  { name: 'loop-stops-on-text', f: factory([container('loop', 'fix', [body('try')], { maxIterations: 3, stopWhen: 'DONE' })]), script: (_r, n) => (n >= 2 ? 'DONE' : 'not yet') },
  { name: 'loop-hits-limit', f: factory([container('loop', 'fix', [body('try')], { maxIterations: 2, stopWhen: 'NEVER' })]) },
  { name: 'parallel-group', f: factory([container('parallel', 'group', [body('a'), body('b'), body('c')]), body('merge', 'merge {{previous}}')]) },
  { name: 'condition-skips-a-step', f: factory([body('first'), step({ id: 'second', prompt: 'second', when: { source: 'first', op: 'contains', value: 'NEVER', ...{} } })]) },
  {
    name: 'command-trusted-and-failing',
    f: factory([step({ id: 'cmd', kind: 'command', prompt: '', command: 'run-tests', allowFailure: true }), body('next', 'next {{steps.cmd.output}}')], { trustCommands: true, ...withProject }),
    host: { runCommand: async () => ({ exitCode: 1, output: 'FAIL one\n', timedOut: false }) }
  },
  { name: 'command-asks-first', f: factory([step({ id: 'cmd', kind: 'command', prompt: '', command: 'echo hi' })], { ...withProject }) },
  {
    name: 'retries-a-transient-error',
    f: factory([body('work')]),
    script: (_r, n) => (n === 1 ? new AppError('overloaded', 'overloaded', { retryable: true }) : 'fine')
  },
  { name: 'over-budget', f: factory([body('one'), body('two')], { budget: { maxTokens: 1 } }) },
  {
    name: 'for-each-items',
    f: factory([body('list', 'List them'), container('for-each', 'each', [body('fix', 'fix {{each}}')], { forEach: { source: 'previous', maxItems: 10, concurrency: 2, onItemFail: 'continue' } })]),
    script: (r) => (r.prompt === 'List them' ? '["alpha", "beta", "gamma"]' : `did ${r.prompt}`),
    run: { forEach: { enabled: true, maxItems: 20, maxConcurrency: 3 }, autonomy: autonomousPolicy() }
  }
]

async function record(s: Scenario): Promise<{ run: Run; events: unknown }> {
  const provider = scripted(s.script ?? ((r) => `out(${r.prompt.length})`))
  const { h, events } = host(provider, s.host ?? {})
  const run = await executeRun({ run: createRun(s.f, 'task', s.run), host: h, signal: new AbortController().signal, retryDelayMs: 1, ...(s.maxRetries ? { maxRetries: s.maxRetries } : {}) })
  const outcome = { status: run.status, error: run.error ?? null, usage: run.usage, steps: run.stepRuns.map((r) => `${r.path}:${r.status}`) }
  return { run, events: { outcome, events: compact(events) } }
}

describe('engine golden event streams', () => {
  for (const s of scenarios) {
    it(s.name, async () => {
      const { events } = await record(s)
      const file = resolve(DIR, `${s.name}.json`)
      const text = `${JSON.stringify(events, null, 1)}\n`
      if (process.env.UPDATE_GOLDEN === '1' || !existsSync(file)) {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, text)
      }
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(text))
    })
  }
})
