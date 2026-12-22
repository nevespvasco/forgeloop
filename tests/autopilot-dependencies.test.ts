import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildTaskFactory } from '@core/editions/autopilot/factory-builder'
import type { JudgePort, QuotaPort, RunPort, SourceTask, TaskSourcePort } from '@core/editions/autopilot/ports'
import { createScheduler } from '@core/editions/autopilot/scheduler'
import { EditionStore } from '@core/editions/autopilot/store'
import { LinearEditionClient } from '@core/integrations/linear-edition'
import { NotionEditionClient } from '@core/integrations/notion-edition'
import { ObsidianEditionClient } from '@core/integrations/obsidian-edition'
import { premisesOfRun } from '@core/integrations/pull-request'
import {
  DEPENDENCY_CONFIRMED_LABEL,
  judgeDependencies,
  linkName,
  mergeDependencyNames,
  parseDependencies,
  waitsInLoop,
  type DependencyLookup
} from '@autopilot/shared/dependencies'
import { reviewRoleFor, tierForRole } from '@autopilot/shared/subagents'
import { defaultProjectConfig, type EditionProjectConfig } from '@autopilot/shared/types'
import type { ObsidianSettings, Run } from '@shared/domain'
import { beforeStartNotes, mergePremises, parsePremises } from '@shared/premises'

const TICKET = `## Problema\nAo explorar não há forma de afinar.\n\nDepende de: [[MR-002 - Explorar filmes e séries sem limite fixo]]\n`

describe('parseDependencies', () => {
  it('reads the notes a task depends on, in Portuguese and English, once each', () => {
    expect(parseDependencies(TICKET)).toEqual(['MR-002 - Explorar filmes e séries sem limite fixo'])
    expect(parseDependencies('- **Depends on:** [[A]], [[B|alias]] and [[A#Heading]]\nBlocked by [[C^block]]')).toEqual(['A', 'B', 'C'])
    expect(parseDependencies('Relacionada: [[MR-003]]')).toEqual([])
  })
  it('reads the list under a heading or a bare "depends on" line, and stops at the next text', () => {
    expect(parseDependencies('## Blocked by\n\n- [[MR-002]]\n- ENG-7 the parser\n\nSome text about ENG-9.')).toEqual(['MR-002', 'ENG-7'])
    expect(parseDependencies('### Depende de: MR-002')).toEqual(['MR-002'])
    expect(parseDependencies('Depende de:\n1. [[A]]\n2. [[B]]\n## Contexto\n- [[C]]')).toEqual(['A', 'B'])
  })
  it('does not take what a task "requires" for a task, unless only keys or links follow', () => {
    expect(parseDependencies('- Requires SHA-256 for the token\nRequer UTF-8 em todo o lado')).toEqual([])
    expect(parseDependencies('Requires: ENG-12 and ENG-13')).toEqual(['ENG-12', 'ENG-13'])
    expect(parseDependencies('Requires the work of [[MR-004]] first')).toEqual(['MR-004'])
  })
  it('never turns a link into a path, caps the list and is skipped by the confirming label', () => {
    expect(linkName('../../etc/passwd')).toBeUndefined()
    expect(linkName('sub/dir')).toBeUndefined()
    expect(linkName('.hidden')).toBeUndefined()
    expect(linkName('A\u0000\u202eB')).toBe('A B')
    expect(parseDependencies(`Depende de: ${Array.from({ length: 9 }, (_, n) => `[[T${n}]]`).join(' ')}`)).toHaveLength(5)
    expect(parseDependencies(TICKET, [DEPENDENCY_CONFIRMED_LABEL])).toEqual([])
    expect(parseDependencies(`Depende de: [[${'x'.repeat(10_000)}]]`)).toEqual([])
  })
})

describe('judgeDependencies', () => {
  const dep = (over: Partial<DependencyLookup> = {}): DependencyLookup => ({ name: 'MR-002', found: true, id: 'OBS-2', state: 'ready', ready: true, inQueue: true, ...over })
  it('waits for a dependency that is ready and in the queue: the app runs it first', () => {
    expect(judgeDependencies([dep()])).toMatchObject({ kind: 'wait', on: ['MR-002'] })
  })
  it('waits while the dependency is being worked on', () => {
    expect(judgeDependencies([dep({ ready: false, inQueue: false, state: 'in-progress', phase: 'working' })]).kind).toBe('wait')
    expect(judgeDependencies([dep({ ready: false, inQueue: false, state: 'in-review', phase: 'waiting-checks' })]).kind).toBe('wait')
  })
  it('goes ahead, with a note, when the dependency is in any other state', () => {
    const verdict = judgeDependencies([dep({ ready: false, inQueue: false, state: 'in-review', phase: 'waiting-review' })])
    expect(verdict.kind).toBe('go')
    expect(verdict).toMatchObject({ notes: [expect.stringMatching(/"MR-002".*"in-review".*may not be in the base branch/)] })
  })
  it('goes ahead without a note when the dependency is finished', () => {
    expect(judgeDependencies([dep({ ready: false, inQueue: false, state: 'Done', doneStates: ['done'] })])).toEqual({ kind: 'go', notes: [] })
  })
  it('asks only when the note is missing, blocked, or ready but not in the queue', () => {
    expect(judgeDependencies([dep({ found: false })])).toMatchObject({ kind: 'ask', question: expect.stringMatching(/not found.*autopilot:dependency-confirmed/) })
    expect(judgeDependencies([dep({ ready: false, inQueue: false, phase: 'blocked' })]).kind).toBe('ask')
    expect(judgeDependencies([dep({ inQueue: false })]).kind).toBe('ask')
  })
  it('shows a hostile name quoted, cleaned and capped', () => {
    const verdict = judgeDependencies([dep({ found: false, name: `x"\n${'y'.repeat(300)}` })])
    expect(verdict.kind === 'ask' && verdict.question).not.toMatch(/\n.*y{90}/)
    expect(verdict.kind === 'ask' && verdict.question.split('"')).toHaveLength(3)
  })
  it('finds tasks that wait for each other', () => {
    expect(waitsInLoop('A', new Map([['A', ['B']], ['B', ['A']]]))).toBe(true)
    expect(waitsInLoop('A', new Map([['A', ['A']]]))).toBe(true)
    expect(waitsInLoop('A', new Map([['A', ['B']], ['B', ['C']]]))).toBe(false)
  })
})

describe('the scheduler and a task that depends on another (ADR-0139)', () => {
  let dir: string
  let store: EditionStore
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dep-sched-'))
    store = new EditionStore(join(dir, 'edition.json'))
    await store.setConfig('p1', {
      ...defaultProjectConfig(), enabled: true, requireEvidence: false, readyStates: ['ready'], integrationBranch: 'develop', maxActiveTasks: null,
      stateMap: { taken: 'in-progress', 'pr-opened': 'in-review', 'merged-integration': 'testing', promoted: 'done' }
    } as EditionProjectConfig)
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  const task = (id: string, text = 'do it'): SourceTask => ({ id, ref: { source: 'obsidian', vaultId: 'v', path: `Tasks/${id}.md` }, title: id, url: '', text })
  const judge: JudgePort = { sizeOf: async () => 'M', topics: async () => ({}) }
  const quota: QuotaPort = { remaining: async () => null, resetAt: async () => undefined, used: async () => null }
  const world = (ready: SourceTask[], notes: Record<string, { id: string; state: string } | undefined | 'boom'>) => {
    const started: { id: string; notes?: string[] }[] = []
    const asked: string[] = []
    const source: TaskSourcePort = {
      listReady: async () => ready,
      currentState: async () => 'ready',
      moveTo: async () => undefined,
      comment: async () => undefined,
      createFollowUp: async () => undefined,
      resolveDependency: async (_t, name) => {
        const hit = notes[name]
        if (hit === 'boom') throw new Error('vault gone')
        return hit ? { found: true, id: hit.id, state: hit.state } : { found: false }
      }
    }
    const runs: RunPort = {
      start: async (i) => (started.push({ id: i.task.id, ...(i.notes ? { notes: i.notes } : {}) }), { runId: `run-${i.task.id}` }),
      resume: async () => ({ runId: 'x' }), steer: async () => undefined, cancel: async () => undefined, status: async () => 'running'
    }
    const scheduler = createScheduler({ store, source: () => source, judge, quota, runs, paused: () => false, onStartFailure: async () => undefined, onNeedsAnswer: async (r, why) => void asked.push(`${r.taskId}: ${why}`) })
    return { scheduler, started, asked }
  }

  it('runs the dependency first and holds the task back, then runs it once the dependency is done', async () => {
    const dep = task('MR-002')
    const main = task('MR-003', 'Depende de: [[MR-002]]')
    const w = world([main, dep], { 'MR-002': { id: 'MR-002', state: 'ready' } })
    const first = await w.scheduler.evaluate()
    expect(w.started.map((s) => s.id)).toEqual(['MR-002'])
    expect(first.deferred).toEqual([{ projectId: 'p1', taskId: 'MR-003', reason: 'dependency' }])
    expect((await store.tasks('p1')).find((r) => r.taskId === 'MR-003')).toMatchObject({ phase: 'queued', reason: expect.stringMatching(/Waiting for "MR-002"/) })
    // The dependency is going on: still waiting.
    await w.scheduler.evaluate()
    expect(w.started.map((s) => s.id)).toEqual(['MR-002'])
    // It reached review (its row moved on and the note is no longer ready): the task goes, and says what it stood on.
    await store.upsertTask({ projectId: 'p1', taskId: 'MR-002', title: 'MR-002', phase: 'waiting-review' })
    const w2 = world([main], { 'MR-002': { id: 'MR-002', state: 'in-review' } })
    await w2.scheduler.evaluate()
    expect(w2.started).toEqual([{ id: 'MR-003', notes: [expect.stringMatching(/"MR-002".*"in-review"/)] }])
  })

  it('asks the person, once, when the note cannot be found, and goes ahead after the answer', async () => {
    const main = task('MR-003', 'Depende de: [[Nope]]')
    const w = world([main], {})
    await w.scheduler.evaluate()
    expect(w.started).toEqual([])
    expect(w.asked).toHaveLength(1)
    expect(w.asked[0]).toMatch(/^MR-003: Needs your answer: the note "Nope".*was not found/)
    await store.upsertTask({ projectId: 'p1', taskId: 'MR-003', title: 'MR-003', phase: 'queued' })
    await w.scheduler.evaluate()
    expect(w.started.map((s) => s.id)).toEqual(['MR-003'])
    expect(w.asked).toHaveLength(1)
  })

  it('does not look at a task that carries the confirming label', async () => {
    const main = { ...task('MR-003', 'Depende de: [[Nope]]'), labels: [DEPENDENCY_CONFIRMED_LABEL] }
    const w = world([main], {})
    await w.scheduler.evaluate()
    expect(w.started.map((s) => s.id)).toEqual(['MR-003'])
  })

  it('holds a task back, instead of starting blind, when the dependency cannot be read', async () => {
    const w = world([task('MR-003', 'Depende de: [[MR-002]]')], { 'MR-002': 'boom' })
    const result = await w.scheduler.evaluate()
    expect(w.started).toEqual([])
    expect(result.notes.join(' ')).toMatch(/could not be read/)
  })

  it('turns two tasks that wait for each other into a question', async () => {
    const a = task('A', 'Depende de: [[B]]')
    const b = task('B', 'Depende de: [[A]]')
    const w = world([a, b], { A: { id: 'A', state: 'ready' }, B: { id: 'B', state: 'ready' } })
    await w.scheduler.evaluate()
    expect(w.started).toEqual([])
    expect(w.asked.map((q) => q.slice(0, 2)).sort()).toEqual(['A:', 'B:'])
    expect(w.asked[0]).toMatch(/wait for each other/)
  })

  it('leaves tasks of a source that cannot look links up exactly as they were', async () => {
    const main = task('MR-003', 'Depende de: [[MR-002]]')
    const started: string[] = []
    const source: TaskSourcePort = { listReady: async () => [main], currentState: async () => 'ready', moveTo: async () => undefined, comment: async () => undefined, createFollowUp: async () => undefined }
    const runs: RunPort = { start: async (i) => (started.push(i.task.id), { runId: 'r' }), resume: async () => ({ runId: 'x' }), steer: async () => undefined, cancel: async () => undefined, status: async () => 'running' }
    await createScheduler({ store, source: () => source, judge, quota, runs, paused: () => false, onStartFailure: async () => undefined }).evaluate()
    expect(started).toEqual(['MR-003'])
  })
})

describe('resolving a link in a vault', () => {
  let dir: string
  let settings: ObsidianSettings
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dep-vault-'))
    await mkdir(join(dir, 'Tasks', 'Later'), { recursive: true })
    await writeFile(join(dir, 'Tasks', 'MR-002 - Explorar.md'), '---\nstatus: in-review\nassignee: Vasco\n---\nbody\n')
    await writeFile(join(dir, 'Tasks', 'Later', 'MR-009.md'), '---\nstatus: ready\n---\nbody\n')
    await mkdir(join(dir, 'Elsewhere'))
    await writeFile(join(dir, 'Elsewhere', 'Outside.md'), '---\nstatus: ready\n---\n')
    settings = { enabled: true, vaults: [{ id: 'v', name: 'V', path: dir }] } as ObsidianSettings
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('finds the note by its name under the tasks folder, as Obsidian does, and reads its state without writing', async () => {
    const client = new ObsidianEditionClient({ settings: async () => settings })
    const source = { vaultId: 'v', folder: 'Tasks', statusField: 'status' }
    expect(await client.resolveLink(source, 'mr-002 - explorar')).toMatchObject({ found: true, state: 'in-review', ref: { path: 'Tasks/MR-002 - Explorar.md' } })
    expect(await client.resolveLink(source, 'MR-009')).toMatchObject({ found: true, state: 'ready', ref: { path: 'Tasks/Later/MR-009.md' } })
    // A task that only says `Depende de: MR-002` finds the note by the key its title starts with, or by an `id:` field.
    expect(await client.resolveLink(source, 'MR-002')).toMatchObject({ found: true, ref: { path: 'Tasks/MR-002 - Explorar.md' } })
    await writeFile(join(dir, 'Tasks', 'Plain title.md'), '---\nid: MR-077\nstatus: done\n---\n')
    expect(await client.resolveLink(source, 'MR-077')).toMatchObject({ found: true, state: 'done', ref: { path: 'Tasks/Plain title.md' } })
    expect(await client.resolveLink(source, 'MR-00')).toEqual({ found: false })
    expect(await client.resolveLink(source, 'Outside')).toEqual({ found: false })
    expect(await client.resolveLink(source, 'Nope')).toEqual({ found: false })
  })
})

describe('premises and what a pull request says it stood on', () => {
  const answer = (json: string) => `Map of the code.\n\n\`\`\`premises\n${json}\n\`\`\`\n`
  it('reads the premises block, capped, and never fails on a bad one', () => {
    expect(parsePremises(answer('{"missing":["MR-002 is not in the repo"],"ambiguous":["explore means the swipe page"]}'))).toEqual({ missing: ['MR-002 is not in the repo'], ambiguous: ['explore means the swipe page'] })
    expect(parsePremises(answer('not json'))).toEqual({ missing: [], ambiguous: [] })
    expect(parsePremises('no block at all')).toEqual({ missing: [], ambiguous: [] })
    expect(parsePremises(answer(JSON.stringify({ missing: Array.from({ length: 20 }, (_, n) => `m${n}\u0007${'x'.repeat(400)}`) }))).missing).toHaveLength(6)
    expect(mergePremises([answer('{"missing":["a"]}'), answer('{"missing":["A","b"]}')]).missing).toEqual(['a', 'b'])
  })
  it('puts the notes the app wrote and what the readers could not confirm in the run, for the pull request', () => {
    const f = buildTaskFactory({
      projectId: 'p1', worktreeRoot: join(tmpdir(), 'wt'), projectPath: tmpdir(), config: { ...defaultProjectConfig(), integrationBranch: 'develop' },
      commands: { install: [], lint: [], test: ['npm', 'test'], source: 'package.json' }, task: { id: 'MR-003', title: 'Filtros' }, size: 'L', budgetAllows: true,
      notes: ['Depends on "MR-002", which was "in-review" at the start: its changes may not be in the base branch yet.', 'two\nlines']
    })
    expect(beforeStartNotes(f.description)).toHaveLength(2)
    const run = {
      factory: f,
      stepRuns: [
        { stepId: 'explore_1', status: 'succeeded', output: answer('{"missing":["The lists MR-002 builds"],"ambiguous":[]}') },
        { stepId: 'explore_2', status: 'failed', output: answer('{"missing":["ignored"]}') }
      ]
    } as unknown as Run
    expect(premisesOfRun(run)).toEqual([
      expect.stringMatching(/Depends on "MR-002"/),
      'two lines',
      'Not found in the project: The lists MR-002 builds'
    ])
  })
})

describe('the factory after ADR-0139', () => {
  const input = (over = {}) => ({
    projectId: 'p1', worktreeRoot: join(tmpdir(), 'wt'), projectPath: tmpdir(), config: { ...defaultProjectConfig(), integrationBranch: 'develop' },
    commands: { install: [], lint: [], test: ['npm', 'test'], source: 'package.json' }, task: { id: 'T-1', title: 'T' }, size: 'L' as const, budgetAllows: true, ...over
  })
  const stepsOf = (size: 'M' | 'L' | 'XL') => buildTaskFactory(input({ size })).steps
  it('lets the slice plan read the readers’ map, and plans up to six slices for XL only (ADR-0142)', () => {
    const plan = (size: 'L' | 'XL') => stepsOf(size).find((s) => s.id === 'slices')?.prompt ?? ''
    expect(plan('XL')).toContain('{{steps.explore.output}}')
    expect(plan('XL')).toMatch(/2 to 6 slices/)
    expect(plan('XL')).toMatch(/Plan only what the task text asks for/)
    expect(plan('L')).toBe('')
    expect(stepsOf('L').find((s) => s.id === 'implement')?.prompt).toContain('{{steps.explore.output}}')
    expect(buildTaskFactory(input({ budgetAllows: false, size: 'XL' })).steps.find((s) => s.id === 'slices')?.prompt).not.toContain('{{steps.explore.output}}')
  })
  it('asks the first reader for the premises block', () => {
    const readers = stepsOf('L').find((s) => s.id === 'explore')?.steps ?? []
    expect(readers[0]?.prompt).toContain('fenced block named premises')
    expect(readers[1]?.prompt ?? '').not.toContain('premises')
  })
  it('reviews code on the middle tier except for an XL task', () => {
    const tier = (size: 'M' | 'L' | 'XL') => (stepsOf(size).find((s) => s.id === 'verify')?.steps ?? []).flatMap((s) => (s.kind === 'parallel' ? (s.steps ?? []) : [s])).find((s) => s.id === 'review')?.tier
    expect(tier('M')).toBe('balanced')
    expect(tier('L')).toBe('balanced')
    expect(tier('XL')).toBe('strong')
    expect(tierForRole(reviewRoleFor('XL'))).toBe('strong')
  })
  it('asks the coverage review to check where the change was made', () => {
    const verify = stepsOf('M').find((s) => s.id === 'verify')
    const acceptance = verify?.steps?.find((s) => s.id === 'acceptance')
    expect(acceptance?.prompt).toMatch(/made where the task says/)
  })
})

describe('other trackers (ADR-0139)', () => {
  const fake = (answer: (call: { url: string; body?: any }) => unknown, status = 200) => {
    const calls: { url: string; body?: any }[] = []
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const call = { url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined }
      calls.push(call)
      return new Response(JSON.stringify(answer(call)), { status, headers: { 'content-type': 'application/json' } })
    }
    return { calls, fetch }
  }
  const linear = (fetch: typeof globalThis.fetch) => new LinearEditionClient({ settings: async () => ({ enabled: true, apiUrl: 'https://api.linear.app', teamKeys: [] }), token: async () => 'lin_api_abcdefghijklmnop', fetch })
  const notion = (fetch: typeof globalThis.fetch) => new NotionEditionClient({ settings: async () => ({ enabled: true, apiUrl: 'https://api.notion.com/v1', databaseId: 'b'.repeat(32), parentPageId: undefined }), token: async () => 'secret_abcdefghijklmnop', fetch })
  const PAGE = 'a'.repeat(32)

  it('reads issue keys on a "depends on" line, besides links, and merges what the tracker records', () => {
    expect(parseDependencies('Depends on ENG-12 and [[Plan]], ENG-14.\nSee ENG-99 too.')).toEqual(['Plan', 'ENG-12', 'ENG-14'])
    expect(parseDependencies('Depende de: [[MR-002 - Explorar]]')).toEqual(['MR-002 - Explorar'])
    expect(mergeDependencyNames(['ENG-1', 'eng-2'], ['ENG-2', 'ENG-3'])).toEqual(['ENG-1', 'eng-2', 'ENG-3'])
  })

  it('Linear: finds the issues that block one, and an issue named by its key, reading only', async () => {
    const f = fake((call) =>
      call.body.query.includes('inverseRelations')
        ? { data: { issue: { inverseRelations: { nodes: [{ type: 'blocks', issue: { identifier: 'ENG-1' } }, { type: 'related', issue: { identifier: 'ENG-2' } }, { type: 'blocks', issue: { identifier: 'bad key' } }] } } } }
        : { data: { issue: call.body.variables.id === 'ENG-1' ? { title: 'Paginate', state: { name: 'Ready' } } : null } }
    )
    const l = linear(f.fetch)
    expect(await l.blockersOf('ENG-9')).toEqual(['ENG-1'])
    expect(await l.lookup('ENG-1')).toEqual({ found: true, title: 'Paginate', state: 'Ready' })
    expect(await l.lookup('ENG-5')).toEqual({ found: false })
    expect(await l.lookup('not a key')).toEqual({ found: false })
    expect(f.calls.every((c) => !c.body.query.includes('mutation'))).toBe(true)
    expect(f.calls[0]?.body.variables).toEqual({ id: 'ENG-9' })
  })

  it('Linear: an issue that does not exist is "not found", and any other failure is an error', async () => {
    const gone = fake(() => ({ errors: [{ message: 'Entity not found: Issue' }] }))
    expect(await linear(gone.fetch).lookup('ENG-404')).toEqual({ found: false })
    const refused = fake(() => ({ errors: [{ message: 'forbidden' }] }))
    await expect(linear(refused.fetch).lookup('ENG-1')).rejects.toThrow(/refused/)
  })

  it('Notion: reads the pages in a "depends on" relation, and a page by its status', async () => {
    const dep = 'c'.repeat(32)
    const f = fake((call) =>
      call.url.endsWith(PAGE.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5'))
        ? { properties: { Name: { type: 'title' }, 'Depends on': { type: 'relation', relation: [{ id: dep }, { id: 'nope' }] }, Related: { type: 'relation', relation: [{ id: 'd'.repeat(32) }] } } }
        : { properties: { Name: { type: 'title', title: [{ plain_text: 'Lists ' }, { plain_text: 'without a limit' }] }, Status: { type: 'status', status: { name: 'In review' } } } }
    )
    const n = notion(f.fetch)
    expect(await n.dependencyPages(PAGE)).toEqual([dep])
    expect(await n.lookupPage(dep, 'Status')).toEqual({ found: true, title: 'Lists without a limit', state: 'In review' })
    expect(await n.lookupPage('not-an-id', 'Status')).toEqual({ found: false })
  })

  it('the scheduler counts what the tracker records, and a failing relation read holds nothing back', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dep-other-'))
    try {
      const store = new EditionStore(join(dir, 'edition.json'))
      await store.setConfig('p1', { ...defaultProjectConfig(), enabled: true, requireEvidence: false, readyStates: ['Ready'], integrationBranch: 'develop', maxActiveTasks: null, stateMap: {} } as EditionProjectConfig)
      const mk = (id: string): SourceTask => ({ id, ref: { source: 'linear', id }, title: id, url: 'https://linear.app/x', text: 'no dependency line here' })
      const started: string[] = []
      const run = (declared: (t: { id: string }) => Promise<string[]>, ready: SourceTask[]) =>
        createScheduler({
          store,
          source: () => ({
            listReady: async () => ready, currentState: async () => 'Ready', moveTo: async () => undefined, comment: async () => undefined, createFollowUp: async () => undefined,
            declaredDependencies: declared,
            resolveDependency: async (_t, name) => ({ found: true, id: name, state: 'Ready', title: 'Paginate' })
          }),
          judge: { sizeOf: async () => 'M', topics: async () => ({}) },
          quota: { remaining: async () => null, resetAt: async () => undefined, used: async () => null },
          runs: { start: async (i) => (started.push(i.task.id), { runId: `r-${i.task.id}` }), resume: async () => ({ runId: 'x' }), steer: async () => undefined, cancel: async () => undefined, status: async () => 'running' },
          paused: () => false, onStartFailure: async () => undefined
        }).evaluate()
      // ENG-2 is blocked by ENG-1 (a relation, not text): ENG-1 runs first and ENG-2 waits.
      await run(async (t) => (t.id === 'ENG-2' ? ['ENG-1'] : []), [mk('ENG-2'), mk('ENG-1')])
      expect(started).toEqual(['ENG-1'])
      expect((await store.tasks('p1')).find((r) => r.taskId === 'ENG-2')?.reason).toMatch(/Waiting for "ENG-1 Paginate"/)
      // A relation that cannot be read means none known: the other task is not held back.
      await run(async () => Promise.reject(new Error('Linear is down')), [mk('ENG-3')])
      expect(started).toEqual(['ENG-1', 'ENG-3'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
