import { describe, expect, it } from 'vitest'
import type { Factory, Run, RunEvent, StepRun } from '@shared/domain'
import { gatesFromEvents, inferGate, isStaleEvent, pruneLive, reduceRunEvent, totalUsage, type LiveRun } from '../src/renderer/src/lib/runReducer'
import { buildTimeline } from '../src/renderer/src/lib/timeline'

const factory: Factory = {
  id: 'f1',
  name: 'Demo',
  description: '',
  context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true },
  inputHint: '',
  steps: [
    { id: 'plan', title: 'Plan', kind: 'plan', prompt: '', system: '', gate: 'none', remember: false, disabled: false },
    {
      id: 'loop',
      title: 'Polish',
      kind: 'loop',
      prompt: '',
      system: '',
      gate: 'none',
      remember: false,
      disabled: false,
      maxIterations: 2,
      steps: [{ id: 'review', title: 'Review', kind: 'review', prompt: '', system: '', gate: 'none', remember: false, disabled: false }]
    },
    { id: 'docs', title: 'Docs', kind: 'document', prompt: '', system: '', gate: 'none', remember: false, disabled: false }
  ],
  createdAt: 0,
  updatedAt: 0,
  pinned: false
}

const run: Run = {
  id: 'r1',
  factoryId: 'f1',
  factoryName: 'Demo',
  input: 'task',
  status: 'running',
  startedAt: 1000,
  stepRuns: [],
  usage: { inputTokens: 0, outputTokens: 0 },
  factory
}

const step = (patch: Partial<StepRun> & Pick<StepRun, 'path'>): StepRun => ({
  stepId: patch.path.split('/').pop() ?? patch.path,
  title: patch.path,
  kind: 'plan',
  status: 'running',
  output: '',
  ...patch
})

type EventBody = RunEvent extends infer E ? (E extends RunEvent ? Omit<E, 'seq' | 'ts' | 'runId'> : never) : never

let seq = 0
const event = (body: EventBody): RunEvent => ({ seq: ++seq, ts: 2000 + seq, runId: 'r1', ...body }) as RunEvent

function fold(events: RunEvent[]): LiveRun | undefined {
  return events.reduce<LiveRun | undefined>((live, e) => reduceRunEvent(live, e), undefined)
}

describe('reduceRunEvent', () => {
  it('keeps the run when device events arrive and shows the device on the step', () => {
    const device = { kind: 'android' as const, id: 'android:Pixel_8', label: 'Android emulator Pixel_8', bootedByForgeloop: true, reused: false, bootMs: 4200 }
    const live = fold([
      event({ type: 'run.started', run }),
      event({ type: 'step.started', step: step({ path: 'tests', kind: 'command' }) }),
      event({ type: 'device.ready', path: 'tests', device }),
      event({ type: 'device.ready', path: 'unknown-step', device }),
      event({ type: 'step.delta', path: 'tests', text: 'ok' }),
      event({ type: 'device.released', id: device.id, label: device.label, shutDown: true })
    ])
    expect(live).toBeDefined()
    expect(live?.run.stepRuns).toHaveLength(1)
    expect(live?.run.stepRuns[0]).toMatchObject({ output: 'ok', device })
  })

  it('builds a run from started, deltas and finished events', () => {
    const live = fold([
      event({ type: 'run.started', run }),
      event({ type: 'step.started', step: step({ path: 'plan' }) }),
      event({ type: 'step.delta', path: 'plan', text: 'Hello ' }),
      event({ type: 'step.delta', path: 'plan', text: 'world' }),
      event({ type: 'step.finished', step: step({ path: 'plan', status: 'succeeded', output: 'Hello world' }) }),
      event({ type: 'run.finished', status: 'succeeded', usage: { inputTokens: 10, outputTokens: 5 } })
    ])
    expect(live?.run.status).toBe('succeeded')
    expect(live?.run.stepRuns).toHaveLength(1)
    expect(live?.run.stepRuns[0]).toMatchObject({ status: 'succeeded', output: 'Hello world' })
    expect(live?.run.usage).toEqual({ inputTokens: 10, outputTokens: 5 })
    expect(live?.run.finishedAt).toBeDefined()
  })

  it('appends deltas to the step with the matching path only', () => {
    const live = fold([
      event({ type: 'run.started', run }),
      event({ type: 'step.started', step: step({ path: 'plan' }) }),
      event({ type: 'step.started', step: step({ path: 'loop#1/review', iteration: 1 }) }),
      event({ type: 'step.delta', path: 'loop#1/review', text: 'x' })
    ])
    expect(live?.run.stepRuns.map((s) => s.output)).toEqual(['', 'x'])
  })

  it('tracks approval gates and clears them on resolution', () => {
    const waiting = fold([
      event({ type: 'run.started', run }),
      event({ type: 'step.started', step: step({ path: 'plan' }) }),
      event({ type: 'approval.requested', path: 'plan', gate: 'before', step: step({ path: 'plan' }) })
    ])
    expect(waiting?.run.status).toBe('awaiting-approval')
    expect(waiting?.gates).toEqual({ plan: 'before' })
    expect(waiting?.run.stepRuns[0]?.status).toBe('awaiting-approval')

    const resumed = reduceRunEvent(waiting, event({ type: 'approval.resolved', path: 'plan', action: 'approve', edited: false }))
    expect(resumed?.gates).toEqual({})
    expect(resumed?.run.status).toBe('running')
    expect(resumed?.run.stepRuns[0]?.status).toBe('running')
  })

  it('a step that asked questions waits with them, and the answers clear its output for the next round (ADR-0061)', () => {
    const questions = [{ id: 'where', question: 'Where?', options: ['here', 'there'], recommended: 0 }]
    const waiting = fold([
      event({ type: 'run.started', run }),
      event({ type: 'step.started', step: step({ path: 'grill', status: 'running', output: 'asked' }) }),
      event({ type: 'approval.requested', path: 'grill', gate: 'after', step: step({ path: 'grill', output: 'asked', gate: 'after', questions }) })
    ])
    expect(waiting?.run.stepRuns[0]).toMatchObject({ status: 'awaiting-approval', questions })

    const resolved = reduceRunEvent(waiting, event({ type: 'approval.resolved', path: 'grill', action: 'approve', edited: false }))
    expect(resolved?.gates).toEqual({})
    expect(resolved?.run.stepRuns[0]?.questions).toBeUndefined()

    const answered = reduceRunEvent(resolved, event({ type: 'questions.answered', path: 'grill', round: 1, auto: false, answers: [{ question: 'Where?', answer: 'there', recommended: false, other: false }] }))
    expect(answered?.run.stepRuns[0]).toMatchObject({ output: '', questionRounds: 1 })
    expect(answered?.run.stepRuns[0]?.retries).toBeUndefined()
  })

  it('a command request pauses the step, keeps the command, and resumes the step with it gone (ADR-0034)', () => {
    const pendingCommand = { tool: 'Bash', text: 'git push origin main' }
    const waiting = fold([
      event({ type: 'run.started', run }),
      event({ type: 'step.started', step: step({ path: 'plan', status: 'running', output: 'partial' }) }),
      event({ type: 'approval.requested', path: 'plan', gate: 'command', step: step({ path: 'plan', output: 'partial', gate: 'command', pendingCommand }) })
    ])
    expect(waiting?.gates).toEqual({ plan: 'command' })
    expect(waiting?.run.status).toBe('awaiting-approval')
    expect(waiting?.run.stepRuns[0]).toMatchObject({ status: 'awaiting-approval', output: 'partial', pendingCommand })

    const denied = reduceRunEvent(waiting, event({ type: 'approval.resolved', path: 'plan', action: 'reject', edited: false, reason: 'no', command: pendingCommand }))
    expect(denied?.gates).toEqual({})
    expect(denied?.run.status).toBe('running')
    // A refusal tells the tool no and the step carries on: the output stays and nothing is retried.
    expect(denied?.run.stepRuns[0]).toMatchObject({ status: 'running', output: 'partial' })
    expect(denied?.run.stepRuns[0]?.pendingCommand).toBeUndefined()
    expect(denied?.run.stepRuns[0]?.retries).toBeUndefined()
  })

  it('"Reject & retry" re-runs the step: output is dropped, the retry counter rises and the gate closes', () => {
    const waiting = fold([
      event({ type: 'run.started', run }),
      event({ type: 'approval.requested', path: 'plan', gate: 'after', step: step({ path: 'plan', output: 'first draft' }) })
    ])
    expect(waiting?.run.stepRuns[0]).toMatchObject({ status: 'awaiting-approval', output: 'first draft' })
    const retried = reduceRunEvent(waiting, event({ type: 'approval.resolved', path: 'plan', action: 'reject', edited: false, reason: 'too vague', retry: true }))
    expect(retried?.gates).toEqual({})
    expect(retried?.run.status).toBe('running')
    expect(retried?.run.stepRuns[0]).toMatchObject({ status: 'running', output: '', retries: 1 })

    // A second rejection keeps counting; the engine's own step.started then wins.
    const again = reduceRunEvent(
      reduceRunEvent(retried, event({ type: 'approval.requested', path: 'plan', gate: 'after', step: step({ path: 'plan', output: 'second', retries: 1 }) })),
      event({ type: 'approval.resolved', path: 'plan', action: 'reject', edited: false, retry: true })
    )
    expect(again?.run.stepRuns[0]?.retries).toBe(2)
    const restarted = reduceRunEvent(again, event({ type: 'step.started', step: step({ path: 'plan', retries: 2 }) }))
    expect(restarted?.run.stepRuns[0]).toMatchObject({ retries: 2, output: '' })
  })

  it('a plain reject does not touch the retry counter, and git.committed changes nothing', () => {
    const waiting = fold([
      event({ type: 'run.started', run }),
      event({ type: 'approval.requested', path: 'plan', gate: 'after', step: step({ path: 'plan', output: 'draft' }) })
    ])
    const rejected = reduceRunEvent(waiting, event({ type: 'approval.resolved', path: 'plan', action: 'reject', edited: false, reason: 'no' }))
    expect(rejected?.run.stepRuns[0]?.retries).toBeUndefined()
    expect(rejected?.run.stepRuns[0]?.output).toBe('draft')
    const committed = event({ type: 'git.committed', sha: 'abc1234', files: ['a.ts'], message: 'm' })
    expect(reduceRunEvent(rejected, committed)).toBe(rejected)
  })

  it('creates a placeholder for deltas that arrive before their step, and ignores events for unknown runs', () => {
    const live = fold([event({ type: 'run.started', run }), event({ type: 'step.delta', path: 'loop#2/review', text: 'late' })])
    expect(live?.run.stepRuns[0]).toMatchObject({ path: 'loop#2/review', iteration: 2, output: 'late' })
    expect(reduceRunEvent(undefined, event({ type: 'step.delta', path: 'plan', text: 'x' }))).toBeUndefined()
  })
})

describe('isStaleEvent', () => {
  it('accepts deltas that reuse the last persisted seq but rejects replays of persisted events', () => {
    const delta = { seq: 7, ts: 1, runId: 'r1', type: 'step.delta', path: 'plan', text: 'x' } as RunEvent
    const started = { seq: 7, ts: 1, runId: 'r1', type: 'step.started', step: step({ path: 'plan' }) } as RunEvent
    expect(isStaleEvent(delta, 7)).toBe(false)
    expect(isStaleEvent({ ...delta, seq: 6 } as RunEvent, 7)).toBe(true)
    expect(isStaleEvent(started, 7)).toBe(true)
    expect(isStaleEvent({ ...started, seq: 8 } as RunEvent, 7)).toBe(false)
  })
})

describe('gatesFromEvents', () => {
  it('returns only gates that were never resolved or finished', () => {
    const gates = gatesFromEvents([
      event({ type: 'approval.requested', path: 'a', gate: 'before', step: step({ path: 'a' }) }),
      event({ type: 'approval.resolved', path: 'a', action: 'approve', edited: false }),
      event({ type: 'approval.requested', path: 'b', gate: 'after', step: step({ path: 'b' }) })
    ])
    expect(gates).toEqual({ b: 'after' })
  })

  it('knows a command request that is still open', () => {
    const gates = gatesFromEvents([
      event({ type: 'approval.requested', path: 'a', gate: 'command', step: step({ path: 'a', pendingCommand: { tool: 'Bash', text: 'ls' } }) }),
      event({ type: 'approval.requested', path: 'b', gate: 'command', step: step({ path: 'b' }) }),
      event({ type: 'approval.resolved', path: 'b', action: 'approve', edited: false, command: { tool: 'Bash', text: 'ls' } })
    ])
    expect(gates).toEqual({ a: 'command' })
  })
})

describe('inferGate', () => {
  it('reads a pending command request off the step when the audit trail is not there', () => {
    expect(inferGate(step({ path: 'a', pendingCommand: { tool: 'Bash', text: 'ls' }, output: 'text so far' }))).toBe('command')
    expect(inferGate(step({ path: 'a', output: '' }))).toBe('before')
    expect(inferGate(step({ path: 'a', output: 'draft' }))).toBe('after')
  })
})

describe('buildTimeline', () => {
  it('shows pending placeholders and groups loop iterations', () => {
    const live = fold([
      event({ type: 'run.started', run }),
      event({ type: 'step.started', step: step({ path: 'plan', status: 'succeeded' }) }),
      event({ type: 'step.started', step: step({ path: 'loop', kind: 'loop' }) }),
      event({ type: 'step.started', step: step({ path: 'loop#1/review', kind: 'review', iteration: 1 }) }),
      event({ type: 'step.started', step: step({ path: 'loop#2/review', kind: 'review', iteration: 2 }) })
    ])
    const timeline = buildTimeline(live!.run)
    expect(timeline.map((n) => [n.stepRun.path, n.stepRun.status])).toEqual([
      ['plan', 'succeeded'],
      ['loop', 'running'],
      ['docs', 'pending']
    ])
    expect(timeline[1]?.iterations.map((g) => g.iteration)).toEqual([1, 2])
  })
})

describe('totalUsage', () => {
  it('sums step costs while running and leaves cost undefined when no step was priced', () => {
    const priced = fold([
      event({ type: 'run.started', run }),
      event({ type: 'step.finished', step: step({ path: 'plan', usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.25 } }) }),
      event({ type: 'step.finished', step: step({ path: 'docs', usage: { inputTokens: 1, outputTokens: 1 } }) }),
      event({ type: 'step.finished', step: step({ path: 'x', usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.5 } }) })
    ])
    expect(totalUsage(priced!.run)).toEqual({ inputTokens: 3, outputTokens: 3, costUsd: 0.75 })
    const unpriced = fold([event({ type: 'run.started', run }), event({ type: 'step.finished', step: step({ path: 'plan', usage: { inputTokens: 1, outputTokens: 1 } }) })])
    expect(totalUsage(unpriced!.run).costUsd).toBeUndefined()
  })

  it('keeps the engine total (with cost) once it exists', () => {
    const live = fold([event({ type: 'run.started', run }), event({ type: 'run.finished', status: 'succeeded', usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.42 } })])
    expect(totalUsage(live!.run).costUsd).toBe(0.42)
  })

  it('falls back to the sum of step usage while the run is in flight', () => {
    const live = fold([
      event({ type: 'run.started', run }),
      event({ type: 'step.finished', step: step({ path: 'plan', usage: { inputTokens: 4, outputTokens: 6 } }) })
    ])
    expect(totalUsage(live!.run)).toEqual({ inputTokens: 4, outputTokens: 6 })
  })
})

describe('pruneLive', () => {
  const live = (id: string, status: Run['status']): [string, LiveRun] => [id, { run: { ...run, id, status }, gates: {} }]
  const store = (entries: [string, Run['status']][]): Record<string, LiveRun> => Object.fromEntries(entries.map(([id, status]) => live(id, status)))

  it('keeps everything while the finished runs fit', () => {
    const l = store([['a', 'succeeded'], ['b', 'failed'], ['c', 'running']])
    expect(pruneLive(l, new Map(), 2)).toBe(l)
  })

  it('drops the least recently touched finished runs and never an active one', () => {
    const l = store([['old', 'succeeded'], ['mid', 'failed'], ['new', 'succeeded'], ['live', 'running'], ['gate', 'awaiting-approval']])
    const touched = new Map([['old', 1], ['mid', 2], ['new', 3], ['live', 0], ['gate', 0]])
    expect(Object.keys(pruneLive(l, touched, 2)).sort()).toEqual(['gate', 'live', 'mid', 'new'])
    expect(Object.keys(pruneLive(l, touched, 1)).sort()).toEqual(['gate', 'live', 'new'])
  })
})

describe('reduceRunEvent covers every event type', () => {
  const device = { kind: 'android' as const, id: 'android:Pixel_8', label: 'Pixel_8', bootedByForgeloop: true, reused: false, bootMs: 1 }
  const web = { url: 'http://localhost:3000', startedByForgeloop: true, reused: false, readyMs: 1 } as unknown as Extract<RunEvent, { type: 'web.ready' }>['web']
  const finishedStep = step({ path: 'a', status: 'succeeded' })

  /**
   * One sample per event type. A `Record` over `RunEvent['type']`, so a new event type does not compile until it has
   * a sample here, and the loop below then proves the reducer handles it.
   */
  const samples: Record<RunEvent['type'], EventBody> = {
    'run.started': { type: 'run.started', run },
    'run.steer': { type: 'run.steer', state: 'queued', text: 'x' },
    'run.notice': { type: 'run.notice', kind: 'tokens', message: 'm', tokens: 1, elapsedMs: 1 },
    'step.started': { type: 'step.started', step: step({ path: 'a' }) },
    'step.delta': { type: 'step.delta', path: 'a', text: 'x' },
    'step.finished': { type: 'step.finished', step: finishedStep },
    'step.ledger': { type: 'step.ledger', path: 'a', ledger: { items: [{ title: 'One', text: 'One' }, { title: 'Two', text: 'Two' }], done: [0], failedChecks: [], attempts: [1, 0] } },
    'approval.requested': { type: 'approval.requested', path: 'a', gate: 'before', step: step({ path: 'a' }) },
    'condition.judged': { type: 'condition.judged', path: 'a', question: 'q', outcome: 'unsure' },
    'approval.resolved': { type: 'approval.resolved', path: 'a', action: 'approve', edited: false },
    'questions.answered': { type: 'questions.answered', path: 'a', round: 1, auto: false, answers: [] },
    'memory.saved': { type: 'memory.saved', entryId: 'm', path: 'a' },
    'skill.used': { type: 'skill.used', path: 'a', name: 's', source: 'builtin' as never, sha256: 'x', files: 1, truncated: false, trusted: true },
    'device.ready': { type: 'device.ready', path: 'a', device },
    'device.action': { type: 'device.action', path: 'a', action: 'launch', ok: true, ms: 1 },
    'web.ready': { type: 'web.ready', path: 'a', web },
    'device.released': { type: 'device.released', id: 'd', label: 'D', shutDown: true },
    'artifact.applied': { type: 'artifact.applied', file: 'f', bytes: 1 },
    'artifact.refused': { type: 'artifact.refused', file: 'f', reason: 'unclosed' },
    'git.committed': { type: 'git.committed', sha: 's', files: [], message: 'm' },
    'git.pushed': { type: 'git.pushed', remote: 'origin', branch: 'b', repo: 'o/r', sha: 's' },
    'workspace.created': { type: 'workspace.created', mode: 'branch', path: 'p', branch: 'b' },
    'pr.opened': { type: 'pr.opened', repo: 'o/r', number: 1, url: 'u', head: 'h', base: 'b', draft: false, existing: false, path: 'a' },
    'ci.watch.added': { type: 'ci.watch.added', repo: 'o/r', number: 1, autoFix: false, path: 'a' },
    'integration.published': { type: 'integration.published', destination: 'github', bytes: 1, path: 'a' },
    'step.thought': { type: 'step.thought', path: 'a', text: 't' },
    'step.plan': { type: 'step.plan', path: 'a', entries: [] },
    'step.tool': { type: 'step.tool', path: 'a', call: { id: 'c', title: 'T' } },
    'step.follow-ups': { type: 'step.follow-ups', path: 'a', items: [{ id: 'fu1', title: 'T', detail: '' }] },
    'follow-up.started': { type: 'follow-up.started', followUpId: 'fu1', startedRunId: 'r2' },
    'follow-up.dismissed': { type: 'follow-up.dismissed', followUpId: 'fu1' },
    'policy.decision': { type: 'policy.decision', path: 'a', request: 'r', verdict: 'allow', ruleId: 'x' },
    'verification.planned': { type: 'verification.planned', categories: ['baseline', 'security'], sources: { baseline: ['always'], security: ['rules'] } },
    'verification.round': { type: 'verification.round', path: 'a', round: 1, results: [{ category: 'baseline', verdict: 'pass', findings: [] }] },
    'run.finished': { type: 'run.finished', status: 'succeeded', usage: { inputTokens: 0, outputTokens: 0 } }
  }

  const start: LiveRun = { run: { ...run, stepRuns: [step({ path: 'a' })] }, gates: {} }

  it.each(Object.keys(samples) as RunEvent['type'][])('%s gives back a run', (type) => {
    expect(reduceRunEvent(start, event(samples[type]))).toBeDefined()
  })

  it.each(['step.thought', 'condition.judged', 'policy.decision'] as const)('%s leaves the run exactly as it was', (type) => {
    expect(reduceRunEvent(start, event(samples[type]))).toBe(start)
  })
})
