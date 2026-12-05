import { describe, expect, it } from 'vitest'
import { SettingsSchema } from '../src/shared/domain'
import { describeProjectPath, MAX_RECENT_PROJECTS, recentProjectChoices, removeRecentProject, touchRecentProject } from '../src/shared/recent-projects-helpers'
import { exportFactory } from '../src/core/portability'
import { parseHash, routePath } from '../src/renderer/src/lib/router'
import { doneTabs, neighbours, readiness } from '../src/renderer/src/lib/factoryFlow'
import { harness } from './service-harness'

describe('recent project helpers', () => {
  it('puts the folder just used first, moving it up if it was already listed', () => {
    const list = touchRecentProject(touchRecentProject(undefined, '/a', 1), '/b', 2)
    expect(touchRecentProject(list, '/a', 3).map((e) => e.path)).toEqual(['/a', '/b'])
    expect(touchRecentProject(list, '/a', 3)[0]?.lastUsedAt).toBe(3)
  })

  it('caps the list and ignores an empty path', () => {
    let list = touchRecentProject(undefined, '/start', 0)
    for (let i = 1; i < MAX_RECENT_PROJECTS + 5; i++) list = touchRecentProject(list, `/p${i}`, i)
    expect(list).toHaveLength(MAX_RECENT_PROJECTS)
    expect(list[0]?.path).toBe(`/p${MAX_RECENT_PROJECTS + 4}`)
    expect(touchRecentProject(list, '   ', 99)).toEqual(list)
  })

  it('offers the newest first without the folder already chosen', () => {
    const list = [{ path: '/old', lastUsedAt: 1 }, { path: '/new', lastUsedAt: 9 }, { path: '/chosen', lastUsedAt: 5 }]
    expect(recentProjectChoices(list, '/chosen').map((e) => e.path)).toEqual(['/new', '/old'])
    expect(recentProjectChoices(list, undefined, 1).map((e) => e.path)).toEqual(['/new'])
    expect(removeRecentProject(list, '/new').map((e) => e.path)).toEqual(['/old', '/chosen'])
  })

  it('splits a path into its name and where it sits, for both separators', () => {
    expect(describeProjectPath('/home/dev/work/api/')).toEqual({ name: 'api', parent: '/home/dev/work' })
    expect(describeProjectPath('C:\\code\\api')).toEqual({ name: 'api', parent: 'C:\\code' })
    expect(describeProjectPath('/home/dev/api', '/home/dev')).toEqual({ name: 'api', parent: '~' })
    expect(describeProjectPath('/api')).toEqual({ name: 'api', parent: '/' })
  })

  it('accepts older settings files without the list', () => {
    expect(SettingsSchema.parse({}).recentProjects).toBeUndefined()
    expect(SettingsSchema.safeParse({ recentProjects: Array.from({ length: 13 }, (_, i) => ({ path: `/p${i}`, lastUsedAt: i })) }).success).toBe(false)
  })
})

describe('recent project folders in core', () => {
  it('remembers a folder when a project is made from it, once, and never exports it', async () => {
    const h = await harness()
    expect((await h.api.settings.get()).recentProjects).toBeUndefined()

    const api = await h.api.projects.createFromFolder('/work/api')
    await h.api.projects.createFromFolder('/work/api') // same folder: not a new use
    await h.api.projects.createFromFolder('/work/web')
    expect((await h.api.settings.get()).recentProjects?.map((e) => e.path)).toEqual(['/work/web', '/work/api'])

    const made = await h.api.factories.createFromTemplate('pr-description', undefined, api.id)
    expect(JSON.stringify(exportFactory(made))).not.toContain('/work/api')
  })

  it('opens the folder dialog where the user worked last', async () => {
    const h = await harness()
    const seen: (string | undefined)[] = []
    h.host.chooseDirectory = async (startIn) => (seen.push(startIn), '/picked')
    await h.api.project.pickDirectory()
    await h.api.projects.createFromFolder('/work/api')
    await h.api.project.pickDirectory()
    expect(seen).toEqual([undefined, '/work/api'])
  })
})

describe('factory tabs', () => {
  it('keeps links to the retired Design, Context and Setup tabs working', () => {
    expect(parseHash('#/factory/f1/design')).toEqual({ page: 'factory', id: 'f1', tab: 'steps' })
    expect(parseHash('#/factory/f1/context')).toEqual({ page: 'factory', id: 'f1', tab: 'task' })
    expect(parseHash('#/factory/f1/basics')).toEqual({ page: 'factory', id: 'f1', tab: 'task' })
    expect(parseHash('#/factory/f1/setup')).toEqual({ page: 'factory', id: 'f1', tab: 'task' })
    expect(parseHash('#/factory/f1/setup/safety')).toEqual({ page: 'factory', id: 'f1', tab: 'safety' })
    expect(parseHash('#/factory/f1/setup/nope')).toEqual({ page: 'factory', id: 'f1', tab: 'task' })
  })

  it('round-trips every tab, and a run on the Task tab', () => {
    for (const tab of ['task', 'steps', 'model', 'skills', 'safety', 'schedule'] as const) {
      const route = { page: 'factory', id: 'f1', tab } as const
      expect(parseHash(`#${routePath(route)}`)).toEqual(route)
    }
    const run = { page: 'factory', id: 'f1', tab: 'task', runId: 'r1' } as const
    expect(routePath(run)).toBe('/factory/f1/task/r1')
    // The retired Run tab links keep working.
    expect(parseHash('#/factory/f1/run/r1')).toEqual(run)
    expect(parseHash('#/factory/f1/run')).toEqual({ page: 'factory', id: 'f1', tab: 'task' })
    expect(parseHash(`#${routePath(run)}`)).toEqual(run)
  })
})

describe('the setup flow', () => {
  it('suggests the next and previous tab, ending at Skills', () => {
    expect(neighbours('task')).toEqual({ next: 'steps' })
    expect(neighbours('steps')).toEqual({ previous: 'task', next: 'model' })
    expect(neighbours('model')).toEqual({ previous: 'steps', next: 'skills' })
    expect(neighbours('skills')).toEqual({ previous: 'model' })
    // The settings drawer is not a step of the flow.
    expect(neighbours('safety')).toEqual({})
    expect(neighbours('schedule')).toEqual({})
  })

  it('marks Task and Steps done only when they are, and never marks the optional tabs', () => {
    const base = { steps: [] }
    expect([...doneTabs(base)]).toEqual([])
    const ready = { ...base, steps: [{}] as never, task: 'Review the open pull requests' }
    expect([...doneTabs(ready)].sort()).toEqual(['steps', 'task'])
    expect([...doneTabs({ ...ready, task: '  ' })].sort()).toEqual(['steps'])
  })

  it('says what a factory still needs before it can run', () => {
    const step = { id: 's', kind: 'custom', title: 't' }
    expect(readiness({ task: '', steps: [] }, false)).toEqual({ ready: false, missing: ['Write the task', 'Add a step', 'Set up a provider'] })
    expect(readiness({ task: 'x', steps: [{ ...step, disabled: true }] as never }, true).missing).toEqual(['Add a step'])
    expect(readiness({ task: ' do it ', steps: [step] as never }, true)).toEqual({ ready: true, missing: [] })
  })
})
