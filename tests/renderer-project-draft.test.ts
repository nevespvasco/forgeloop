import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '../src/shared/domain'

const save = vi.fn(async (project: Project) => project)
const catalog = { projects: { data: [] as Project[] }, factories: { data: [] as { projectId?: string }[] }, upsertProject: (p: Project) => void (catalog.projects.data = [p]), loadFactories: async () => undefined }
const confirm = vi.fn(async () => true)
vi.mock('@/api', () => ({ api: { projects: { save: (p: Project) => save(p) } } }))
vi.mock('@/state/catalog', () => ({ useCatalog: { getState: () => catalog } }))
vi.mock('@/state/confirm', () => ({ confirm: () => confirm(), confirmWithChoice: vi.fn() }))
vi.mock('@/state/toasts', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
// Tests know no `@/` alias, so the plain helpers are pointed at their files.
vi.mock('@/lib/errors', () => import('../src/renderer/src/lib/errors'))
vi.mock('@/lib/format', () => import('../src/renderer/src/lib/format'))
vi.mock('@/lib/useLeaveGuard', () => ({ useBeforeNavigate: vi.fn(), useCloseGuard: vi.fn() }))
vi.mock('@/lib/router', () => ({ navigate: vi.fn(), parseHash: vi.fn() }))
vi.mock('@/state/hot', () => import('../src/renderer/src/state/hot'))

const { discardProjectEdits, editProject, projectProblem, saveProjectEdits, useProjectDrafts } = await import('../src/renderer/src/features/projects/projectDraft')

const project = { id: 'p', name: 'Shop', path: '/shop', templateIds: [], context: { include: [] } } as unknown as Project
const edits = () => useProjectDrafts.getState().edits.p

describe('unsaved changes of a project', () => {
  beforeEach(() => {
    catalog.projects.data = [project]
    catalog.factories.data = []
    save.mockClear()
    confirm.mockReset().mockResolvedValue(true)
    useProjectDrafts.setState({ edits: {} })
  })

  it('saves only what was changed, over what is stored by then', async () => {
    editProject('p', { name: ' Store ' })
    catalog.projects.data = [{ ...project, templateIds: ['t1'] }]
    expect(await saveProjectEdits('p')).toBe(true)
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'Store', templateIds: ['t1'] }))
    expect(edits()).toBeUndefined()
  })

  it('keeps what was typed while the save was running', async () => {
    editProject('p', { name: 'Store' })
    save.mockImplementationOnce(async (p) => {
      editProject('p', { name: 'Store 2' })
      return p
    })
    await saveProjectEdits('p')
    expect(edits()).toEqual({ name: 'Store 2' })
  })

  it('is not a change once the stored value is typed back, or it is discarded', () => {
    editProject('p', { name: 'Store' })
    editProject('p', { name: 'Shop' })
    expect(edits()).toBeUndefined()
    editProject('p', { path: '/other' })
    discardProjectEdits('p')
    expect(edits()).toBeUndefined()
  })

  it('keeps the changes when the save fails or cannot start', async () => {
    editProject('p', { name: '  ' })
    expect(projectProblem({ ...project, name: ' ' })).toBeDefined()
    expect(await saveProjectEdits('p')).toBe(false)
    expect(save).not.toHaveBeenCalled()
    editProject('p', { name: 'Store' })
    save.mockRejectedValueOnce(new Error('disk full'))
    expect(await saveProjectEdits('p')).toBe(false)
    expect(edits()).toEqual({ name: 'Store' })
  })

  it('asks before moving the folder under factories that use it', async () => {
    catalog.factories.data = [{ projectId: 'p' }]
    confirm.mockResolvedValue(false)
    editProject('p', { path: '/other' })
    expect(await saveProjectEdits('p')).toBe(false)
    expect(save).not.toHaveBeenCalled()
  })
})
