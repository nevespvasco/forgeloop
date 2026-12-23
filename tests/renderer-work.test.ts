import { describe, expect, it } from 'vitest'
import type { Factory, IntegrationsSettings, Run, RunEvent, RunSummary, WorkItem, WorkOrigin } from '@shared/domain'
import { IntegrationsSettingsSchema } from '@shared/domain'
import { boardColumns, BOARD_LIMIT, columnOf, liveInProject, overlayLive, reuseSummary, summaryOfLive } from '../src/renderer/src/lib/board'
import { publishChoices } from '../src/renderer/src/lib/publish'
import { reduceRunEvent } from '../src/renderer/src/lib/runReducer'
import { describeEvent, eventTone } from '../src/renderer/src/features/history/auditDetails'
import { parseHash, routePath, type Route } from '../src/renderer/src/lib/router'
import { BASE_VARIABLES, lintTemplate } from '../src/renderer/src/lib/templateLint'
import {
  apiUrlProblem,
  defaultFactoryId,
  workStateTone,
  defaultTask,
  filterWorkItems,
  groupWorkItems,
  parseOwners,
  primaryReason,
  runRequestId,
  tokenEstimateLabel
} from '../src/renderer/src/lib/work'

const pr = (number: number, extra: Partial<WorkItem> = {}): WorkItem => ({
  ref: { source: 'github', repo: 'acme/api', number, kind: 'pr' },
  title: `PR ${number}`,
  url: `https://github.com/acme/api/pull/${number}`,
  state: 'open',
  reasons: ['review-requested'],
  labels: [],
  updatedAt: number,
  ...extra
})
const page = (id: string, extra: Partial<WorkItem> = {}): WorkItem => ({
  ref: { source: 'notion', pageId: id.padEnd(32, '0') },
  title: `Page ${id}`,
  url: `https://www.notion.so/${id}`,
  state: 'In progress',
  reasons: ['board'],
  labels: [],
  updatedAt: 1,
  ...extra
})

describe('work inbox', () => {
  it('lists an item once, under its first reason, newest first', () => {
    const items = [
      pr(1, { reasons: ['mentioned', 'assigned'], title: 'Both' }),
      pr(2, { reasons: ['review-requested'] }),
      pr(3, { reasons: ['review-requested'] }),
      page('a')
    ]
    const groups = groupWorkItems(items)
    expect(groups.map((g) => g.reason)).toEqual(['review-requested', 'assigned', 'board'])
    expect(groups[0]?.items.map((i) => i.ref)).toEqual([items[2]?.ref, items[1]?.ref])
    expect(groups[1]?.items[0]?.title).toBe('Both')
    expect(groupWorkItems([])).toEqual([])
  })

  it('falls back to mentions when an item has no known reason', () => {
    expect(primaryReason({ reasons: [] })).toBe('mentioned')
  })

  it('filters by source and by words in the title, repository, labels, author or number', () => {
    const items = [pr(12, { title: 'Rate limiting', labels: ['backend'], author: 'priya' }), page('b', { title: 'Launch checklist', container: 'Roadmap' })]
    expect(filterWorkItems(items, { sources: new Set(['notion']) }).map((i) => i.title)).toEqual(['Launch checklist'])
    expect(filterWorkItems(items, { sources: new Set() })).toHaveLength(2)
    expect(filterWorkItems(items, { text: 'BACKEND priya' })).toHaveLength(1)
    expect(filterWorkItems(items, { text: 'acme/api#12' })).toHaveLength(1)
    expect(filterWorkItems(items, { text: 'roadmap launch' })).toHaveLength(1)
    expect(filterWorkItems(items, { text: 'nothing like this' })).toHaveLength(0)
  })

  it('picks the factory made from the right template, else the first one', () => {
    const factory = (id: string, templateId?: string) => ({ id, templateId }) as Factory
    const all = [factory('a'), factory('b', 'work-on-issue'), factory('c', 'review-pull-request')]
    expect(defaultFactoryId({ source: 'github', repo: 'a/b', number: 1, kind: 'pr' }, all)).toBe('c')
    expect(defaultFactoryId({ source: 'github', repo: 'a/b', number: 1, kind: 'issue' }, all)).toBe('b')
    expect(defaultFactoryId({ source: 'notion', pageId: 'x'.repeat(32) }, all)).toBe('b')
    expect(defaultFactoryId({ source: 'github', repo: 'a/b', number: 1, kind: 'pr' }, [factory('a')])).toBe('a')
    expect(defaultFactoryId({ source: 'github', repo: 'a/b', number: 1, kind: 'pr' }, [])).toBeUndefined()
  })

  it('writes a one-line task and clips very long titles', () => {
    expect(defaultTask(pr(42, { title: 'Add  rate\nlimiting' }))).toBe('Review pull request acme/api#42: Add rate limiting')
    expect(defaultTask({ ref: { source: 'github', repo: 'acme/api', number: 7, kind: 'issue' }, title: '' })).toBe('Work on issue acme/api#7')
    expect(defaultTask(pr(1, { title: 'x'.repeat(500) })).length).toBeLessThanOrEqual(140)
  })

  it('only accepts https endpoints, or plain http on this machine', () => {
    expect(apiUrlProblem('https://api.github.com')).toBeUndefined()
    expect(apiUrlProblem('https://ghe.example.com/api/v3')).toBeUndefined()
    expect(apiUrlProblem('http://localhost:8080/v1')).toBeUndefined()
    expect(apiUrlProblem('http://127.0.0.1:9')).toBeUndefined()
    expect(apiUrlProblem('http://api.github.com')).toMatch(/https/)
    expect(apiUrlProblem('ftp://x')).toMatch(/https/)
    expect(apiUrlProblem('not a url')).toMatch(/valid/)
    expect(apiUrlProblem('  ')).toMatch(/Enter/)
  })

  it('parses owners and sizes the model text', () => {
    expect(parseOwners('acme, @tools  acme,\nweb')).toEqual(['acme', 'tools', 'web'])
    expect(parseOwners('')).toEqual([])
    expect(tokenEstimateLabel(400)).toBe('~100 tokens')
    expect(tokenEstimateLabel(8000)).toBe('~2.0k tokens')
  })
})

describe('runs board', () => {
  const run = (id: string, status: RunSummary['status'], startedAt: number): RunSummary => ({
    id,
    factoryId: 'f',
    factoryName: 'F',
    status,
    startedAt,
    usage: { inputTokens: 0, outputTokens: 0 },
    input: '',
    stepCount: 0,
    models: []
  })

  it('maps every status to a column', () => {
    expect(columnOf('awaiting-approval')).toBe('needs-you')
    expect(columnOf('running')).toBe('running')
    expect(columnOf('failed')).toBe('failed')
    expect(columnOf('succeeded')).toBe('done')
    // A stopped run can be resumed, so it sits with the failed ones and is not mistaken for finished work.
    expect(columnOf('cancelled')).toBe('failed')
  })

  it('titles the failed column so a stopped run does not look like a failure', () => {
    const failed = boardColumns([run('c', 'cancelled', 1)]).find((c) => c.id === 'failed')
    expect(failed?.title).toBe('Failed or stopped')
    expect(failed?.runs.map((r) => r.id)).toEqual(['c'])
  })

  it('limits the finished columns but never the active ones', () => {
    const many = Array.from({ length: BOARD_LIMIT + 5 }, (_, i) => run(`d${i}`, 'succeeded', i))
    const active = Array.from({ length: BOARD_LIMIT + 2 }, (_, i) => run(`r${i}`, 'running', i))
    const columns = boardColumns([...many, ...active, run('w', 'awaiting-approval', 1), run('x', 'failed', 2)])
    const byId = Object.fromEntries(columns.map((c) => [c.id, c]))
    expect(columns.map((c) => c.id)).toEqual(['needs-you', 'running', 'failed', 'done'])
    expect(byId['done']?.runs).toHaveLength(BOARD_LIMIT)
    expect(byId['done']?.total).toBe(BOARD_LIMIT + 5)
    expect(byId['done']?.runs[0]?.id).toBe(`d${BOARD_LIMIT + 4}`)
    expect(byId['running']?.runs).toHaveLength(BOARD_LIMIT + 2)
    expect(byId['needs-you']?.runs.map((r) => r.id)).toEqual(['w'])
  })

  it('lets live state win over the list and adds runs the list has not seen yet', () => {
    const live = {
      a: summaryOfLive({ id: 'a', factoryId: 'f', factoryName: 'F', input: 'hi', status: 'awaiting-approval', startedAt: 5, stepRuns: [], usage: { inputTokens: 1, outputTokens: 1 } } as unknown as Run),
      b: summaryOfLive({ id: 'b', factoryId: 'f', factoryName: 'F', input: 'new', status: 'running', startedAt: 9, stepRuns: [], usage: { inputTokens: 0, outputTokens: 0 } } as unknown as Run)
    }
    const merged = overlayLive([run('a', 'running', 5)], live)
    expect(merged.find((r) => r.id === 'a')?.status).toBe('awaiting-approval')
    expect(merged.map((r) => r.id).sort()).toEqual(['a', 'b'])
  })

  it('leaves out a run that ended and is not in the list: it was archived or deleted', () => {
    expect(overlayLive([run('a', 'succeeded', 5)], { gone: run('gone', 'succeeded', 9) }).map((r) => r.id)).toEqual(['a'])
  })

  it('keeps only the live runs of the chosen project, found through their factory', () => {
    const live = {
      a: { ...run('a', 'running', 1), factoryId: 'f1' },
      b: { ...run('b', 'running', 2), factoryId: 'f2' },
      c: { ...run('c', 'running', 3), factoryId: 'gone' }
    }
    const projects = new Map([['f1', 'p1'], ['f2', 'p2']])
    expect(Object.keys(liveInProject(live, 'p1', projects))).toEqual(['a'])
    expect(Object.keys(liveInProject(live, '', projects)).sort()).toEqual(['a', 'b', 'c'])
  })
})

describe('reuseSummary', () => {
  const base = { id: 'a', factoryId: 'f', factoryName: 'F', input: 'hi', status: 'running', startedAt: 5, stepRuns: [{ output: 'x' }], usage: { inputTokens: 1, outputTokens: 1 } }
  const asRun = (patch: object = {}): Run => ({ ...base, ...patch }) as unknown as Run

  it('returns the same object while only streamed step output changes', () => {
    const r = asRun()
    const prev = summaryOfLive(r)
    // A delta rebuilds `stepRuns` with longer output but keeps the usage reference and the step count.
    const streamed = { ...r, stepRuns: [{ output: 'x and a lot more text' }] } as unknown as Run
    expect(reuseSummary(prev, streamed)).toBe(prev)
  })

  it('returns a new summary when status, usage or step count change', () => {
    const r = asRun()
    const prev = summaryOfLive(r)
    expect(reuseSummary(prev, { ...r, status: 'succeeded' } as Run)).not.toBe(prev)
    expect(reuseSummary(prev, { ...r, usage: { inputTokens: 2, outputTokens: 2 } } as Run)).not.toBe(prev)
    expect(reuseSummary(prev, { ...r, stepRuns: [{}, {}] } as unknown as Run)).not.toBe(prev)
  })
})

describe('publish choices', () => {
  const settings = (patch: { github?: boolean; notion?: boolean; parent?: string; linear?: boolean; slack?: boolean }): IntegrationsSettings =>
    IntegrationsSettingsSchema.parse({ github: { enabled: patch.github ?? false }, notion: { enabled: patch.notion ?? false, parentPageId: patch.parent }, linear: { enabled: patch.linear ?? false }, slack: { enabled: patch.slack ?? false } })
  const github: WorkOrigin = { ref: { source: 'github', repo: 'acme/api', number: 3, kind: 'pr' }, title: 't', url: 'https://github.com/acme/api/pull/3' }
  const notion: WorkOrigin = { ref: { source: 'notion', pageId: 'a'.repeat(32) }, title: 't', url: 'https://www.notion.so/x' }

  it('offers a comment on the origin and disables it until GitHub is on', () => {
    const [comment] = publishChoices(github, settings({}))
    expect(comment).toMatchObject({ id: 'github-comment', label: 'Comment on acme/api#3', target: { kind: 'github-comment', repo: 'acme/api', number: 3 } })
    expect(comment?.disabledReason).toMatch(/GitHub/)
    expect(publishChoices(github, settings({ github: true }))[0]?.disabledReason).toBeUndefined()
  })

  it('offers an append for Notion origins and a new page everywhere', () => {
    const choices = publishChoices(notion, settings({ notion: true, slack: true, parent: 'p'.repeat(32) }))
    expect(choices.map((c) => c.id)).toEqual(['notion-append', 'notion-page', 'slack-message', 'obsidian-note'])
    expect(choices.filter((c) => c.id !== 'obsidian-note').every((c) => c.disabledReason === undefined)).toBe(true)
    expect(choices.at(-1)?.disabledReason).toMatch(/Obsidian/)
    const noParent = publishChoices(undefined, settings({ notion: true }))
    expect(noParent.map((c) => c.id)).toEqual(['notion-page', 'slack-message', 'obsidian-note'])
    expect(noParent[0]?.disabledReason).toMatch(/parent page/)
  })

  it('offers a Linear comment on a Linear origin and Slack for any run, each disabled until its switch is on', () => {
    const linear: WorkOrigin = { ref: { source: 'linear', id: 'ENG-12' }, title: 't', url: 'https://linear.app/a/issue/ENG-12' }
    const off = publishChoices(linear, settings({}))
    expect(off.map((c) => c.id)).toEqual(['linear-comment', 'notion-page', 'slack-message', 'obsidian-note'])
    expect(off[0]).toMatchObject({ label: 'Comment on ENG-12', target: { kind: 'linear-comment', issue: 'ENG-12' } })
    expect(off[0]?.disabledReason).toMatch(/Linear/)
    expect(off[2]?.disabledReason).toMatch(/Slack/)
    const on = publishChoices(linear, settings({ linear: true, slack: true }))
    expect([on[0], on[2]].every((c) => c?.disabledReason === undefined)).toBe(true)
  })
})

describe('publish choices for Obsidian', () => {
  const withVaults = (vaults: Array<{ id: string; name: string }>, enabled = true) =>
    IntegrationsSettingsSchema.parse({ obsidian: { enabled, vaults: vaults.map((v) => ({ ...v, path: `/v/${v.id}` })) } })

  it('offers one note per vault, named by the vault when there are several', () => {
    expect(publishChoices(undefined, withVaults([{ id: 'a', name: 'Alpha' }])).filter((c) => c.target.kind === 'obsidian-note')).toMatchObject([
      { label: 'Save as a new Obsidian note', target: { kind: 'obsidian-note', vaultId: 'a' } }
    ])
    const two = publishChoices(undefined, withVaults([{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }])).filter((c) => c.target.kind === 'obsidian-note')
    expect(two.map((c) => c.label)).toEqual(['Save as a new note in Alpha', 'Save as a new note in Beta'])
    expect(two.every((c) => c.disabledReason === undefined)).toBe(true)
  })

  it('shows one greyed-out entry, saying what to do, until Obsidian is on and has a vault', () => {
    expect(publishChoices(undefined, withVaults([], false)).at(-1)?.disabledReason).toMatch(/Turn on Obsidian/)
    expect(publishChoices(undefined, withVaults([], true)).at(-1)?.disabledReason).toMatch(/Add a vault/)
  })
})

describe('routes, events and lint for the new pages', () => {
  it('round-trips the work page and the integrations section', () => {
    const routes: Route[] = [{ page: 'work' }, { page: 'settings', section: 'integrations' }]
    for (const route of routes) expect(parseHash(`#${routePath(route)}`)).toEqual(route)
    expect(parseHash('#/work/nope')).toEqual({ page: 'work' })
  })

  it('records a published step without changing the run', () => {
    const event = { seq: 4, ts: 1, runId: 'r', type: 'integration.published', destination: 'acme/api#3', url: 'https://github.com/x', bytes: 2048, path: 'review' } as RunEvent
    expect(reduceRunEvent(undefined, event)).toBeUndefined()
    const live = { run: { id: 'r' }, gates: {} } as unknown as NonNullable<Parameters<typeof reduceRunEvent>[0]>
    expect(reduceRunEvent(live, event)).toBe(live)
    expect(describeEvent(event)).toBe('acme/api#3 · 2.0 KB · review')
    expect(eventTone(event)).toBe('success')
  })

  it('knows the {{item}} variable', () => {
    expect(BASE_VARIABLES.some((v) => v.name === 'item')).toBe(true)
    const ctx = { currentId: 's', earlierStepIds: new Set<string>(), allStepIds: new Set(['s']), inLoop: false }
    expect(lintTemplate('Review {{item}}', ctx)).toEqual([])
  })
})

describe('run request ids', () => {
  const ref = { source: 'github', repo: 'acme/api', number: 42, kind: 'pr' } as const

  it('are stable for one start (double click, retry) and differ for every new intent', () => {
    expect(runRequestId(ref, 'abc1')).toBe(runRequestId(ref, 'abc1'))
    expect(runRequestId(ref, 'abc1')).not.toBe(runRequestId(ref, 'xyz1'))
    expect(runRequestId(ref, 'abc1')).not.toBe(runRequestId(ref, 'abc2'))
    expect(runRequestId({ ...ref, number: 43 }, 'abc1')).not.toBe(runRequestId(ref, 'abc1'))
  })

  it('stay inside the contract: tame characters, at most 100', () => {
    for (const r of [ref, { source: 'github', repo: `${'o'.repeat(100)}/${'n'.repeat(100)}`, number: 7, kind: 'issue' } as const, { source: 'notion', pageId: 'a'.repeat(32) } as const]) {
      const id = runRequestId(r, 'nonce0')
      expect(id).toMatch(/^[\w.:-]{1,100}$/)
    }
  })
})

describe('workStateTone', () => {
  it('gives list and detail the same tone for one state', () => {
    expect(workStateTone({ state: 'Open' })).toBe('success')
    expect(workStateTone({ state: 'In progress' })).toBe('success')
    expect(workStateTone({ state: 'merged' })).toBe('accent')
    expect(workStateTone({ state: 'Done' })).toBe('neutral')
    expect(workStateTone({ state: 'Blocked' })).toBe('info')
  })
})
