import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CHECKS_PENDING_LIMIT_MS, createLifecycle } from '@core/editions/autopilot/lifecycle'
import { createHolds, type Holds } from '@autopilot/shared/shared-cause'
import { createPromotionCheck } from '@core/editions/autopilot/promotion-check'
import { createScheduler } from '@core/editions/autopilot/scheduler'
import { EditionStore } from '@core/editions/autopilot/store'
import type { BasePort, JudgePort, ManagerPort, PrerequisitePort, PullRequestPort, QuotaPort, RunPort, SourceTask, StartTaskInput, TaskSourcePort } from '@core/editions/autopilot/ports'
import type { Evidence } from '@autopilot/shared/evidence'
import { defaultProjectConfig, type EditionProjectConfig, type TaskRow } from '@autopilot/shared/types'
import { WRONG_BASE_ERROR } from '@shared/base-check'

let dir: string
let store: EditionStore
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'edition-orch-'))
  store = new EditionStore(join(dir, 'edition.json'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const config = (over: Partial<EditionProjectConfig> = {}): EditionProjectConfig => ({
  ...defaultProjectConfig(),
  enabled: true,
  requireEvidence: false,
  readyStates: ['Ready'],
  stateMap: { taken: 'In progress', 'pr-opened': 'In review', 'merged-integration': 'Testing', promoted: 'Done', blocked: 'Blocked' },
  integrationBranch: 'develop',
  maxActiveTasks: null,
  ...over
})

const task = (id: string): SourceTask => ({ id, ref: { source: 'linear', id }, title: `Task ${id}`, url: 'https://linear.app/x', text: 'do it' })

function fakeSource(ready: SourceTask[], states: Record<string, string> = {}) {
  const calls: string[] = []
  const bodies: string[] = []
  const port: TaskSourcePort = {
    listReady: async () => ready,
    currentState: async (t) => states[t.id] ?? 'Ready',
    moveTo: async (t, s) => {
      calls.push(`move ${t.id} -> ${s}`)
      states[t.id] = s
    },
    comment: async (t, b) => (bodies.push(b), void calls.push(`comment ${t.id}: ${b.split('\n')[0]}`)),
    createFollowUp: async (t, title) => (calls.push(`followup ${t.id}: ${title}`), `https://linear.app/new/${title.length}`)
  }
  return { port, calls, states, bodies }
}

const judge = (sizes: Record<string, 'S' | 'M' | 'L' | 'XL'>, topics: Record<string, 'clear' | 'pending' | 'unsure'> = {}): JudgePort => ({
  sizeOf: async (t) => sizes[t.id] ?? 'M',
  topics: async (texts) => Object.fromEntries(texts.map((t) => [t.id, topics[t.id] ?? 'clear']))
})

const quota = (remaining: number | null, used = 0): QuotaPort & { set(n: number): void } => {
  let u = used
  return { remaining: async () => remaining, resetAt: async () => 1_000, used: async () => u, set: (n) => (u = n) }
}

function fakeRuns() {
  const started: string[] = []
  const attempts: (number | undefined)[] = []
  const cancelled: string[] = []
  const resumed: string[] = []
  const steered: [string, string][] = []
  /** What a person wrote, as each new run got it. */
  const told: (string[] | undefined)[] = []
  /** What `status` says about a run, `running` unless a test says otherwise. */
  const statuses: Record<string, Awaited<ReturnType<RunPort['status']>>> = {}
  const refuse: { resume?: string } = {}
  const warn: { text?: string } = {}
  const port: RunPort = {
    start: async (i) => (started.push(i.task.id), attempts.push(i.attempt), told.push(i.messages), { runId: `run-${i.task.id}` }),
    resume: async (id, message) => {
      if (refuse.resume) throw new Error(refuse.resume)
      resumed.push(id)
      if (message) steered.push([id, message])
      return { runId: `${id}-again`, from: 'verify, round 5', ...(warn.text ? { warning: warn.text } : {}) }
    },
    steer: async (id, message) => void steered.push([id, message]),
    cancel: async (id) => void cancelled.push(id),
    status: async (id) => statuses[id] ?? 'running'
  }
  return { port, started, attempts, cancelled, resumed, statuses, refuse, warn, steered, told }
}

describe('scheduler', () => {
  it('starts what fits, defers the rest as queued, and moves started tasks to the mapped state', async () => {
    await store.setConfig('p1', config())
    const src = fakeSource([task('A-1'), task('A-2'), task('A-3')])
    const runs = fakeRuns()
    const failures: string[] = []
    const scheduler = createScheduler({ store, source: () => src.port, judge: judge({ 'A-1': 'L', 'A-2': 'XL', 'A-3': 'S' }), quota: quota(0.5), runs: runs.port, paused: () => false, onStartFailure: async (_r, why) => void failures.push(why) })
    const result = await scheduler.evaluate()
    // 0.5 left, 0.2 reserved: L (0.25) fits, XL (0.46) does not, S (0.05) fits behind it.
    expect(runs.started).toEqual(['A-1', 'A-3'])
    expect(result).toMatchObject({ fits: 2, of: 3, remaining: 0.5 })
    expect(result.deferred).toEqual([{ projectId: 'p1', taskId: 'A-2', reason: 'does-not-fit' }])
    const rows = await store.tasks('p1')
    expect(rows.find((r) => r.taskId === 'A-2')?.phase).toBe('queued')
    expect(rows.find((r) => r.taskId === 'A-1')).toMatchObject({ phase: 'working', runId: 'run-A-1', agentState: 'In progress', size: 'L' })
    expect(src.states['A-1']).toBe('In progress')
    expect(failures).toEqual([])
  })
  it('cleans a hostile title and cuts a long one, so one odd task never stops the others', async () => {
    await store.setConfig('p1', config())
    const odd = { ...task('A-1'), title: `${'T'.repeat(250)}\u0007\u202e` }
    const nul = { ...task('A-2'), title: 'Add\u0000 greeting\u200b' }
    const src = fakeSource([odd, nul, task('A-3')])
    const runs = fakeRuns()
    const scheduler = createScheduler({ store, source: () => src.port, judge: judge({}), quota: quota(1), runs: runs.port, paused: () => false, onStartFailure: async () => undefined })
    await scheduler.evaluate()
    expect(runs.started).toEqual(['A-1', 'A-2', 'A-3'])
    const rows = await store.tasks('p1')
    expect(rows.find((r) => r.taskId === 'A-1')?.title.length).toBeLessThanOrEqual(200)
    expect(rows.find((r) => r.taskId === 'A-2')?.title).toBe('Add greeting')
  })
  it('blocks a task that can never fit a whole window, saying to split it', async () => {
    await store.setConfig('p1', config())
    await store.setHistory({ XL: [0.9, 0.9, 0.9] })
    const src = fakeSource([task('A-1'), task('A-2')])
    const runs = fakeRuns()
    const scheduler = createScheduler({ store, source: () => src.port, judge: judge({ 'A-1': 'XL', 'A-2': 'S' }), quota: quota(1), runs: runs.port, paused: () => false, onStartFailure: async () => undefined })
    const result = await scheduler.evaluate()
    expect(runs.started).toEqual(['A-2'])
    expect(result.deferred).toEqual([{ projectId: 'p1', taskId: 'A-1', reason: 'too-big' }])
    expect(((await store.tasks('p1')).find((r) => r.taskId === 'A-1') as TaskRow)).toMatchObject({ phase: 'blocked' })
  })
  it('says how many ready tasks wait for a slot, and that an unknown window holds nothing back', async () => {
    await store.setConfig('p1', config({ maxActiveTasks: 1 }))
    const src = fakeSource([task('A-1'), task('A-2'), task('A-3')])
    const runs = fakeRuns()
    const scheduler = createScheduler({ store, source: () => src.port, judge: judge({}), quota: quota(null), runs: runs.port, paused: () => false, onStartFailure: async () => undefined })
    const result = await scheduler.evaluate()
    expect(result.notes.join(' ')).toMatch(/2 ready tasks wait for a free slot/)
    expect(result.notes.join(' ')).toMatch(/allowance window is unknown/)
  })
  it('blocks a task that asks only for a concept before any run starts, and goes ahead after the answer', async () => {
    await store.setConfig('p1', config())
    const concept = { ...task('A-1'), text: '### Objetivo\nDefinir uma interface.\n### Escopo (apenas conceptual)\n- pesquisa' }
    const src = fakeSource([concept, task('A-2')])
    const runs = fakeRuns()
    const asked: string[] = []
    const scheduler = createScheduler({ store, source: () => src.port, judge: judge({}), quota: quota(null), runs: runs.port, paused: () => false, onStartFailure: async () => undefined, onNeedsAnswer: async (r, why) => void asked.push(`${r.taskId}: ${why}`) })
    const first = await scheduler.evaluate()
    expect(runs.started).toEqual(['A-2'])
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatch(/^A-1: Needs your answer: the task says "apenas conceptual"/)
    expect(first.notes.join(' ')).toMatch(/A-1/)
    expect((await store.tasks('p1')).find((r) => r.taskId === 'A-1')?.scopeAsked).toBe(true)
    // The person pressed Resume (the lifecycle puts the task back in the queue): it is not asked again.
    await store.upsertTask({ projectId: 'p1', taskId: 'A-1', title: concept.title, phase: 'queued' })
    await scheduler.evaluate()
    expect(runs.started).toEqual(['A-2', 'A-1'])
    expect(asked).toHaveLength(1)
  })
  it('does nothing when paused, and never starts a task the window cannot hold', async () => {
    await store.setConfig('p1', config())
    const src = fakeSource([task('A-1')])
    const runs = fakeRuns()
    const mk = (paused: boolean, remaining: number | null) => createScheduler({ store, source: () => src.port, judge: judge({}), quota: quota(remaining), runs: runs.port, paused: () => paused, onStartFailure: async () => undefined })
    expect((await mk(true, 1).evaluate()).notes[0]).toMatch(/paused/)
    expect((await mk(false, 0.2).evaluate()).started).toEqual([])
    expect(runs.started).toEqual([])
    // Later, with room, the queued row is picked up again.
    expect((await mk(false, 1).evaluate()).started).toHaveLength(1)
  })
  it('respects the slot limit per project and never takes a task twice', async () => {
    await store.setConfig('p1', config({ maxActiveTasks: 1 }))
    const src = fakeSource([task('A-1'), task('A-2')])
    const runs = fakeRuns()
    const scheduler = createScheduler({ store, source: () => src.port, judge: judge({}), quota: quota(null), runs: runs.port, paused: () => false, onStartFailure: async () => undefined })
    await scheduler.evaluate()
    await scheduler.evaluate()
    expect(runs.started).toEqual(['A-1'])
  })
  it('keeps going when a tracker gives a title longer than a row can hold', async () => {
    await store.setConfig('p1', config())
    const long = { ...task('A-1'), title: 'x'.repeat(300) }
    const runs = fakeRuns()
    const scheduler = createScheduler({ store, source: () => fakeSource([long, task('A-2')]).port, judge: judge({}), quota: quota(null), runs: runs.port, paused: () => false, onStartFailure: async () => undefined })
    await scheduler.evaluate()
    expect(runs.started).toEqual(['A-1', 'A-2'])
    expect((await store.tasks('p1')).find((r) => r.taskId === 'A-1')?.title).toHaveLength(200)
  })
  it('shares the window across projects, one after the other', async () => {
    await store.setConfig('p1', config())
    await store.setConfig('p2', config())
    const runs = fakeRuns()
    const scheduler = createScheduler({ store, source: (id) => fakeSource(id === 'p1' ? [task('A-1'), task('A-2')] : [task('B-1')]).port, judge: judge({ 'A-1': 'M', 'A-2': 'M', 'B-1': 'M' }), quota: quota(0.5), runs: runs.port, paused: () => false, onStartFailure: async () => undefined })
    await scheduler.evaluate()
    expect(runs.started).toEqual(['A-1', 'B-1'])
  })
  it('hands a start failure to the lifecycle with the reason', async () => {
    await store.setConfig('p1', config())
    const failures: string[] = []
    const scheduler = createScheduler({ store, source: () => fakeSource([task('A-1')]).port, judge: judge({}), quota: quota(null), runs: { start: async () => { throw new Error('Missing environment keys: A.') }, steer: async () => undefined, resume: async () => { throw new Error('not used') }, cancel: async () => undefined, status: async () => 'unknown' }, paused: () => false, onStartFailure: async (_r, why) => void failures.push(why) })
    await scheduler.evaluate()
    expect(failures).toEqual(['Missing environment keys: A.'])
  })
  it('a source that fails does not stop the others', async () => {
    await store.setConfig('p1', config())
    await store.setConfig('p2', config())
    const runs = fakeRuns()
    const scheduler = createScheduler({ store, source: (id) => (id === 'p1' ? { ...fakeSource([]).port, listReady: async () => { throw new Error('Linear is down') } } : fakeSource([task('B-1')]).port), judge: judge({}), quota: quota(null), runs: runs.port, paused: () => false, onStartFailure: async () => undefined })
    const result = await scheduler.evaluate()
    expect(result.notes.join(' ')).toMatch(/Linear is down/)
    expect(runs.started).toEqual(['B-1'])
  })
})

function lifecycleHarness(opts: { prerequisites?: PrerequisitePort; base?: BasePort; manager?: ManagerPort; explain?: (runId: string) => Promise<string | undefined>; states?: Record<string, string>; pr?: Partial<PullRequestPort>; q?: ReturnType<typeof quota>; topics?: Record<string, 'clear' | 'pending' | 'unsure'>; holds?: Holds } = {}) {
  const src = fakeSource([], opts.states ?? { 'A-1': 'In progress' })
  const runs = fakeRuns()
  const q = opts.q ?? quota(1)
  const log: string[] = []
  const pr: PullRequestPort = {
    state: async () => ({ state: 'open', checks: 'success' }),
    reviewState: async () => ({ baseBranch: 'develop', headSha: 'a'.repeat(40), draft: false, mergeable: 'clean', humanApproved: true, changesRequested: false, threads: [], texts: [] }),
    requestReviewers: async () => void log.push('reviewers'),
    merge: async () => (log.push('merge'), { merged: true }),
    markDraft: async () => void log.push('draft'),
    markReady: async () => void log.push('ready'),
    baseLanded: async () => false,
    retarget: async () => void log.push('retarget'),
    startFix: async () => (log.push('fix'), { runId: 'fix-1' }),
    updateBranch: async () => (log.push('update-branch'), { result: 'merged' as const }),
    startMergeCheck: async () => (log.push('merge-check'), { runId: 'fix-m1' }),
    nextReviewFix: async () => undefined,
    startReviewFix: async () => (log.push('review-fix'), { runId: 'fix-r1' }),
    ...opts.pr
  }
  let terminal = 0
  const lifecycle = createLifecycle({
    store, source: () => src.port, pr, judge: judge({}, opts.topics), quota: q, runs: runs.port,
    worktrees: { remove: async (r) => void log.push(`rm ${r.taskId}`) },
    ...(opts.holds ? { holds: opts.holds } : {}),
    ...(opts.manager ? { manager: opts.manager } : {}),
    ...(opts.base ? { base: opts.base } : {}),
    ...(opts.prerequisites ? { prerequisites: opts.prerequisites } : {}),
    ...(opts.explain ? { explain: opts.explain } : {}),
    followUps: async () => [{ title: 'Add a test', detail: 'for x', reason: 'out of scope' }],
    afterTerminal: () => void terminal++,
    now: () => 10_000_000
  })
  return { lifecycle, src, runs, log, q, terminal: () => terminal }
}

async function seedWorking(extra: Partial<TaskRow> = {}) {
  await store.setConfig('p1', config())
  return store.upsertTask({ projectId: 'p1', taskId: 'A-1', title: 'Task A-1', ref: { source: 'linear', id: 'A-1' }, phase: 'working', size: 'M', runId: 'run-A-1', agentState: 'In progress', usedAtStart: 0.1, ...extra })
}

describe('lifecycle', () => {
  it('opens a pull request: records it, comments with the link and moves the task to review', async () => {
    const h = lifecycleHarness()
    await seedWorking()
    await h.lifecycle.onPullRequestOpened('run-A-1', { repo: 'acme/api', number: 5, url: 'https://github.com/acme/api/pull/5' })
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row).toMatchObject({ phase: 'waiting-checks', pullRequest: { repo: 'acme/api', number: 5 }, agentState: 'In review' })
    expect(h.src.calls.some((c) => c.includes('comment A-1: Opened a pull request'))).toBe(true)
  })
  it('never merges a pull request held for a person, also after a fix run recorded clean evidence (ADR-0176)', async () => {
    const h = lifecycleHarness()
    await seedWorking()
    await h.lifecycle.onPullRequestOpened('run-A-1', { repo: 'acme/api', number: 5, url: 'https://github.com/acme/api/pull/5' }, ['acceptance'])
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row.needsPerson).toEqual(['acceptance'])
    // What a fix run leaves: it has no task coverage, so its record on the new commit says nothing failed.
    await store.upsertTask({ ...row, evidence: [{ sha: 'a'.repeat(40), at: 2, source: 'fix', passed: ['baseline'], failed: [], warnings: [], paths: ['src/a.ts'], risk: 'low', riskReasons: [] }] })
    await h.lifecycle.reconcile()
    expect(h.log).not.toContain('merge')
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'waiting-review', needsPerson: ['acceptance'], reason: expect.stringMatching(/waits for you to decide/) })
    // A task that starts again and opens another pull request with nothing open is no longer held.
    await h.lifecycle.onPullRequestOpened('run-A-1', { repo: 'acme/api', number: 6, url: 'https://github.com/acme/api/pull/6' })
    await h.lifecycle.reconcile()
    expect(h.log).toContain('merge')
  })
  it('finishes a held task once the person merges its pull request on the host (ADR-0176)', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'In review' }, pr: { state: async () => ({ state: 'merged', checks: 'success' }) } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-review', agentState: 'In review', needsPerson: ['acceptance'] })
    await h.lifecycle.reconcile()
    expect(h.log).not.toContain('merge')
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'merged', agentState: 'Testing', worktreeRemoved: true })
  })
  it('follows the whole path to a merge into the integration branch, then writes back and cleans up', async () => {
    const h = lifecycleHarness({ q: quota(1, 0.22) })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks', agentState: 'In review' })
    h.src.states['A-1'] = 'In review'
    await h.lifecycle.reconcile()
    expect(h.log).toEqual(['reviewers', 'merge', 'rm A-1'])
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row).toMatchObject({ phase: 'merged', agentState: 'Testing', worktreeRemoved: true })
    expect(row.spent).toBeCloseTo(0.12)
    expect((await store.history()).M).toEqual([row.spent])
    expect(h.terminal()).toBe(1)
  })
  const conflicting = async () => ({ baseBranch: 'develop', headSha: 'a'.repeat(40), draft: false, mergeable: 'conflicting' as const, humanApproved: true, changesRequested: false, threads: [], texts: [] })
  it('merges the integration branch into a conflicting pull request and checks the change again, as one attempt', async () => {
    const h = lifecycleHarness({ pr: { reviewState: conflicting } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks' })
    await h.lifecycle.reconcile()
    expect(h.log).toContain('update-branch')
    expect(h.log).toContain('merge-check')
    expect(h.log).not.toContain('merge')
    expect(((await store.tasks('p1'))[0] as TaskRow)).toMatchObject({ phase: 'waiting-checks', fixKind: 'merge', fixAttempts: 1, fixRunId: 'fix-m1' })
  })
  it('blocks, naming the files, when the merge itself conflicts; and never starts a check', async () => {
    const h = lifecycleHarness({ pr: { reviewState: conflicting, updateBranch: async () => ({ result: 'conflict' as const, files: ['src/a.ts'] }) } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks' })
    await h.lifecycle.reconcile()
    expect(h.log).not.toContain('merge-check')
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row.phase).toBe('blocked')
    expect(row.reason).toMatch(/src\/a\.ts/)
  })
  it('a pull request waits for an older one that changes the same files', async () => {
    const mk = (taskId: string, at: number, number: number): Partial<TaskRow> => ({ taskId, pullRequest: { repo: 'acme/api', number }, phase: 'waiting-review', evidence: [{ sha: 'a'.repeat(40), at, source: 'work', passed: ['baseline'], failed: [], warnings: [], paths: ['src/shared.ts'], risk: 'low', riskReasons: [] }] })
    // The older one is not approved yet, so it stays open; the newer one is approved and still waits.
    const h = lifecycleHarness({ pr: { reviewState: async (_repo: string, number: number) => ({ baseBranch: 'develop', headSha: 'a'.repeat(40), draft: false, mergeable: 'clean' as const, humanApproved: number === 5, changesRequested: false, threads: [], texts: [] }) } })
    await seedWorking(mk('OLD-1', 1, 4))
    await seedWorking(mk('NEW-1', 2, 5))
    await h.lifecycle.reconcile()
    const rows = await store.tasks('p1')
    expect(rows.find((r) => r.taskId === 'NEW-1')?.reason).toMatch(/waits for OLD-1/)
  })
  it('does not merge without a human approval, and says why', async () => {
    const h = lifecycleHarness({ pr: { reviewState: async () => ({ baseBranch: 'develop', headSha: 'a'.repeat(40), draft: false, mergeable: 'clean', humanApproved: false, changesRequested: false, threads: [], texts: [] }) } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks' })
    await h.lifecycle.reconcile()
    expect(h.log).not.toContain('merge')
    expect(((await store.tasks('p1'))[0] as TaskRow)).toMatchObject({ phase: 'waiting-review' })
    expect(((await store.tasks('p1'))[0] as TaskRow).reason).toMatch(/approved/)
  })
  it('asks TypeSafe about comments only when nothing else stands in the way, and a doubtful one stops the merge', async () => {
    let asked = 0
    const review = (humanApproved: boolean) => async () => ({ baseBranch: 'develop', headSha: 'a'.repeat(40), draft: false, mergeable: 'clean' as const, humanApproved, changesRequested: false, threads: [{ id: 't', resolved: true }], texts: [{ id: 'c1', text: 'please also rename x' }] })
    const h1 = lifecycleHarness({ pr: { reviewState: review(false) } })
    h1.lifecycle // eslint-disable-line @typescript-eslint/no-unused-expressions
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks' })
    await h1.lifecycle.reconcile()
    expect(asked).toBe(0)
    const h2 = lifecycleHarness({ pr: { reviewState: review(true) }, topics: { c1: 'pending' } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks', reviewersRequested: true })
    await h2.lifecycle.reconcile()
    expect(h2.log).not.toContain('merge')
    expect(((await store.tasks('p1'))[0] as TaskRow).reason).toMatch(/may still ask/)
  })
  it('never merges into a production branch even if everything else is green', async () => {
    const h = lifecycleHarness({ pr: { reviewState: async () => ({ baseBranch: 'main', headSha: 'a'.repeat(40), draft: false, mergeable: 'clean', humanApproved: true, changesRequested: false, threads: [], texts: [] }) } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks' })
    await h.lifecycle.reconcile()
    expect(h.log).not.toContain('merge')
    expect(((await store.tasks('p1'))[0] as TaskRow).reason).toMatch(/production/)
  })
  it('fixes failing checks up to the limit, then blocks with a draft pull request and a comment', async () => {
    const h = lifecycleHarness({ pr: { state: async () => ({ state: 'open', checks: 'failure' }) } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks', fixAttempts: 1 })
    await store.setConfig('p1', config({ maxFixAttempts: 2 }))
    await h.lifecycle.reconcile()
    expect(h.log).toEqual(['fix'])
    expect(((await store.tasks('p1'))[0] as TaskRow)).toMatchObject({ fixAttempts: 2, fixRunId: 'fix-1' })
    h.runs.port.status = async () => 'succeeded'
    await h.lifecycle.reconcile()
    expect(h.log).toContain('draft')
    expect(((await store.tasks('p1'))[0] as TaskRow)).toMatchObject({ phase: 'blocked', blockedAt: 10_000_000 })
    expect(h.src.calls.some((c) => c.startsWith('comment A-1: Blocked: Checks were still failing'))).toBe(true)
    expect(h.src.states['A-1']).toBe('Blocked')
  })
  it('blocks a task whose fix cannot start three times in a row, and a start that works resets the count', async () => {
    let fail = true
    const h = lifecycleHarness({ pr: { state: async () => ({ state: 'open', checks: 'failure', failing: ['lint'] }), startFix: async () => { if (fail) throw new Error('Automatic fixing is switched off.'); return { runId: 'fix-9' } } } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks' })
    await h.lifecycle.reconcile()
    await h.lifecycle.reconcile()
    expect(((await store.tasks('p1'))[0] as TaskRow)).toMatchObject({ phase: 'waiting-checks', fixStartErrors: 2 })
    fail = false
    await h.lifecycle.reconcile()
    expect(((await store.tasks('p1'))[0] as TaskRow)).toMatchObject({ fixStartErrors: 0, fixRunId: 'fix-9' })
    fail = true
    h.runs.port.status = async () => 'succeeded'
    for (let n = 0; n < 3; n++) await h.lifecycle.reconcile()
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row.phase).toBe('blocked')
    expect(row.reason).toMatch(/^Could not start a fix: Automatic fixing is switched off/)
    expect(h.log).toContain('draft')
  })
  it('blocks at once when a fix run failed and the pull request still has the same commit', async () => {
    const sha = 'b'.repeat(40)
    const h = lifecycleHarness({ pr: { state: async () => ({ state: 'open', checks: 'failure', headSha: sha }) } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks', fixAttempts: 1, fixRunId: 'fix-1', fixHeadSha: sha })
    h.runs.port.status = async () => 'failed'
    await h.lifecycle.reconcile()
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row.phase).toBe('blocked')
    expect(row.reason).toMatch(/fix run failed without changing the pull request/)
    expect(h.log).not.toContain('fix')
  })
  it('remembers the commit a fix started from, and keeps going when the fix did change the pull request', async () => {
    let head = 'b'.repeat(40)
    const h = lifecycleHarness({ pr: { state: async () => ({ state: 'open', checks: 'failure', headSha: head }) } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks' })
    await h.lifecycle.reconcile()
    expect(((await store.tasks('p1'))[0] as TaskRow)).toMatchObject({ fixHeadSha: 'b'.repeat(40), fixRunId: 'fix-1' })
    head = 'c'.repeat(40)
    h.runs.port.status = async () => 'failed'
    await h.lifecycle.reconcile()
    expect(((await store.tasks('p1'))[0] as TaskRow).phase).not.toBe('blocked')
    expect(h.log.filter((l) => l === 'fix')).toHaveLength(2)
  })
  it('starts one fix run for a review that asks for work, counts it as an attempt, and never starts two for the same review', async () => {
    const asked = { id: 'rev-1', comments: 2, report: 'r', replyTo: 77 }
    let next: typeof asked | undefined = asked
    const seen: string[][] = []
    const h = lifecycleHarness({ pr: { nextReviewFix: async (_r, _n, handled) => (seen.push([...handled]), next && !handled.includes(next.id) ? next : undefined) } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks' })
    await h.lifecycle.reconcile()
    expect(h.log).toContain('review-fix')
    expect(((await store.tasks('p1'))[0] as TaskRow)).toMatchObject({ fixAttempts: 1, fixRunId: 'fix-r1', handledReviews: ['rev-1'], fixReview: { id: 'rev-1', comments: 2, replyTo: 77 } })
    h.runs.port.status = async () => 'succeeded'
    await h.lifecycle.reconcile()
    expect(h.log.filter((l) => l === 'review-fix')).toHaveLength(1)
    expect(seen[1]).toEqual(['rev-1'])
    next = undefined
  })
  it('does not judge or merge while a fix for a review is still running, and blocks when the attempts are used up', async () => {
    const h = lifecycleHarness({ pr: { nextReviewFix: async () => ({ id: 'rev-2', comments: 1, report: 'r' }) } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks', fixRunId: 'fix-r0', fixAttempts: 1 })
    h.runs.port.status = async () => 'running'
    await h.lifecycle.reconcile()
    expect(h.log).not.toContain('merge')
    expect(h.log).not.toContain('review-fix')
    h.runs.port.status = async () => 'succeeded'
    await store.setConfig('p1', config({ maxFixAttempts: 1 }))
    await h.lifecycle.reconcile()
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row).toMatchObject({ phase: 'blocked' })
    expect(row.reason).toMatch(/Review comments still ask for changes after 1 fix attempts/)
  })
  describe('a solo project (ADR-0112)', () => {
    const unapproved = async () => ({ baseBranch: 'develop', headSha: 'a'.repeat(40), draft: false, mergeable: 'clean' as const, humanApproved: false, changesRequested: false, threads: [], texts: [] })
    const proof: Evidence = { sha: 'a'.repeat(40), at: 1, source: 'work', passed: ['baseline'], failed: [], warnings: [], paths: ['src/a.ts'], risk: 'low', riskReasons: [] }
    const seedSolo = async (over: Partial<EditionProjectConfig> = {}, extra: Partial<TaskRow> = {}) => {
      await store.setConfig('p1', config({ mergeWithoutApproval: true, ...over }))
      return store.upsertTask({ projectId: 'p1', taskId: 'A-1', title: 'Task A-1', ref: { source: 'linear', id: 'A-1' }, phase: 'waiting-checks', size: 'M', runId: 'run-A-1', agentState: 'In review', pullRequest: { repo: 'acme/api', number: 5 }, evidence: [proof], ...extra })
    }
    it('merges after green checks with no approval', async () => {
      const h = lifecycleHarness({ pr: { reviewState: unapproved } })
      await seedSolo()
      h.src.states['A-1'] = 'In review'
      await h.lifecycle.reconcile()
      expect(h.log).toContain('merge')
      expect(((await store.tasks('p1'))[0] as TaskRow)).toMatchObject({ phase: 'merged' })
    })
    it('waits, saying why, when there is no record of the checks on the latest commit', async () => {
      const h = lifecycleHarness({ pr: { reviewState: unapproved } })
      await seedSolo({}, { evidence: undefined })
      await h.lifecycle.reconcile()
      const row = (await store.tasks('p1'))[0] as TaskRow
      expect(h.log).not.toContain('merge')
      expect(row.phase).toBe('waiting-review')
      expect(row.reason).toMatch(/no record of the checks/)
    })
    it('says what it would do and merges nothing when the project only runs a trial (ADR-0165)', async () => {
      const h = lifecycleHarness({ pr: { reviewState: unapproved } })
      await seedSolo({ mergeTrial: true })
      await h.lifecycle.reconcile()
      expect(h.log).not.toContain('merge')
      const row = (await store.tasks('p1'))[0] as TaskRow
      expect(row.phase).toBe('waiting-review')
      expect(row.reason).toMatch(/^Trial: the gate would merge/)
    })
    it('a trial still waits, saying why, when the gate says no', async () => {
      const h = lifecycleHarness({ pr: { reviewState: unapproved } })
      await seedSolo({ mergeTrial: true, mergeWithoutApproval: false })
      await h.lifecycle.reconcile()
      expect(h.log).not.toContain('merge')
      expect(((await store.tasks('p1'))[0] as TaskRow).reason).toMatch(/No person has approved/)
    })
    it('without the switch the same pull request waits for an approval', async () => {
      const h = lifecycleHarness({ pr: { reviewState: unapproved } })
      await seedSolo({ mergeWithoutApproval: false })
      await h.lifecycle.reconcile()
      expect(h.log).not.toContain('merge')
      expect(((await store.tasks('p1'))[0] as TaskRow).reason).toMatch(/No person has approved/)
    })
    it('says in words when GitHub refuses the merge, and keeps the task waiting instead of blocking it', async () => {
      const h = lifecycleHarness({ pr: { reviewState: unapproved, merge: async () => { throw new Error('Base branch policy prohibits the merge.') } } })
      await seedSolo()
      await h.lifecycle.reconcile()
      const row = (await store.tasks('p1'))[0] as TaskRow
      expect(row.phase).toBe('waiting-review')
      expect(row.reason).toMatch(/GitHub did not merge it: Base branch policy prohibits the merge\./)
      expect(row.reason).toMatch(/switch that rule off/)
      const h2 = lifecycleHarness({ pr: { reviewState: unapproved, merge: async () => ({ merged: false }) } })
      await seedSolo()
      await h2.lifecycle.reconcile()
      expect(((await store.tasks('p1'))[0] as TaskRow).reason).toMatch(/GitHub did not merge it\. If the branch "develop"/)
    })
  })
  it('records the merge commit, not the head commit that was squashed', async () => {
    const h = lifecycleHarness({ pr: { merge: async () => ({ merged: true, sha: 'd'.repeat(40) }) } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks' })
    await h.lifecycle.reconcile()
    expect(((await store.tasks('p1'))[0] as TaskRow)).toMatchObject({ phase: 'merged', mergedSha: 'd'.repeat(40) })
  })
  it('puts the why next to the engine line in the reason of a task whose run failed', async () => {
    const h = lifecycleHarness({ explain: async () => '4 rounds had something failing (UI review). The fix steps only wrote documentation (docs/a.md, about 78 KB), so this looks like a concept task checked like code.' })
    await seedWorking()
    await h.lifecycle.onRunFinished('run-A-1', 'failed', 'Verification did not pass: UI review, Design still failing after 19 rounds.')
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row.phase).toBe('blocked')
    expect(row.reason).toMatch(/^Verification did not pass: UI review, Design still failing after 19 rounds\. Why: 4 rounds had something failing/)
    expect(row.reason).toMatch(/concept task checked like code/)
    expect((row.reason ?? '').length).toBeLessThanOrEqual(500)
  })
  it('pauses a task with work to keep when the provider fails, holding the queue instead of blocking (ADR-0174)', async () => {
    const holds = createHolds()
    const h = lifecycleHarness({ holds })
    await seedWorking()
    await h.lifecycle.onRunFinished('run-A-1', 'failed', 'Claude CLI reported an error: Claude usage limit reached')
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'paused', held: true, runId: 'run-A-1' })
    expect(holds.of('p2')).toMatch(/usage limit/)
    expect(h.src.calls.filter((c) => c.includes('comment'))).toEqual([])
  })
  it('blocks a run that fails, creates follow-ups for one that succeeds, and blocks one without a pull request', async () => {
    const h = lifecycleHarness()
    await seedWorking()
    await h.lifecycle.onRunFinished('run-A-1', 'failed', 'The run failed: boom.')
    expect(((await store.tasks('p1'))[0] as TaskRow)).toMatchObject({ phase: 'blocked', reason: 'The run failed: boom.' })
    await seedWorking({ phase: 'working', blockedAt: undefined, reason: undefined })
    await h.lifecycle.onRunFinished('run-A-1', 'succeeded')
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row.followUps).toHaveLength(1)
    expect(row.reason).toMatch(/without opening a pull request/)
    expect(h.src.calls.some((c) => c.startsWith('followup A-1: Add a test'))).toBe(true)
  })
  it('leaves a task a person moved by hand where they put it', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'Backlog' } })
    await seedWorking()
    await h.lifecycle.onPullRequestOpened('run-A-1', { repo: 'acme/api', number: 5, url: 'https://github.com/acme/api/pull/5' })
    expect(h.src.states['A-1']).toBe('Backlog')
  })
  it('stops and resumes a task, and sweeps old blocked worktrees after a week', async () => {
    const h = lifecycleHarness()
    await seedWorking()
    await h.lifecycle.stop('p1', 'A-1')
    expect(h.runs.cancelled).toContain('run-A-1')
    expect(((await store.tasks('p1'))[0] as TaskRow).phase).toBe('paused')
    expect(h.src.calls.some((c) => c.startsWith('comment A-1: Autopilot was stopped'))).toBe(true)
    await h.lifecycle.resume('p1', 'A-1') // the run is still winding down, so there is nothing to go on from yet
    expect(((await store.tasks('p1'))[0] as TaskRow).phase).toBe('queued')
    await store.upsertTask({ projectId: 'p1', taskId: 'A-1', title: 't', phase: 'blocked', blockedAt: 10_000_000 - 8 * 86_400_000 })
    await h.lifecycle.sweep()
    expect(h.log).toContain('rm A-1')
    expect(((await store.tasks('p1'))[0] as TaskRow).worktreeRemoved).toBe(true)
  })
})

describe('lifecycle: runs that ended unseen, and passes that overlap', () => {
  it('a task that says working while its run has ended (a lost event) is handled as if the event had come, after a short grace', async () => {
    const h = lifecycleHarness()
    await seedWorking({ updatedAt: 9_999_000 })
    h.runs.statuses['run-A-1'] = 'failed'
    // Just changed: the event that is on its way gets its chance first.
    await h.lifecycle.reconcile()
    expect((await store.tasks('p1'))[0]?.phase).toBe('working')
    await seedWorking({ updatedAt: 1 })
    await h.lifecycle.reconcile()
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'blocked', reason: expect.stringMatching(/not watching/) })
  })

  it('counts the grace from the end of the run too, and then gives the run’s own error', async () => {
    const h = lifecycleHarness()
    await seedWorking({ updatedAt: 1 })
    h.runs.statuses['run-A-1'] = 'failed'
    // The task row is old, the run has only just ended: its event is still on its way.
    h.runs.port.ending = async () => ({ at: 9_999_000, error: 'UI review still failing after 3 rounds.' })
    await h.lifecycle.reconcile()
    expect((await store.tasks('p1'))[0]?.phase).toBe('working')
    h.runs.port.ending = async () => ({ at: 1, error: 'UI review still failing after 3 rounds.' })
    await h.lifecycle.reconcile()
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'blocked', reason: expect.stringMatching(/UI review still failing/) })
  })

  it('a task whose run is gone is blocked with a way out, and one whose run is still going is left alone', async () => {
    const h = lifecycleHarness()
    await seedWorking({ updatedAt: 1 })
    await h.lifecycle.reconcile()
    expect((await store.tasks('p1'))[0]?.phase).toBe('working')
    h.runs.statuses['run-A-1'] = 'unknown'
    await h.lifecycle.reconcile()
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'blocked', reason: expect.stringMatching(/Resume starts it again/) })
  })

  it('two passes at once are one pass: a pull request is merged once', async () => {
    let merges = 0
    const h = lifecycleHarness({ pr: { merge: async () => (merges++, await new Promise((r) => setTimeout(r, 30)), { merged: true }) } })
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, phase: 'waiting-checks' })
    await Promise.all([h.lifecycle.reconcile(), h.lifecycle.reconcile()])
    expect(merges).toBe(1)
  })
})

describe('lifecycle: waits that must end, and fixes that change nothing', () => {
  const head = (c: string) => c.repeat(40)
  const pull = { repo: 'acme/api', number: 5 }
  const reviewAt = async (sha: string, mergeable: 'clean' | 'conflicting' = 'clean') => ({ baseBranch: 'develop', headSha: sha, draft: false, mergeable, humanApproved: true, changesRequested: false, threads: [], texts: [] })

  it('checks that stay pending for hours end the wait and ask a person, and a pending check that is new only starts the clock', async () => {
    const h = lifecycleHarness({ pr: { state: async () => ({ state: 'open', checks: 'pending' }) } })
    await seedWorking({ pullRequest: pull, phase: 'waiting-checks' })
    await h.lifecycle.reconcile()
    const first = (await store.tasks('p1'))[0] as TaskRow
    expect(first).toMatchObject({ phase: 'waiting-checks', pendingSince: 10_000_000 })
    await seedWorking({ pullRequest: pull, phase: 'waiting-checks', pendingSince: 10_000_000 - CHECKS_PENDING_LIMIT_MS - 1 })
    await h.lifecycle.reconcile()
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'blocked', reason: expect.stringMatching(/pending for 6 hours/) })
  })

  it('a fix that ended well and left the head as it was is said to have changed nothing, once the app is done with it', async () => {
    const h = lifecycleHarness({ pr: { state: async () => ({ state: 'open', checks: 'failure', headSha: head('a'), failing: ['e2e'] }) } })
    h.runs.statuses['fix-1'] = 'succeeded'
    // The app is still pushing: nothing new starts under it.
    await seedWorking({ pullRequest: pull, phase: 'waiting-checks', fixRunId: 'fix-1', fixHeadSha: head('a'), fixFinished: false, fixAttempts: 1 })
    await h.lifecycle.reconcile()
    expect(h.log).not.toContain('fix')
    expect((await store.tasks('p1'))[0]?.phase).toBe('waiting-checks')
    await seedWorking({ pullRequest: pull, phase: 'waiting-checks', fixRunId: 'fix-1', fixHeadSha: head('a'), fixFinished: true, fixAttempts: 1 })
    await h.lifecycle.reconcile()
    expect(h.log).not.toContain('fix')
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'blocked', reason: expect.stringMatching(/without changing the pull request/) })
  })

  it('does not merge the new commit on the checks of the old one', async () => {
    const h = lifecycleHarness({ pr: { state: async () => ({ state: 'open', checks: 'success', headSha: head('a') }), reviewState: () => reviewAt(head('b')) } })
    await seedWorking({ pullRequest: pull, phase: 'waiting-checks' })
    await h.lifecycle.reconcile()
    expect(h.log).not.toContain('merge')
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'waiting-checks', reason: expect.stringMatching(/new commit/) })
  })

  it('a conflict that cannot be brought in counts as an attempt, so it ends in a block and not in a fetch every minute', async () => {
    const h = lifecycleHarness({ pr: { reviewState: () => reviewAt(head('a'), 'conflicting'), updateBranch: async () => ({ result: 'current' as const }) } })
    await store.setConfig('p1', config({ maxFixAttempts: 2 }))
    await store.upsertTask({ projectId: 'p1', taskId: 'A-1', title: 't', ref: { source: 'linear', id: 'A-1' }, phase: 'waiting-checks', size: 'M', runId: 'run-A-1', agentState: 'In review', pullRequest: pull })
    for (let n = 0; n < 3; n++) await h.lifecycle.reconcile()
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'blocked', reason: expect.stringMatching(/still conflicts/) })
    expect(h.log).not.toContain('merge')
  })

  it('resuming a blocked task with a pull request makes the draft ready again and clears what counted against it', async () => {
    const h = lifecycleHarness()
    await seedWorking({ pullRequest: pull, phase: 'blocked', reason: 'x', blockedAt: 5, fixStartErrors: 2, fixAttempts: 3, fixHeadSha: head('a') })
    await h.lifecycle.resume('p1', 'A-1')
    expect(h.log).toContain('ready')
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row).toMatchObject({ phase: 'waiting-checks', fixAttempts: 0, fixStartErrors: 0 })
    expect(row.fixHeadSha).toBeUndefined()
  })
})

describe('lifecycle: resume where the run stopped (ADR-0113)', () => {
  const blocked = (extra: Partial<TaskRow> = {}) => seedWorking({ phase: 'blocked', reason: 'Verification did not pass: Task coverage still failing after 4 rounds.', blockedAt: 5, agentState: 'Blocked', ...extra })

  it('keeps the warning on the task while it works again, so a task note shows it too', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'Blocked' } })
    await blocked()
    h.runs.statuses['run-A-1'] = 'failed'
    h.runs.warn.text = 'This is attempt 3 on the same verification failure.'
    await h.lifecycle.resume('p1', 'A-1')
    expect(((await store.tasks('p1'))[0] as TaskRow)).toMatchObject({ phase: 'working', reason: 'This is attempt 3 on the same verification failure.' })
  })
  it('says so in the comment when the same failure has been resumed again and again, and still resumes', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'Blocked' } })
    await blocked()
    h.runs.statuses['run-A-1'] = 'failed'
    h.runs.warn.text = 'This is attempt 3 on the same verification failure.'
    await h.lifecycle.resume('p1', 'A-1')
    expect(h.runs.resumed).toEqual(['run-A-1'])
    expect(((await store.tasks('p1'))[0] as TaskRow).phase).toBe('working')
    expect(h.src.bodies.some((b) => b.startsWith('Resumed:') && b.includes('attempt 3 on the same verification failure'))).toBe(true)
  })
  it('goes on with the run that failed: the same worktree, a new run, the task back in the state the agent works in', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'Blocked' } })
    await blocked()
    h.runs.statuses['run-A-1'] = 'failed'
    await h.lifecycle.resume('p1', 'A-1')
    expect(h.runs.resumed).toEqual(['run-A-1'])
    expect(h.runs.started).toEqual([])
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row).toMatchObject({ phase: 'working', runId: 'run-A-1-again', agentState: 'In progress' })
    expect(row.reason).toBeUndefined()
    expect(row.blockedAt).toBeUndefined()
    expect(h.src.states['A-1']).toBe('In progress')
    expect(h.src.calls.some((c) => c.includes('goes on from verify, round 5'))).toBe(true)
  })

  it('goes on after a run that was cancelled by a stop, too, and as many times as a person asks', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'In progress' } })
    await seedWorking({ phase: 'paused', reason: 'Stopped by you.' })
    h.runs.statuses['run-A-1'] = 'cancelled'
    await h.lifecycle.resume('p1', 'A-1')
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'working', runId: 'run-A-1-again' })
    // It fails again, and the person presses Resume again.
    await store.upsertTask({ projectId: 'p1', taskId: 'A-1', title: 't', phase: 'blocked', reason: 'again' })
    h.runs.statuses['run-A-1-again'] = 'failed'
    await h.lifecycle.resume('p1', 'A-1')
    expect(h.runs.resumed).toEqual(['run-A-1', 'run-A-1-again'])
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'working', runId: 'run-A-1-again-again' })
  })

  it('leaves a task a person moved by hand where they put it', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'Backlog' } })
    await blocked()
    h.runs.statuses['run-A-1'] = 'failed'
    await h.lifecycle.resume('p1', 'A-1')
    expect(h.src.states['A-1']).toBe('Backlog')
    expect((await store.tasks('p1'))[0]?.phase).toBe('working')
  })

  it('starts again from the queue when its worktree was swept away, or the run is gone, and says why', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'Blocked' } })
    await blocked({ worktreeRemoved: true })
    h.runs.statuses['run-A-1'] = 'failed'
    await h.lifecycle.resume('p1', 'A-1')
    expect(h.runs.resumed).toEqual([])
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'queued', reason: expect.stringMatching(/worktree was removed/) })
    expect(((await store.tasks('p1'))[0] as TaskRow).runId).toBeUndefined()

    await blocked({ worktreeRemoved: false, runId: 'run-gone', reason: 'x' })
    h.runs.statuses['run-gone'] = 'unknown'
    await h.lifecycle.resume('p1', 'A-1')
    expect((await store.tasks('p1'))[0]?.phase).toBe('queued')
    expect(((await store.tasks('p1'))[0] as TaskRow).runId).toBeUndefined()
  })

  it('a task that goes back in the queue is a new attempt: it is ready in the source again and starts a new run, not the finished one', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'Blocked' } })
    await blocked({ worktreeRemoved: true })
    h.runs.statuses['run-A-1'] = 'failed'
    await h.lifecycle.resume('p1', 'A-1')
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'queued', attempt: 1 })
    expect(h.src.states['A-1']).toBe('Ready')
    // Intake reads the ready tasks and starts it with the attempt, which is part of the request id.
    const scheduler = createScheduler({ store, source: () => fakeSource([task('A-1')], h.src.states).port, judge: judge({}), quota: quota(null), runs: h.runs.port, paused: () => false, onStartFailure: async () => undefined })
    await scheduler.evaluate()
    expect(h.runs.started).toEqual(['A-1'])
    expect(h.runs.attempts).toEqual([1])
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'working', attempt: 1 })
  })

  it('refuses without changing the task when the run cannot go on (the daily limits, a worktree that is gone)', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'Blocked' } })
    await blocked()
    h.runs.statuses['run-A-1'] = 'failed'
    h.runs.refuse.resume = 'The daily limit is reached.'
    await expect(h.lifecycle.resume('p1', 'A-1')).rejects.toThrow(/daily limit/)
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'blocked', runId: 'run-A-1' })
    expect(h.src.states['A-1']).toBe('Blocked')
  })

  it('keeps what it did for a task with a pull request: the checks are looked at again, the fixes are runs of their own', async () => {
    const h = lifecycleHarness()
    await blocked({ pullRequest: { repo: 'acme/api', number: 5 }, fixAttempts: 3, fixRunId: 'fix-1' })
    h.runs.statuses['run-A-1'] = 'failed'
    await h.lifecycle.resume('p1', 'A-1')
    expect(h.runs.resumed).toEqual([])
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'waiting-checks', fixAttempts: 0, runId: 'run-A-1', pullRequest: { repo: 'acme/api', number: 5 } })
  })
})

describe('promotion check', () => {
  const merged = (id: string, sha: string, at = 1) => store.upsertTask({ projectId: 'p1', taskId: id, title: id, ref: { source: 'linear', id }, phase: 'merged', mergedSha: sha, mergedAt: at, agentState: 'Testing' })
  function harness(compare: (base: string) => { status: 'ahead' | 'identical' | 'behind' | 'diverged' | 'unknown'; commits: { sha: string; message: string }[] }, head: string | undefined = 'prod-sha') {
    const src = fakeSource([], { 'A-1': 'Testing', 'A-2': 'Testing', 'A-3': 'Done' })
    const calls: string[] = []
    const check = createPromotionCheck({
      store, source: () => src.port, repoOf: async () => 'acme/api', now: () => 99,
      github: { liveDeployment: async () => (calls.push('deploy'), head ? { sha: head } : undefined), latestRelease: async () => ({ tag: 'v1' }), branchHead: async () => head, compare: async (_r, base) => (calls.push(`compare ${base}`), compare(base)) }
    })
    return { check, src, calls }
  }
  it('moves a task whose merge commit reached production, and one named in what reached it; leaves the rest', async () => {
    await store.setConfig('p1', config({ promotion: { kind: 'deployment', environment: 'production' } }))
    await merged('A-1', 'sha1')
    await merged('A-2', 'sha2')
    await merged('A-9', 'sha9')
    const h = harness((base) => (base === 'sha1' ? { status: 'ahead', commits: [] } : base === 'sha2' ? { status: 'diverged', commits: [{ sha: 'x', message: 'Release: A-2 fix' }] } : { status: 'diverged', commits: [] }))
    expect(await h.check.check('p1')).toEqual(['A-1', 'A-2'])
    expect(h.src.states).toMatchObject({ 'A-1': 'Done', 'A-2': 'Done' })
    expect((await store.tasks('p1')).map((r) => `${r.taskId}:${r.phase}`).sort()).toEqual(['A-1:promoted', 'A-2:promoted', 'A-9:merged'])
  })
  it('does not touch a task a person already moved, but still records it as promoted', async () => {
    await store.setConfig('p1', config({ promotion: { kind: 'branch', branch: 'main' } }))
    await merged('A-3', 'sha3')
    const h = harness(() => ({ status: 'identical', commits: [] }))
    await h.check.check('p1')
    expect(h.src.states['A-3']).toBe('Done')
    expect(h.src.calls).toEqual([])
  })
  it('reads nothing when promotion is not tracked, and skips the work when production has not moved', async () => {
    await store.setConfig('p1', config())
    await merged('A-1', 'sha1')
    const none = harness(() => ({ status: 'ahead', commits: [] }))
    expect(await none.check.check('p1')).toEqual([])
    expect(none.calls).toEqual([])
    await store.setConfig('p1', config({ promotion: { kind: 'deployment', environment: 'production' } }))
    const h = harness(() => ({ status: 'diverged', commits: [] }))
    await h.check.check('p1')
    const firstCalls = h.calls.length
    await h.check.check('p1')
    expect(h.calls.length).toBe(firstCalls + 1) // only the deployment lookup; no compare again
  })
})

describe('the manager of a failed task run (ADR-0120)', () => {
  const asked: string[] = []
  const manager = (answer: Awaited<ReturnType<ManagerPort['onRunFailed']>> | Error): ManagerPort => ({
    onRunFailed: async (runId) => {
      asked.push(runId)
      if (answer instanceof Error) throw answer
      return answer
    }
  })
  beforeEach(() => void (asked.length = 0))
  const fail = (h: ReturnType<typeof lifecycleHarness>) => h.lifecycle.onRunFinished('run-A-1', 'failed', 'The tests failed.')

  it('does nothing unless the project switched it on: the task is blocked as before', async () => {
    const h = lifecycleHarness({ manager: manager({ started: { runId: 'run-2' }, cause: 'x' }) })
    await seedWorking()
    await fail(h)
    expect(asked).toEqual([])
    expect(await store.tasks('p1')).toMatchObject([{ phase: 'blocked', reason: 'The tests failed.' }])
  })

  it('goes on with the run the manager started, once, and tells the tracker only the fixed reading', async () => {
    const h = lifecycleHarness({ manager: manager({ started: { runId: 'run-2' }, cause: 'The step’s own instructions lead it astray' }) })
    await store.setConfig('p1', config({ managerActs: true }))
    await store.upsertTask({ projectId: 'p1', taskId: 'A-1', title: 'Task A-1', ref: { source: 'linear', id: 'A-1' }, phase: 'working', size: 'M', runId: 'run-A-1', agentState: 'In progress', usedAtStart: 0.1 })
    await fail(h)
    expect(asked).toEqual(['run-A-1'])
    expect(await store.tasks('p1')).toMatchObject([{ phase: 'working', runId: 'run-2', managerFixes: 1 }])
    expect(h.src.calls.some((c) => c.startsWith('comment A-1: The run failed'))).toBe(true)
    expect(h.src.calls.join('\n')).not.toMatch(/blocked/i)
    // The new run's own failure is the second one: the task is blocked and the manager is not asked again.
    await h.lifecycle.onRunFinished('run-2', 'failed', 'Still failing.')
    expect(asked).toEqual(['run-A-1'])
    expect(await store.tasks('p1')).toMatchObject([{ phase: 'blocked', reason: 'Still failing.' }])
  })

  it('does not ask the manager when the engine said no change to the code helps (ADR-0169)', async () => {
    for (const error of [
      'Verification did not pass: End-to-end specs of the change could not start because an address it needs is already in use on this machine, so the loop stopped after 1 round. No change to the code frees it: stop the program that holds the address, then resume.',
      'Verification did not pass: End-to-end specs of the change failed again and the fix step changed no file, so the loop stopped after 2 rounds. Another round would run the same command on the same files: read its output and decide what to change before resuming.'
    ]) {
      const h = lifecycleHarness({ manager: manager({ started: { runId: 'run-2' }, cause: 'x' }) })
      await store.setConfig('p1', config({ managerActs: true }))
      await store.upsertTask({ projectId: 'p1', taskId: 'A-1', title: 'Task A-1', ref: { source: 'linear', id: 'A-1' }, phase: 'working', size: 'M', runId: 'run-A-1', agentState: 'In progress' })
      await h.lifecycle.onRunFinished('run-A-1', 'failed', error)
      expect(asked).toEqual([])
      expect(await store.tasks('p1')).toMatchObject([{ phase: 'blocked', reason: error.slice(0, 500) }])
      expect((await store.tasks('p1'))[0]?.managerFixes).toBeUndefined()
    }
  })

  it('blocks with what the manager says when it starts nothing, and when it throws', async () => {
    const needs = lifecycleHarness({ manager: manager({ why: 'The manager’s reading: The cause is not clear. It needs a person.' }) })
    await store.setConfig('p1', config({ managerActs: true }))
    await store.upsertTask({ projectId: 'p1', taskId: 'A-1', title: 'Task A-1', ref: { source: 'linear', id: 'A-1' }, phase: 'working', size: 'M', runId: 'run-A-1', agentState: 'In progress' })
    await fail(needs)
    expect((await store.tasks('p1'))[0]?.reason).toBe('The tests failed. The manager’s reading: The cause is not clear. It needs a person.')

    const broken = lifecycleHarness({ manager: manager(new Error('model down')) })
    await store.upsertTask({ projectId: 'p1', taskId: 'A-1', title: 'Task A-1', ref: { source: 'linear', id: 'A-1' }, phase: 'working', size: 'M', runId: 'run-A-1', agentState: 'In progress', reason: undefined, blockedAt: undefined })
    await fail(broken)
    expect(await store.tasks('p1')).toMatchObject([{ phase: 'blocked', reason: 'The tests failed.' }])
  })

  it('leaves a cancelled run and a fix run for checks alone', async () => {
    const h = lifecycleHarness({ manager: manager({ started: { runId: 'run-2' }, cause: 'x' }) })
    await store.setConfig('p1', config({ managerActs: true }))
    await seedWorking({ pullRequest: { repo: 'acme/api', number: 5 }, fixRunId: 'fix-1', phase: 'waiting-checks' })
    await h.lifecycle.onRunFinished('fix-1', 'failed', 'The fix failed.')
    await h.lifecycle.onRunFinished('run-A-1', 'cancelled')
    expect(asked).toEqual([])
  })
})

describe('lifecycle: writing to a task', () => {
  it('hands the message to the run while the task works', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'In progress' } })
    await seedWorking()
    await h.lifecycle.steer('p1', 'A-1', 'Use the existing http client.')
    expect(h.runs.steered).toEqual([['run-A-1', 'Use the existing http client.']])
    expect(h.runs.resumed).toEqual([])
  })
  it('goes on with the message when the task was stopped', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'In progress' } })
    await seedWorking({ phase: 'paused', reason: 'Stopped by you.' })
    h.runs.statuses['run-A-1'] = 'cancelled'
    await h.lifecycle.steer('p1', 'A-1', 'Skip the carousel for now.')
    expect(h.runs.resumed).toEqual(['run-A-1'])
    expect(h.runs.steered).toEqual([['run-A-1', 'Skip the carousel for now.']])
    expect(((await store.tasks('p1'))[0] as TaskRow).phase).toBe('working')
  })
  it('says so when there is nothing to write to', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'In review' } })
    await seedWorking({ phase: 'waiting-checks' })
    await expect(h.lifecycle.steer('p1', 'A-1', 'hello')).rejects.toThrow(/not running/)
    expect(h.runs.steered).toEqual([])
  })
})

describe('lifecycle: a message to a stopped task is never dropped (ADR-0129)', () => {
  const PR = { repo: 'acme/api', number: 5 }
  const row = async () => (await store.tasks('p1')).find((r) => r.taskId === 'A-1') as TaskRow
  const red = async () => ({ state: 'open' as const, checks: 'failure' as const, headSha: 'b'.repeat(40) })
  const review = (over: object = {}) => async () => ({ baseBranch: 'develop', headSha: 'a'.repeat(40), draft: false, mergeable: 'clean' as const, humanApproved: true, changesRequested: false, threads: [], texts: [], ...over })
  const evaluate = (h: ReturnType<typeof lifecycleHarness>, over: Partial<RunPort> = {}) =>
    createScheduler({ store, source: () => fakeSource([task('A-1')], h.src.states).port, judge: judge({}), quota: quota(null), runs: { ...h.runs.port, ...over }, paused: () => false, onStartFailure: async (r, why) => h.lifecycle.block(r, why) }).evaluate()

  it('reaches the next fix run of a task with a pull request, once', async () => {
    const got: (string[] | undefined)[] = []
    const h = lifecycleHarness({ pr: { state: red, startFix: async (r) => (got.push(r.messages), { runId: `fix-${got.length}` }) } })
    await seedWorking({ phase: 'blocked', pullRequest: PR, fixAttempts: 3 })
    await h.lifecycle.steer('p1', 'A-1', 'Mock the clock in that test.')
    expect(await row()).toMatchObject({ phase: 'waiting-checks', messages: ['Mock the clock in that test.'] })
    await h.lifecycle.reconcile()
    expect(got).toEqual([['Mock the clock in that test.']])
    expect((await row()).messages).toBeUndefined()
    // The next fix run is for another commit: it is not told again.
    h.runs.statuses['fix-1'] = 'succeeded'
    await store.upsertTask({ ...(await row()), fixHeadSha: 'c'.repeat(40) })
    await h.lifecycle.reconcile()
    expect(got).toEqual([['Mock the clock in that test.'], undefined])
  })
  it('stays for the next try when the fix run cannot start, through a block and a plain Resume', async () => {
    let fails = true
    const got: (string[] | undefined)[] = []
    const h = lifecycleHarness({ pr: { state: red, startFix: async (r) => { if (fails) throw new Error('no provider'); got.push(r.messages); return { runId: 'fix-1' } } } })
    await seedWorking({ phase: 'blocked', pullRequest: PR })
    await h.lifecycle.resume('p1', 'A-1', 'Mock the clock.')
    for (let i = 0; i < 3; i++) await h.lifecycle.reconcile()
    expect(await row()).toMatchObject({ phase: 'blocked', messages: ['Mock the clock.'] })
    fails = false
    await h.lifecycle.resume('p1', 'A-1')
    await h.lifecycle.reconcile()
    expect(got).toEqual([['Mock the clock.']])
  })
  it('reaches the run that answers a review, and the one that checks a merge', async () => {
    const got: string[] = []
    const h = lifecycleHarness({ pr: { nextReviewFix: async () => ({ id: 'r1', comments: 1, report: 'x' }), startReviewFix: async (r) => (got.push(`review ${r.messages}`), { runId: 'fix-r' }) } })
    await seedWorking({ phase: 'blocked', pullRequest: PR })
    await h.lifecycle.resume('p1', 'A-1', 'Keep the name.')
    await h.lifecycle.reconcile()
    const m = lifecycleHarness({ pr: { reviewState: review({ mergeable: 'conflicting' }), startMergeCheck: async (r) => (got.push(`merge ${r.messages}`), { runId: 'fix-m' }) } })
    await seedWorking({ phase: 'blocked', pullRequest: PR, fixRunId: undefined })
    await m.lifecycle.resume('p1', 'A-1', 'Take theirs.')
    await m.lifecycle.reconcile()
    expect(got).toEqual(['review Keep the name.', 'merge Take theirs.'])
  })
  it.each([
    ['its checks pass and nothing asks for work', {}, {}, /no fix run is coming/i],
    ['it was closed', { state: async () => ({ state: 'closed' as const, checks: 'none' as const }) }, {}, /closed/],
    ['it was merged', { state: async () => ({ state: 'merged' as const, checks: 'success' as const }) }, {}, /merged/],
    ['its worktree was removed', { state: red }, { worktreeRemoved: true }, /worktree was removed/]
  ])('is refused, with nothing changed, for a pull request when %s', async (_name, pr, extra, why) => {
    const h = lifecycleHarness({ pr })
    await seedWorking({ phase: 'blocked', pullRequest: PR, resumes: 2, ...extra })
    const before = await row()
    await expect(h.lifecycle.steer('p1', 'A-1', 'Rename it.')).rejects.toMatchObject({ name: 'AppError', message: expect.stringMatching(why) })
    expect(await row()).toEqual(before)
    expect(h.log).toEqual([])
    // Without a message the same task still goes on.
    await h.lifecycle.resume('p1', 'A-1')
    expect((await row()).phase).toBe('waiting-checks')
  })
  it('stops the merge and says so when the checks turn green before any fix run read it', async () => {
    let checks: 'pending' | 'success' = 'pending'
    const h = lifecycleHarness({ pr: { state: async () => ({ state: 'open', checks }) } })
    await seedWorking({ phase: 'paused', pullRequest: PR })
    await h.lifecycle.steer('p1', 'A-1', 'Rename the secret button.')
    await h.lifecycle.reconcile()
    checks = 'success'
    await h.lifecycle.reconcile()
    expect(h.log).not.toContain('merge')
    expect(await row()).toMatchObject({ phase: 'blocked', reason: expect.stringMatching(/your message was not read/i) })
    expect(h.src.bodies.join('\n')).not.toContain('secret button')
    // Resume is the way on without it.
    await h.lifecycle.resume('p1', 'A-1')
    await h.lifecycle.reconcile()
    expect(h.log).toContain('merge')
  })

  it.each([
    ['its run stopped on a wrong base', 'failed', {}, true],
    ['its worktree was removed', 'failed', { worktreeRemoved: true }, false],
    ['its run is gone', 'unknown', {}, false],
    ['it never had a run (a question before the start)', 'unknown', { runId: undefined }, false]
  ] as const)('reaches the new run when %s', async (_name, status, extra, wrongBase) => {
    const h = lifecycleHarness({ states: { 'A-1': 'Blocked' }, ...(wrongBase ? { base: { report: async () => ({ branch: 'x', missing: ['a.ts'] }), check: async () => ({ ok: false, why: 'error' }) } } : {}) })
    await seedWorking({ phase: 'blocked', agentState: 'Blocked', ...extra })
    h.runs.statuses['run-A-1'] = status
    await h.lifecycle.steer('p1', 'A-1', 'Build only the list.')
    expect(await row()).toMatchObject({ phase: 'queued', messages: ['Build only the list.'] })
    // It is on disk: closing the app does not lose it.
    store = new EditionStore(join(dir, 'edition.json'))
    await evaluate(h)
    expect(h.runs.told).toEqual([['Build only the list.']])
  })
  it('reaches the new run of a task that waited for the base', async () => {
    const h = lifecycleHarness()
    await seedWorking({ phase: 'waiting-prerequisite', waitsFor: ['PREREQ-test'], waitedOn: ['test'] })
    await h.lifecycle.resume('p1', 'A-1', 'Skip the chart.')
    expect(await row()).toMatchObject({ phase: 'queued', messages: ['Skip the chart.'] })
  })
  it('is kept until the pull request opens, so a task that starts again by itself is told again', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'Blocked' } })
    await seedWorking({ phase: 'blocked', worktreeRemoved: true })
    h.runs.statuses['run-A-1'] = 'failed'
    await h.lifecycle.steer('p1', 'A-1', 'Build only the list.')
    await evaluate(h, { start: async () => { throw new Error('no provider') } })
    expect(await row()).toMatchObject({ phase: 'blocked', messages: ['Build only the list.'] })
    await h.lifecycle.steer('p1', 'A-1', 'And no paging.')
    await evaluate(h)
    expect(h.runs.told).toEqual([['Build only the list.', 'And no paging.']])
    expect((await row()).messages).toHaveLength(2)
    await h.lifecycle.onPullRequestOpened('run-A-1', { ...PR, url: 'https://github.com/acme/api/pull/5' })
    expect((await row()).messages).toBeUndefined()
  })
  it('goes with the resumed run, and with the new one if that run is thrown away', async () => {
    const h = lifecycleHarness({ states: { 'A-1': 'Blocked' } })
    await seedWorking({ phase: 'blocked' })
    h.runs.statuses['run-A-1'] = 'failed'
    await h.lifecycle.steer('p1', 'A-1', 'Build only the list.')
    expect(h.runs.steered).toEqual([['run-A-1', 'Build only the list.']])
    expect(await row()).toMatchObject({ phase: 'working', messages: ['Build only the list.'] })
  })
  it('travels capped and with its braces defused, keeps the newest ten, and is refused when empty', async () => {
    const h = lifecycleHarness()
    await seedWorking({ phase: 'blocked', worktreeRemoved: true, messages: Array.from({ length: 10 }, (_, i) => `m${i}`) })
    const before = await row()
    await expect(h.lifecycle.steer('p1', 'A-1', ' \u0000 ')).rejects.toMatchObject({ name: 'AppError', message: expect.stringMatching(/empty/) })
    expect(await row()).toEqual(before)
    await h.lifecycle.steer('p1', 'A-1', `{{files}}${'x'.repeat(5000)}`)
    const messages = (await row()).messages ?? []
    expect(messages).toHaveLength(10)
    expect(messages[0]).toBe('m1')
    expect(messages[9]).toHaveLength(2000)
    expect(messages[9]).toMatch(/^\{ \{files\} \}/)
  })
  it('is refused, not ignored, for a task that is unknown or not stopped', async () => {
    const h = lifecycleHarness()
    await seedWorking({ phase: 'merged' })
    await expect(h.lifecycle.resume('p1', 'A-1', 'hi')).rejects.toMatchObject({ name: 'AppError' })
    await expect(h.lifecycle.resume('p1', 'NOPE', 'hi')).rejects.toMatchObject({ name: 'AppError' })
    await expect(h.lifecycle.steer('p1', 'A-1', 'hi')).rejects.toMatchObject({ name: 'AppError' })
  })
})

describe('a task on the wrong base (ADR-0138)', () => {
  const report = { branch: 'feature/nav', missing: ['web/Home.tsx'] }
  const checks: string[] = []
  const base = (answer: Awaited<ReturnType<BasePort['check']>>, found: typeof report | undefined = report): BasePort => ({
    report: async () => found,
    check: async (_p, r) => (checks.push(r.branch), answer)
  })
  beforeEach(() => void (checks.length = 0))
  const wrongBase = (h: ReturnType<typeof lifecycleHarness>, runId = 'run-A-1') => h.lifecycle.onRunFinished(runId, 'failed', WRONG_BASE_ERROR)

  it('starts the task again, once, from the branch the checks accepted, and never asks the manager', async () => {
    const asked: string[] = []
    const h = lifecycleHarness({ base: base({ ok: true, branch: 'feature/nav' }), manager: { onRunFailed: async (id) => (asked.push(id), { why: 'x' }) } })
    await store.setConfig('p1', config({ managerActs: true }))
    await store.upsertTask({ projectId: 'p1', taskId: 'A-1', title: 'Task A-1', ref: { source: 'linear', id: 'A-1' }, phase: 'working', size: 'M', runId: 'run-A-1', agentState: 'In progress' })
    await wrongBase(h)
    expect(checks).toEqual(['feature/nav'])
    expect(asked).toEqual([])
    expect(h.log).toContain('rm A-1')
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row).toMatchObject({ phase: 'queued', baseBranch: 'feature/nav', baseMoves: 1, attempt: 1 })
    expect(row.runId).toBeUndefined()
    expect(h.src.states['A-1']).toBe('Ready')
    expect(h.src.bodies.some((b) => b.startsWith('Started again from `feature/nav`: the code this task changes is not on `develop` yet.'))).toBe(true)
    expect(h.terminal()).toBeGreaterThan(0)
  })

  it('the scheduler starts it from that branch', async () => {
    await store.setConfig('p1', config())
    await store.upsertTask({ projectId: 'p1', taskId: 'A-1', title: 'Task A-1', ref: { source: 'linear', id: 'A-1' }, phase: 'queued', size: 'M', attempt: 1, baseBranch: 'feature/nav', baseMoves: 1 })
    const starts: StartTaskInput[] = []
    const runs = fakeRuns()
    const scheduler = createScheduler({
      store, source: () => fakeSource([task('A-1')]).port, judge: judge({}), quota: quota(1), runs: { ...runs.port, start: async (i) => (starts.push(i), { runId: 'run-2' }) },
      paused: () => false, onStartFailure: async () => undefined
    })
    await scheduler.evaluate()
    expect(starts).toMatchObject([{ baseBranch: 'feature/nav', attempt: 1 }])
  })

  it('blocks with fixed words when the checks refuse the branch, and leaves the worktree', async () => {
    const h = lifecycleHarness({ base: base({ ok: false, why: 'already-merged' }) })
    await seedWorking()
    await wrongBase(h)
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row.phase).toBe('blocked')
    expect(row.reason).toContain('the branch it names is already merged into the integration branch.')
    expect(row.baseBranch).toBeUndefined()
    expect(h.log).not.toContain('rm A-1')
  })

  it('blocks a second report after one move, without checking it', async () => {
    const h = lifecycleHarness({ base: base({ ok: true, branch: 'feature/other' }) })
    await seedWorking({ baseBranch: 'feature/nav', baseMoves: 1 })
    await wrongBase(h)
    expect(checks).toEqual([])
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'blocked', baseBranch: 'feature/nav' })
    expect((await store.tasks('p1'))[0]?.reason).toContain('already started again from another branch once')
  })

  it('blocks when the report cannot be read, or the check throws', async () => {
    const unread = lifecycleHarness({ base: { report: async () => undefined, check: async () => ({ ok: true, branch: 'feature/nav' }) } })
    await seedWorking()
    await wrongBase(unread)
    expect((await store.tasks('p1'))[0]?.reason).toContain('its report could not be read.')
    const broken = lifecycleHarness({ base: { report: async () => report, check: async () => { throw new Error('git broke') } } })
    await seedWorking({ phase: 'working', reason: undefined, blockedAt: undefined })
    await wrongBase(broken)
    expect((await store.tasks('p1'))[0]?.reason).toContain('the branch could not be checked.')
  })

  it('treats any other failure as before', async () => {
    const h = lifecycleHarness({ base: base({ ok: true, branch: 'feature/nav' }) })
    await seedWorking()
    await h.lifecycle.onRunFinished('run-A-1', 'failed', 'The tests failed.')
    expect(checks).toEqual([])
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'blocked', reason: 'The tests failed.' })
  })

  it('a Resume after a wrong-base stop starts again instead of resuming the run, and gives the move back', async () => {
    const h = lifecycleHarness({ base: base({ ok: true, branch: 'feature/nav' }), states: { 'A-1': 'Blocked' } })
    await seedWorking({ phase: 'blocked', baseMoves: 1, blockedAt: 5 })
    h.runs.statuses['run-A-1'] = 'failed'
    await h.lifecycle.resume('p1', 'A-1')
    expect(h.runs.resumed).toEqual([])
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'queued', baseMoves: 0, attempt: 1 })
    expect(h.src.states['A-1']).toBe('Ready')
  })
})

describe('a stacked pull request (ADR-0138)', () => {
  const stacked = (extra: Partial<TaskRow> = {}) => seedWorking({ phase: 'waiting-review', baseBranch: 'feature/nav', baseMoves: 1, pullRequest: { repo: 'acme/api', number: 5 }, reviewersRequested: true, ...extra })
  const review = (baseBranch: string) => async () => ({ baseBranch, headSha: 'a'.repeat(40), draft: false, mergeable: 'clean' as const, humanApproved: true, changesRequested: false, threads: [], texts: [] })

  it('waits, and never merges, while the branch below has not landed', async () => {
    const h = lifecycleHarness({ pr: { reviewState: review('feature/nav') } })
    await stacked()
    await h.lifecycle.reconcile()
    expect(h.log).not.toContain('merge')
    expect(h.log).not.toContain('retarget')
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row).toMatchObject({ phase: 'waiting-review', baseBranch: 'feature/nav' })
    expect(row.reason).toMatch(/^Waiting for feature\/nav to land on develop/)
  })

  it('moves the pull request onto the integration branch once the branch below has landed, then follows the usual gate', async () => {
    let base = 'feature/nav'
    const landed: string[] = []
    const h = lifecycleHarness({
      pr: {
        reviewState: async () => (await review(base)()),
        baseLanded: async (_repo, below, integration) => (landed.push(`${below}->${integration}`), true),
        retarget: async () => void (base = 'develop')
      }
    })
    await stacked()
    await h.lifecycle.reconcile()
    expect(landed).toEqual(['feature/nav->develop'])
    expect(h.src.bodies.some((b) => b.startsWith('`feature/nav` has landed on `develop`'))).toBe(true)
    const row = (await store.tasks('p1'))[0] as TaskRow
    expect(row.baseBranch).toBeUndefined()
    // The gate saw the pull request on the integration branch, so it merged as any other.
    expect(row.phase).toBe('merged')
  })

  it('only clears the base when the host has already moved the pull request', async () => {
    const asked: string[] = []
    const h = lifecycleHarness({ pr: { reviewState: review('develop'), baseLanded: async () => (asked.push('x'), true) } })
    await stacked()
    await h.lifecycle.reconcile()
    expect(asked).toEqual([])
    expect(h.log).not.toContain('retarget')
    expect((await store.tasks('p1'))[0]?.baseBranch).toBeUndefined()
  })

  it('keeps waiting, and says why, when the host refuses to move it', async () => {
    const h = lifecycleHarness({ pr: { reviewState: review('feature/nav'), baseLanded: async () => true, retarget: async () => { throw new Error('no') } } })
    await stacked()
    await h.lifecycle.reconcile()
    expect(h.log).not.toContain('merge')
    expect((await store.tasks('p1'))[0]).toMatchObject({ baseBranch: 'feature/nav' })
  })
})

describe('a check that fails on the base (ADR-0150)', () => {
  const VERIFY_ERROR = 'Verification did not pass: Project checks still failing after 3 rounds.'
  const prereq = (blocking: ('test' | 'format' | 'build')[], measured: ('test' | 'format' | 'build')[] = blocking, again = false): PrerequisitePort => ({ blocking: async () => blocking, measured: async () => measured, passesAgain: async () => again })

  it('makes a task for the check and waits instead of blocking or asking the manager', async () => {
    const asked: string[] = []
    const h = lifecycleHarness({ prerequisites: prereq(['test']), manager: { onRunFailed: async (id) => (asked.push(id), { why: 'x' }) } })
    await store.setConfig('p1', config({ managerActs: true }))
    await seedWorking()
    await h.lifecycle.onRunFinished('run-A-1', 'failed', VERIFY_ERROR)
    const rows = await store.tasks('p1')
    expect(rows.find((r) => r.taskId === 'A-1')).toMatchObject({ phase: 'waiting-prerequisite', waitsFor: ['PREREQ-test'], waitedOn: ['test'] })
    expect(rows.find((r) => r.taskId === 'PREREQ-test')).toMatchObject({ phase: 'queued', prerequisite: { check: 'test' }, size: 'S' })
    expect(asked).toEqual([])
    expect(h.terminal()).toBeGreaterThan(0)
  })
  it('shares one prerequisite between tasks that wait on the same check', async () => {
    const h = lifecycleHarness({ prerequisites: prereq(['test']) })
    await store.setConfig('p1', config())
    await seedWorking()
    await seedWorking({ taskId: 'A-2', runId: 'run-A-2' })
    await h.lifecycle.onRunFinished('run-A-1', 'failed', VERIFY_ERROR)
    await h.lifecycle.onRunFinished('run-A-2', 'failed', VERIFY_ERROR)
    expect((await store.tasks('p1')).filter((r) => r.prerequisite)).toHaveLength(1)
  })
  it('does not make a task for a task that fixes the base, and blocks it', async () => {
    const h = lifecycleHarness({ prerequisites: prereq(['test']) })
    await store.setConfig('p1', config())
    await seedWorking({ taskId: 'PREREQ-test', runId: 'run-P', prerequisite: { check: 'test' } })
    await h.lifecycle.onRunFinished('run-P', 'failed', VERIFY_ERROR)
    const rows = await store.tasks('p1')
    expect(rows.find((r) => r.taskId === 'PREREQ-test')?.phase).toBe('blocked')
    expect(rows).toHaveLength(1)
  })
  it('blocks, asking a person, once the task has gone back to work three times', async () => {
    const h = lifecycleHarness({ prerequisites: prereq(['test']) })
    await store.setConfig('p1', config())
    await seedWorking({ resumes: 3 })
    await h.lifecycle.onRunFinished('run-A-1', 'failed', VERIFY_ERROR)
    const row = (await store.tasks('p1')).find((r) => r.taskId === 'A-1') as TaskRow
    expect(row.phase).toBe('blocked')
    expect(row.reason).toMatch(/3 times/)
  })
  it('goes back to work by itself, from the new base, when the prerequisite is merged', async () => {
    const h = lifecycleHarness({ prerequisites: prereq(['test']) })
    await store.setConfig('p1', config())
    await seedWorking({ phase: 'waiting-prerequisite', waitsFor: ['PREREQ-test'], waitedOn: ['test'] })
    await store.upsertTask({ projectId: 'p1', taskId: 'PREREQ-test', title: 't', phase: 'queued', prerequisite: { check: 'test' } })
    await h.lifecycle.reconcile()
    expect((await store.tasks('p1')).find((r) => r.taskId === 'A-1')?.phase).toBe('waiting-prerequisite')
    await store.upsertTask({ projectId: 'p1', taskId: 'PREREQ-test', title: 't', phase: 'merged', prerequisite: { check: 'test' } })
    await h.lifecycle.reconcile()
    const row = (await store.tasks('p1')).find((r) => r.taskId === 'A-1') as TaskRow
    expect(row).toMatchObject({ phase: 'queued', resumes: 1, attempt: 1 })
    expect(row.waitsFor).toBeUndefined()
    expect(row.acceptedInherited).toBeUndefined()
    expect(h.log).toContain('rm A-1')
    expect(h.src.states['A-1']).toBe('Ready')
  })
  it('goes back to work with the check taken as inherited when the prerequisite could not fix it', async () => {
    const h = lifecycleHarness({ prerequisites: prereq(['test']) })
    await store.setConfig('p1', config())
    await seedWorking({ phase: 'waiting-prerequisite', waitsFor: ['PREREQ-test'], waitedOn: ['test'] })
    await store.upsertTask({ projectId: 'p1', taskId: 'PREREQ-test', title: 't', phase: 'blocked', prerequisite: { check: 'test' } })
    await h.lifecycle.reconcile()
    expect((await store.tasks('p1')).find((r) => r.taskId === 'A-1')).toMatchObject({ phase: 'queued', resumes: 1, acceptedInherited: ['test'] })
  })
  it('waits for a fix to the base when the checks of a pull request fail on what the base already failed, before spending a fix', async () => {
    const h = lifecycleHarness({ prerequisites: prereq([], ['format']), pr: { state: async () => ({ state: 'open', checks: 'failure', failing: ['ci'], headSha: 'b'.repeat(40) }) } })
    await store.setConfig('p1', config())
    await seedWorking({ phase: 'waiting-checks', pullRequest: { repo: 'o/r', number: 4 } })
    await h.lifecycle.reconcile()
    const row = (await store.tasks('p1')).find((r) => r.taskId === 'A-1') as TaskRow
    expect(row).toMatchObject({ phase: 'waiting-prerequisite', waitedOn: ['format'] })
    expect(h.log).not.toContain('fix')
  })
  it('brings the base into a pull request that waited, and checks it again, when the prerequisite is merged', async () => {
    const h = lifecycleHarness({ prerequisites: prereq([], ['format']) })
    await store.setConfig('p1', config())
    await seedWorking({ phase: 'waiting-prerequisite', pullRequest: { repo: 'o/r', number: 4 }, waitsFor: ['PREREQ-format'], waitedOn: ['format'] })
    await store.upsertTask({ projectId: 'p1', taskId: 'PREREQ-format', title: 't', phase: 'merged', prerequisite: { check: 'format' } })
    await h.lifecycle.reconcile()
    const row = (await store.tasks('p1')).find((r) => r.taskId === 'A-1') as TaskRow
    expect(row).toMatchObject({ phase: 'waiting-checks', resumes: 1 })
    expect(h.log).toContain('update-branch')
    expect(h.log).not.toContain('rm A-1')
  })
  it('goes on with the run, once, when the checks that failed pass again with nothing changed', async () => {
    const h = lifecycleHarness({ prerequisites: prereq([], [], true) })
    await store.setConfig('p1', config())
    await seedWorking()
    await h.lifecycle.onRunFinished('run-A-1', 'failed', VERIFY_ERROR)
    expect(h.runs.resumed).toEqual(['run-A-1'])
    expect((await store.tasks('p1'))[0]).toMatchObject({ phase: 'working', runId: 'run-A-1-again', flakyRetries: 1 })
    // The same failure again is not tried a second time.
    await h.lifecycle.onRunFinished('run-A-1-again', 'failed', VERIFY_ERROR)
    expect(h.runs.resumed).toEqual(['run-A-1'])
    expect((await store.tasks('p1'))[0]?.phase).toBe('blocked')
  })
  it('does not go on when the checks still fail on a second run', async () => {
    const h = lifecycleHarness({ prerequisites: prereq([], [], false) })
    await store.setConfig('p1', config())
    await seedWorking()
    await h.lifecycle.onRunFinished('run-A-1', 'failed', VERIFY_ERROR)
    expect(h.runs.resumed).toEqual([])
    expect((await store.tasks('p1'))[0]?.phase).toBe('blocked')
  })
  it('a person can say the base is known to fail, and the task starts again without those checks', async () => {
    const h = lifecycleHarness({ prerequisites: prereq(['test']) })
    await store.setConfig('p1', config())
    await seedWorking({ phase: 'waiting-prerequisite', waitsFor: ['PREREQ-test'], waitedOn: ['test'] })
    await store.upsertTask({ projectId: 'p1', taskId: 'PREREQ-test', title: 't', phase: 'working', prerequisite: { check: 'test' } })
    await h.lifecycle.acceptInherited('p1', 'A-1')
    expect((await store.tasks('p1')).find((r) => r.taskId === 'A-1')).toMatchObject({ phase: 'queued', resumes: 1, acceptedInherited: ['test'] })
    // Nothing happens to a task that is not waiting.
    await h.lifecycle.acceptInherited('p1', 'PREREQ-test')
    expect((await store.tasks('p1')).find((r) => r.taskId === 'PREREQ-test')?.phase).toBe('working')
  })
  it('a person’s Resume starts a waiting task again and gives its resumes back', async () => {
    const h = lifecycleHarness({ prerequisites: prereq(['test']) })
    await store.setConfig('p1', config())
    await seedWorking({ phase: 'waiting-prerequisite', waitsFor: ['PREREQ-test'], waitedOn: ['test'], resumes: 3 })
    await h.lifecycle.resume('p1', 'A-1')
    expect((await store.tasks('p1')).find((r) => r.taskId === 'A-1')).toMatchObject({ phase: 'queued', resumes: 0 })
  })
  it('the scheduler starts a prerequisite first, with no tracker involved', async () => {
    await store.setConfig('p1', config())
    await store.upsertTask({ projectId: 'p1', taskId: 'PREREQ-test', title: 'Make the test check pass', phase: 'queued', size: 'S', prerequisite: { check: 'test' }, scopeAsked: true })
    const src = fakeSource([task('A-2')])
    const starts: StartTaskInput[] = []
    const scheduler = createScheduler({ store, source: () => src.port, judge: judge({}), quota: quota(1), runs: { ...fakeRuns().port, start: async (i) => (starts.push(i), { runId: `run-${i.task.id}` }) }, paused: () => false, onStartFailure: async () => undefined })
    await scheduler.evaluate()
    expect(starts.map((i) => i.task.id)).toEqual(['PREREQ-test', 'A-2'])
    expect(starts[0]).toMatchObject({ prerequisite: 'test' })
    expect(src.calls.filter((c) => c.includes('PREREQ'))).toEqual([])
  })
  it('hands the accepted checks to the run that starts again', async () => {
    await store.setConfig('p1', config())
    await store.upsertTask({ projectId: 'p1', taskId: 'A-1', title: 'Task A-1', ref: { source: 'linear', id: 'A-1' }, phase: 'queued', size: 'M', attempt: 1, acceptedInherited: ['test'] })
    const starts: StartTaskInput[] = []
    const scheduler = createScheduler({ store, source: () => fakeSource([task('A-1')]).port, judge: judge({}), quota: quota(1), runs: { ...fakeRuns().port, start: async (i) => (starts.push(i), { runId: 'run-2' }) }, paused: () => false, onStartFailure: async () => undefined })
    await scheduler.evaluate()
    expect(starts[0]).toMatchObject({ acceptedChecks: ['test'] })
  })
})
