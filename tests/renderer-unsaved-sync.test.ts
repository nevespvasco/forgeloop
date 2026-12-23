import { beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'

const setUnsaved = vi.fn()
const catalog = create(() => ({ projects: { data: [{ id: 'p' }, { id: 'old', archivedAt: '2026-01-01' }] as { id: string; archivedAt?: string }[] } }))
const projects = create(() => ({ edits: {} as Record<string, object> }))
const provider = create(() => ({ draft: null as object | null }))
vi.mock('@/api', () => ({ api: { setUnsaved: (kinds: string[]) => setUnsaved(kinds) } }))
vi.mock('@/state/catalog', () => ({ useCatalog: catalog }))
vi.mock('@/features/projects/projectDraft', () => ({ useProjectDrafts: projects }))
vi.mock('@/features/settings/providerDraft', () => ({ useProviderDraft: provider }))
vi.mock('@/state/unsaved', () => import('../src/renderer/src/state/unsaved'))

const { startUnsavedSync } = await import('../src/renderer/src/features/shell/unsavedSync')
const { useUnsavedOnPage } = await import('../src/renderer/src/state/unsaved')

describe('telling the app what is unsaved', () => {
  beforeEach(() => setUnsaved.mockClear())

  it('says each change once, from the page and from the drafts that outlive it', () => {
    const stop = startUnsavedSync()
    expect(setUnsaved).not.toHaveBeenCalled()
    projects.setState({ edits: { p: { name: 'x' } } })
    projects.setState({ edits: { p: { name: 'xy' } } })
    provider.setState({ draft: {} })
    useUnsavedOnPage.setState({ kinds: { memory: true, template: true } })
    expect(setUnsaved.mock.calls.map(([kinds]) => kinds)).toEqual([['project'], ['project', 'provider'], ['project', 'template', 'memory', 'provider']])
    projects.setState({ edits: {} })
    provider.setState({ draft: null })
    useUnsavedOnPage.setState({ kinds: { memory: false } })
    expect(setUnsaved).toHaveBeenLastCalledWith([])
    stop()
  })

  it('does not count edits of a project that was archived or deleted', () => {
    const stop = startUnsavedSync()
    projects.setState({ edits: { old: { name: 'x' }, gone: { name: 'y' } } })
    expect(setUnsaved).not.toHaveBeenCalled()
    projects.setState({ edits: { p: { name: 'x' } } })
    catalog.setState({ projects: { data: [] } })
    expect(setUnsaved).toHaveBeenLastCalledWith([])
    stop()
  })
})
