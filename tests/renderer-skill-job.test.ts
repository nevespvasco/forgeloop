import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SkillImportChoices, SkillImportPreview, SkillSummary } from '../src/shared/skills'

vi.stubGlobal('window', { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis), location: { search: '', hash: '' }, addEventListener: () => undefined })

const state = { replaceAsked: 0, release: undefined as (() => void) | undefined }
const choices: SkillImportChoices = {
  kind: 'choose',
  repo: 'o/r',
  commit: 'abcdef1234',
  truncated: false,
  choices: ['a', 'b', 'c'].map((n) => ({ path: `skills/${n}`, url: `https://github.com/o/r/tree/abc/skills/${n}` }))
}

vi.mock('../src/renderer/src/api', () => ({
  api: {
    skills: {
      async previewImport(url: string) {
        if (url === 'https://github.com/o/r') return choices
        const name = url.split('/').pop() as string
        // `b` waits until the test lets it go, so the batch is in flight while the screen is "away".
        if (name === 'b' && state.release === undefined) await new Promise<void>((resolve) => (state.release = resolve))
        return { token: `tok-${name}`, name, ...(name === 'a' ? { replaces: { commit: 'old1234', sha256: '' } } : {}) } as SkillImportPreview
      },
      async commitImport(token: string) {
        return { name: token.replace('tok-', '') } as SkillSummary
      }
    }
  }
}))
vi.mock('../src/renderer/src/state/confirm', () => ({
  confirm: async (o: { title: string }) => {
    if (o.title.startsWith('Replace')) state.replaceAsked++
    return true
  }
}))

const { useImportJob } = await import('../src/renderer/src/features/skills/importJob')
const { useToasts } = await import('../src/renderer/src/state/toasts')

const reset = (): void => {
  state.replaceAsked = 0
  state.release = undefined
  useToasts.setState({ toasts: [] })
  useImportJob.setState({ url: '', finding: false, error: undefined, choices: undefined, rows: {}, batch: undefined, attached: 0, savedVersion: 0, reviewRepo: undefined })
}

describe('the import job outlives the screen', () => {
  beforeEach(reset)

  it('keeps the list and the batch state with no screen showing, and waits to ask about a replacement until one is back', async () => {
    const job = useImportJob.getState()
    await job.find('https://github.com/o/r')
    expect(useImportJob.getState().choices?.choices).toHaveLength(3)

    // No screen is attached (the user went to another tab); "a" needs a replace question, so the import waits at it.
    const running = useImportJob.getState().saveAll()
    await vi.waitFor(() => expect(useImportJob.getState().batch).toBeDefined())
    await new Promise((r) => setTimeout(r, 20))
    expect(state.replaceAsked).toBe(0)
    expect(useImportJob.getState().rows['skills/a']?.status).toBe('saving')
    // A progress toast follows the work on every screen.
    expect(useToasts.getState().toasts.some((t) => t.kind === 'loading')).toBe(true)

    // The screen comes back: it sees the live rows, and the waiting question is asked now.
    const detach = useImportJob.getState().attach()
    await vi.waitFor(() => expect(state.replaceAsked).toBe(1))
    await vi.waitFor(() => expect(state.release).toBeDefined())
    state.release?.()
    await running
    detach()
    const final = useImportJob.getState()
    expect(Object.fromEntries(Object.entries(final.rows).map(([p, r]) => [p, r.status]))).toEqual({ 'skills/a': 'saved', 'skills/b': 'saved', 'skills/c': 'saved' })
    expect(final.batch).toBeUndefined()
    expect(final.savedVersion).toBe(1)
    const toasts = useToasts.getState().toasts
    expect(toasts.some((t) => t.kind === 'loading')).toBe(false)
    expect(toasts.find((t) => t.title === 'Skills imported')?.action?.label).toBe('Review pack')
  })

  it('runs one batch at a time and can be stopped from anywhere', async () => {
    const job = useImportJob.getState()
    job.attach()
    await job.find('https://github.com/o/r')
    useImportJob.setState({ rows: { 'skills/a': { status: 'saved' } } }) // a is done: only b and c remain
    const first = useImportJob.getState().saveAll()
    await vi.waitFor(() => expect(state.release).toBeDefined())
    await useImportJob.getState().saveAll() // a second press while one runs does nothing
    useImportJob.getState().stop()
    state.release?.()
    await first
    const rows = useImportJob.getState().rows
    expect(rows['skills/b']?.status).toBe('saved') // the one in flight finishes
    expect(rows['skills/c']).toBeUndefined() // nothing starts after Stop
    expect(useToasts.getState().toasts.some((t) => t.title === 'Stopped')).toBe(true)
  })
})
