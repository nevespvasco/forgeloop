import { describe, expect, it } from 'vitest'
import { createMockCi } from '../src/renderer/src/api/mockCi'

const RED = { repo: 'acme/api', number: 42 }
const RUNNING = { repo: 'acme/api', number: 50 }

function mock(watching = true) {
  const started: string[] = []
  const api = createMockCi({
    requireWatching: () => {
      if (!watching) throw new Error('Following pull request checks is switched off.')
    },
    startFix: (_ref, report) => {
      started.push(report)
      return `run${started.length}`
    }
  })
  return { api, started }
}

describe('mock CI API (dev:ui)', () => {
  it('follows a pull request, shows the red build, and is refused while the switch is off', async () => {
    const { api } = mock()
    const view = await api.watchPr(RED, { autoFix: true })
    expect(view.status).toMatchObject({ ci: 'failure', state: 'open' })
    expect(view.watch).toMatchObject({ autoFix: true, fixedShas: [] })
    expect((await api.ciWatches()).map((w) => w.watch.ref.number)).toEqual([42])
    await expect(mock(false).api.watchPr(RED)).rejects.toThrow(/switched off/)
  })

  it('starts one fix per failing commit and stops at the attempt limit', async () => {
    const { api, started } = mock()
    await api.watchPr(RED, { maxAttempts: 1 })
    expect(await api.fixNow(RED)).toEqual({ runId: 'run1' })
    expect(await api.fixNow(RED)).toMatchObject({ skipped: expect.stringMatching(/already has a fix run/) })
    expect(started).toHaveLength(1)
    expect(started[0]).toContain('Failure logs')
  })

  it('a running pipeline finishes on refresh, and publishing a description makes the section current', async () => {
    const { api } = mock()
    await api.watchPr(RUNNING)
    expect((await api.ciWatches())[0]?.status?.ci).toBe('pending')
    expect((await api.fixNow(RUNNING))).toMatchObject({ skipped: expect.stringMatching(/not failing/) })
    expect((await api.refreshWatch(RUNNING)).status?.ci).toBe('success')
    api.markDescribed(RUNNING)
    expect((await api.ciWatches())[0]).toMatchObject({ descriptionStale: false, status: { hasAiSection: true } })
    api.advance(RUNNING) // a new commit lands
    expect((await api.ciWatches())[0]?.descriptionStale).toBe(true)
  })

  it('unwatching forgets the pull request', async () => {
    const { api } = mock()
    await api.watchPr(RED)
    await api.unwatchPr(RED)
    expect(await api.ciWatches()).toEqual([])
    await expect(api.refreshWatch(RED)).rejects.toThrow(/not following/)
  })
})
