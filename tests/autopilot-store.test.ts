import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AutopilotRecordSchema, autopilotKey } from '../src/shared/autopilot'
import { AUTOPILOT_MIN_INTERVAL_MINUTES, notionFilterProblem } from '../src/shared/autopilot-helpers'
import { AutopilotConfigSchema, ProjectSchema } from '../src/shared/domain'
import { AutopilotStore, MAX_AUTOPILOT_RECORDS } from '../src/core/autopilot/store'

const page = (n: number) => ({ source: 'notion' as const, pageId: `${String(n).padStart(8, '0')}111122223333444444444444` })

describe('autopilot store (ADR-0085)', () => {
  let dir: string
  let file: string
  let clock: number
  let store: AutopilotStore
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'autopilot-'))
    file = join(dir, 'autopilot.json')
    clock = 1000
    store = new AutopilotStore(file, () => ++clock)
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('claims a task once: a second claim, even with the id spelled with dashes, finds the record', async () => {
    const first = await store.claim({ projectId: 'p1', ref: page(1), title: 'Fix login' })
    expect(first.outcome).toBe('claimed')
    expect(first.record).toMatchObject({ state: 'running', title: 'Fix login', categories: [] })
    const dashed = { source: 'notion' as const, pageId: '00000001-1111-2222-3333-444444444444' }
    expect((await store.claim({ projectId: 'p1', ref: dashed, title: 'Fix login' })).outcome).toBe('exists')
    expect(await store.list()).toHaveLength(1)
  })

  it('holds one slot per project: busy while another task runs, free again once it finishes', async () => {
    await store.claim({ projectId: 'p1', ref: page(1), title: 'a' })
    expect((await store.claim({ projectId: 'p1', ref: page(2), title: 'b' })).outcome).toBe('busy')
    expect((await store.claim({ projectId: 'p2', ref: page(2), title: 'b' })).outcome).toBe('claimed')
    await store.update('p1', page(1), { state: 'waiting-checks' })
    expect((await store.claim({ projectId: 'p1', ref: page(2), title: 'b' })).outcome).toBe('busy')
    await store.update('p1', page(1), { state: 'green' })
    expect((await store.claim({ projectId: 'p1', ref: page(2), title: 'b' })).outcome).toBe('claimed')
  })

  it('lets only one of many simultaneous claims win', async () => {
    const outcomes = await Promise.all([1, 2, 3, 4, 5].map((n) => store.claim({ projectId: 'p1', ref: page(n), title: `t${n}` })))
    expect(outcomes.filter((o) => o.outcome === 'claimed')).toHaveLength(1)
    expect(await store.list('p1')).toHaveLength(1)
  })

  it('updates a record but never its project, task or creation time', async () => {
    const { record } = await store.claim({ projectId: 'p1', ref: page(1), title: 'a' })
    const updated = await store.update('p1', page(1), { state: 'not-good-enough', reason: 'security left open', categories: ['baseline', 'security'], projectId: 'p9', createdAt: 1 } as never)
    expect(updated).toMatchObject({ projectId: 'p1', createdAt: record?.createdAt, state: 'not-good-enough', categories: ['baseline', 'security'] })
    expect(updated?.updatedAt).toBeGreaterThan(record?.updatedAt ?? 0)
    await expect(store.update('p1', page(1), { state: 'bogus' } as never)).rejects.toThrow(/not valid/)
    expect(await store.update('p1', page(7), { state: 'failed' })).toBeUndefined()
  })

  it('forgets a finished task on retry, and refuses to forget one in progress', async () => {
    await store.claim({ projectId: 'p1', ref: page(1), title: 'a' })
    expect(await store.clear('p1', page(1))).toBe('active')
    await store.update('p1', page(1), { state: 'failed', reason: 'a step failed' })
    expect(await store.clear('p1', page(1))).toBe('cleared')
    expect(await store.clear('p1', page(1))).toBe('missing')
    expect((await store.claim({ projectId: 'p1', ref: page(1), title: 'a' })).outcome).toBe('claimed')
  })

  it('drops a damaged entry or file without breaking the others, and keeps the file valid JSON', async () => {
    await store.claim({ projectId: 'p1', ref: page(1), title: 'a' })
    const stored = JSON.parse(await readFile(file, 'utf8')) as unknown[]
    await writeFile(file, JSON.stringify([...stored, { projectId: 'p1', state: 'nonsense' }, 'x']))
    expect(await store.list()).toHaveLength(1)
    await writeFile(file, '{ not json')
    expect(await store.list()).toEqual([])
  })

  it('keeps the file within its cap by dropping the oldest finished records, never an active one', async () => {
    const at = 1
    const rows = Array.from({ length: MAX_AUTOPILOT_RECORDS }, (_, i) =>
      AutopilotRecordSchema.parse({ projectId: `old${i}`, ref: page(i + 10), title: '', state: i === 0 ? 'running' : 'green', createdAt: at + i, updatedAt: at + i })
    )
    await writeFile(file, JSON.stringify(rows))
    expect((await store.claim({ projectId: 'new', ref: page(1), title: 'n' })).outcome).toBe('claimed')
    const all = await store.list()
    expect(all).toHaveLength(MAX_AUTOPILOT_RECORDS)
    expect(all.some((r) => r.projectId === 'old0')).toBe(true)
    expect(all.some((r) => r.projectId === 'old1')).toBe(false)
  })

  it('keys a record by project and the same task however the id is spelled', () => {
    expect(autopilotKey('p', page(1))).toBe(autopilotKey('p', { source: 'notion', pageId: '00000001-1111-2222-3333-444444444444' }))
    expect(autopilotKey('p', page(1))).not.toBe(autopilotKey('q', page(1)))
  })
})

describe('autopilot settings (ADR-0085)', () => {
  const base = { id: 'p', name: 'P', path: '/tmp/p', createdAt: 1, updatedAt: 1 }

  it('is absent unless set, and off with a 30 minute interval when only started', () => {
    expect(ProjectSchema.parse(base).autopilot).toBeUndefined()
    expect(AutopilotConfigSchema.parse({})).toEqual({ enabled: false, source: 'notion', intervalMinutes: 30 })
  })

  it('refuses an interval under the minimum and a malformed user id or ready list', () => {
    expect(AutopilotConfigSchema.safeParse({ intervalMinutes: AUTOPILOT_MIN_INTERVAL_MINUTES - 1 }).success).toBe(false)
    const notion = { assigneeProperty: 'Owner', assigneeUserId: 'dddddddd111122223333444444444444', statusProperty: 'Status', readyValues: ['Ready'] }
    expect(AutopilotConfigSchema.safeParse({ notion }).success).toBe(true)
    expect(AutopilotConfigSchema.safeParse({ notion: { ...notion, assigneeUserId: 'me' } }).success).toBe(false)
    expect(AutopilotConfigSchema.safeParse({ notion: { ...notion, readyValues: [] } }).success).toBe(false)
  })

  it('names what is missing from a filter', () => {
    const ok = { assigneeProperty: 'Owner', assigneeUserId: 'dddddddd111122223333444444444444', statusProperty: 'Status', readyValues: ['Ready'] }
    expect(notionFilterProblem(ok)).toBeUndefined()
    expect(notionFilterProblem(undefined)).toMatch(/whose tasks/)
    expect(notionFilterProblem({ ...ok, assigneeProperty: ' ' })).toMatch(/people property/)
    expect(notionFilterProblem({ ...ok, assigneeUserId: 'x' })).toMatch(/Notion user/)
    expect(notionFilterProblem({ ...ok, statusProperty: '' })).toMatch(/status property/)
    expect(notionFilterProblem({ ...ok, readyValues: [' '] })).toMatch(/at least one/)
    expect(notionFilterProblem({ ...ok, readyValues: Array.from({ length: 11 }, (_, i) => `s${i}`) })).toMatch(/at most 10/)
  })
})
