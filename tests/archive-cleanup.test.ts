import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { StepSchema } from '../src/shared/domain'
import { exportFactory, importFactory } from '../src/core/portability'
import { buildProjectTree, selectRange, toggleSelection } from '../src/renderer/src/lib/projectTree'
import { harness, type Harness } from './service-harness'

/** Archiving and cleaning up (ADR-0044): runs, factories and projects can be archived or deleted, never while a run is active. */

const servers: Server[] = []
afterEach(() => servers.splice(0).forEach((s) => s.closeAllConnections()))

/** A fake OpenAI-compatible model. With `hold`, the answer is not sent until `release()`, so a run stays active. */
async function fakeModel(hold = false) {
  let release: () => void = () => undefined
  const gate = hold ? new Promise<void>((r) => (release = r)) : Promise.resolve()
  const server = createServer((req, res) => {
    req.on('data', () => undefined)
    req.on('end', () => {
      void gate.then(() => {
        res.writeHead(200)
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`)
      })
    })
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, release }
}

async function setup(hold = false) {
  const h = await harness()
  const model = await fakeModel(hold)
  await h.api.providers.save({ ...(await h.api.providers.list()).find((p) => p.id === 'ollama')!, baseUrl: model.url, enabled: true, defaultModel: 'local' })
  const project = await h.api.projects.createFromFolder('/work/shop')
  const elsewhere = await h.api.projects.createFromFolder('/work/elsewhere')
  /** A factory (in the project when given, else in another project) that has one step and a model to call. */
  const make = async (projectId?: string) => {
    const base = await h.api.factories.createFromTemplate('pr-description', undefined, projectId ?? elsewhere.id)
    return h.api.factories.save({ ...base, providerId: 'ollama', steps: [StepSchema.parse({ id: 'a', title: 'a', kind: 'custom', prompt: 'a' })] })
  }
  const run = async (factoryId: string): Promise<string> => {
    const { runId } = await h.api.runs.start({ factoryId, input: 'task' })
    if (!hold) await h.finished(runId)
    return runId
  }
  return { h, project, elsewhere, make, run, model }
}

const ids = async (h: Harness, filter: Parameters<Harness['api']['runs']['list']>[0] = {}) => (await h.api.runs.list(filter)).map((r) => r.id)

describe('archiving runs', () => {
  it('hides archived runs by default and brings them back with the filter', async () => {
    const { h, make, run } = await setup()
    const f = await make()
    const a = await run(f.id)
    const b = await run(f.id)
    expect(await h.api.runs.archive([a], true)).toEqual({ done: 1, skipped: 0 })
    expect(await ids(h)).toEqual([b])
    expect(await ids(h, { archived: 'only' })).toEqual([a])
    expect((await ids(h, { archived: 'include' })).sort()).toEqual([a, b].sort())
    expect((await h.api.runs.get(a))?.archivedAt).toBeTypeOf('number')
    expect((await h.api.runs.list({ archived: 'only' }))[0]?.archivedAt).toBeTypeOf('number')
    await h.api.runs.archive([a], false)
    expect(await ids(h, { archived: 'only' })).toEqual([])
    expect((await h.api.runs.get(a))?.archivedAt).toBeUndefined()
  })

  it('keeps the archive flag when the summary index is rebuilt from disk', async () => {
    const { h, make, run } = await setup()
    const a = await run((await make()).id)
    await h.api.runs.archive([a], true)
    const { createAppServices } = await import('../src/core/app-services')
    const again = createAppServices(h.host)
    await again.init()
    expect((await again.runs.list({ archived: 'only' })).map((r) => r.id)).toEqual([a])
  })

  it('never archives or deletes a run that is still active, and says how many it skipped', async () => {
    const { h, make, run, model } = await setup(true)
    const f = await make()
    const live = await run(f.id)
    expect(await h.api.runs.archive([live, 'run_missing'], true)).toEqual({ done: 0, skipped: 2 })
    expect(await h.api.runs.deleteMany([live])).toEqual({ done: 0, skipped: 1 })
    expect(await h.api.runs.get(live)).not.toBeNull()
    model.release()
    await h.finished(live)
  })

  it('deletes many runs at once and counts each only once', async () => {
    const { h, make, run } = await setup()
    const f = await make()
    const [a, b, c] = [await run(f.id), await run(f.id), await run(f.id)]
    expect(await h.api.runs.deleteMany([a, b, b])).toEqual({ done: 2, skipped: 0 })
    expect(await ids(h)).toEqual([c])
  })

  it('records the project a run started in, so it keeps it after the factory is gone', async () => {
    const { h, project, make, run } = await setup()
    const inside = await make(project.id)
    const outside = await make()
    const a = await run(inside.id)
    const b = await run(outside.id)
    expect((await h.api.runs.list({ projectId: project.id })).map((r) => r.id)).toEqual([a])
    await h.api.factories.delete(inside.id, { runs: 'archive' })
    expect(await ids(h, { projectId: project.id, archived: 'include' })).toEqual([a])
    expect(await ids(h)).toEqual([b])
  })
})

describe('deleting factories and projects', () => {
  it('a factory takes its runs with it, or leaves them archived in History', async () => {
    const { h, make, run } = await setup()
    const gone = await make()
    const kept = await make()
    const a = await run(gone.id)
    const b = await run(kept.id)
    await h.api.factories.delete(gone.id, { runs: 'delete' })
    await h.api.factories.delete(kept.id, { runs: 'archive' })
    expect(await h.api.factories.get(gone.id)).toBeNull()
    expect(await h.api.runs.get(a)).toBeNull()
    expect(await ids(h, { archived: 'only' })).toEqual([b])
    // The default leaves the runs, archived.
    const third = await make()
    const c = await run(third.id)
    await h.api.factories.delete(third.id)
    expect(await ids(h, { archived: 'only' })).toEqual(expect.arrayContaining([b, c]))
  })

  it('refuses to delete a factory while one of its runs is active', async () => {
    const { h, make, run, model } = await setup(true)
    const f = await make()
    const live = await run(f.id)
    await expect(h.api.factories.delete(f.id)).rejects.toThrow(/running runs/)
    expect(await h.api.factories.get(f.id)).not.toBeNull()
    model.release()
    await h.finished(live)
  })

  it('deleting a project deletes its factories and handles their runs as asked, leaving other projects alone', async () => {
    const { h, project, make, run } = await setup()
    const other = await h.api.projects.createFromFolder('/work/other')
    const mine = await make(project.id)
    const theirs = await make(other.id)
    const a = await run(mine.id)
    const b = await run(theirs.id)
    await h.api.projects.delete(project.id, { runs: 'archive' })
    expect(await h.api.projects.get(project.id)).toBeNull()
    expect(await h.api.factories.get(mine.id)).toBeNull()
    expect(await h.api.factories.get(theirs.id)).not.toBeNull()
    expect(await ids(h, { archived: 'only' })).toEqual([a])
    expect(await ids(h)).toEqual([b])
    await h.api.projects.delete(other.id, { runs: 'delete' })
    expect(await h.api.runs.get(b)).toBeNull()
    expect(await h.api.factories.list()).not.toContainEqual(expect.objectContaining({ id: theirs.id }))
  })

  it('never touches templates', async () => {
    const { h, project, make } = await setup()
    const f = await make(project.id)
    const tpl = await h.api.templates.saveFromFactory(f.id, { name: 'Mine' })
    await h.api.projects.delete(project.id, { runs: 'delete' })
    expect((await h.api.templates.list()).some((t) => t.id === tpl.id)).toBe(true)
  })
})

describe('archiving factories and projects', () => {
  it('an archived factory cannot start a run and is not scheduled until it is restored', async () => {
    const { h, make } = await setup()
    const f = await make()
    const archived = await h.api.factories.archive(f.id, true)
    expect(archived.archivedAt).toBeTypeOf('number')
    await expect(h.api.runs.start({ factoryId: f.id, input: 'x' })).rejects.toThrow(/Restore this factory/)
    await h.api.factories.archive(f.id, false)
    const { runId } = await h.api.runs.start({ factoryId: f.id, input: 'x' })
    await h.finished(runId)
  })

  it('the scheduler never sees an archived factory', async () => {
    const { h, make } = await setup()
    const f = await make()
    await h.api.factories.save({ ...f, schedule: { enabled: true, kind: 'daily', at: '09:00', input: 'go' } })
    expect((await h.api.scheduler.list()).map((s) => s.factoryId)).toContain(f.id)
    await h.api.factories.archive(f.id, true)
    expect((await h.api.scheduler.list()).map((s) => s.factoryId)).not.toContain(f.id)
  })

  it('archiving a project archives its factories, and restoring brings them back', async () => {
    const { h, project, make } = await setup()
    const inside = await make(project.id)
    const outside = await make()
    const archived = await h.api.projects.archive(project.id, true)
    expect(archived.archivedAt).toBeTypeOf('number')
    expect((await h.api.factories.get(inside.id))?.archivedAt).toBeTypeOf('number')
    expect((await h.api.factories.get(outside.id))?.archivedAt).toBeUndefined()
    const restored = await h.api.projects.archive(project.id, false)
    expect(restored.archivedAt).toBeUndefined()
    expect((await h.api.factories.get(inside.id))?.archivedAt).toBeUndefined()
  })

  it('an export carries no archive mark and an import clears it', async () => {
    const { h, make } = await setup()
    const f = await h.api.factories.archive((await make()).id, true)
    expect(JSON.parse(exportFactory(f)).factory.archivedAt).toBeUndefined()
    const tampered = JSON.stringify({ ...JSON.parse(exportFactory(f)), factory: { ...JSON.parse(exportFactory(f)).factory, archivedAt: 5 } })
    expect(importFactory(tampered).archivedAt).toBeUndefined()
  })
})

describe('copying a factory into a project', () => {
  it('goes into the project and follows its folder', async () => {
    const { h, project, make } = await setup()
    const other = await h.api.projects.createFromFolder('/work/other')
    const src = await make(other.id)
    const copy = await h.api.factories.duplicate(src.id, project.id)
    expect(copy.projectId).toBe(project.id)
    expect(copy.context.projectPath).toBe('/work/shop')
    expect(copy.id).not.toBe(src.id)
    expect((await h.api.factories.get(src.id))?.projectId).toBe(other.id)
  })

  it('stays in its own project when none is given, and never ends up without one', async () => {
    const { h, project, make } = await setup()
    const src = await make(project.id)
    expect((await h.api.factories.duplicate(src.id)).projectId).toBe(project.id)
    await expect(h.api.factories.duplicate(src.id, '')).rejects.toThrow(/Choose a project/)
  })

  it('refuses a project that does not exist and never copies the archive mark', async () => {
    const { h, make } = await setup()
    const src = await h.api.factories.archive((await make()).id, true)
    await expect(h.api.factories.duplicate(src.id, 'nope')).rejects.toThrow(/Choose a project/)
    expect((await h.api.factories.duplicate(src.id)).archivedAt).toBeUndefined()
  })
})

describe('the sidebar tree and run selection', () => {
  const proj = (id: string, name: string, archivedAt?: number) => ({ id, name, path: `/${id}`, context: { include: [], exclude: [], maxBytes: 1, includeTree: true }, templateIds: [], createdAt: 1, updatedAt: 1, ...(archivedAt ? { archivedAt } : {}) })
  const fac = (id: string, projectId?: string, extra: object = {}) => ({ id, name: id, description: '', context: { include: [], exclude: [], maxBytes: 1, includeTree: true }, inputHint: '', steps: [], createdAt: 1, updatedAt: 1, pinned: false, ...(projectId ? { projectId } : {}), ...extra })

  it('groups factories under their projects, then the ones in no project, leaving out what is archived', () => {
    const tree = buildProjectTree(
      [proj('b', 'Beta'), proj('a', 'Alpha'), proj('z', 'Old', 5)],
      [fac('f1', 'a'), fac('f2', 'b', { pinned: true }), fac('f3'), fac('f4', 'a', { archivedAt: 9 }), fac('f5', 'gone')]
    )
    expect(tree.groups.map((g) => [g.key, g.factories.map((f) => f.id)])).toEqual([['a', ['f1']], ['b', ['f2']], ['none', ['f3', 'f5']]])
    expect(tree.pinned.map((f) => f.id)).toEqual(['f2'])
    expect(tree).toMatchObject({ archivedFactories: 1, archivedProjects: 1 })
  })

  it('keeps an empty project so a factory can be added to it, and has no "No project" group when nothing is loose', () => {
    const tree = buildProjectTree([proj('a', 'Alpha')], [])
    expect(tree.groups).toHaveLength(1)
    expect(tree.groups[0]?.factories).toEqual([])
  })

  it('selects ranges the way Shift-click does', () => {
    const list = ['a', 'b', 'c', 'd', 'e']
    expect(selectRange(list, 'b', 'd')).toEqual(['b', 'c', 'd'])
    expect(selectRange(list, 'd', 'b')).toEqual(['b', 'c', 'd'])
    expect(selectRange(list, undefined, 'c')).toEqual(['c'])
    expect(selectRange(list, 'zz', 'c')).toEqual(['c'])
    expect(selectRange(list, 'a', 'nope')).toEqual([])
  })

  it('toggles one row on a plain click and extends from the anchor on Shift', () => {
    const list = ['a', 'b', 'c', 'd']
    const one = toggleSelection(new Set(), list, 'b', { shift: false })
    expect([...one]).toEqual(['b'])
    expect([...toggleSelection(one, list, 'b', { shift: false })]).toEqual([])
    expect([...toggleSelection(one, list, 'd', { shift: true, anchor: 'b' })].sort()).toEqual(['b', 'c', 'd'])
    // Shift on a row that is already selected clears the range.
    expect([...toggleSelection(new Set(list), list, 'c', { shift: true, anchor: 'a' })]).toEqual(['d'])
  })
})
