import { describe, expect, it } from 'vitest'
import { missingMessage, pressSibling, siblingPreviewFlag, siblingShortName, type SiblingApi } from '../src/shared/sibling-helpers'

function fakeApi(opts: { open?: () => Promise<void> } = {}): SiblingApi & { opened: number } {
  const state = { opened: 0 }
  return {
    get opened() {
      return state.opened
    },
    sibling: async () => ({ name: 'Forgeloop Autopilot', installed: true }),
    openSibling: async () => {
      state.opened++
      await opts.open?.()
    },
    openSiblingDownload: async () => undefined
  }
}

describe('the switch to the other app (ADR-0111)', () => {
  it('names the other app briefly next to the word Forgeloop', () => {
    expect(siblingShortName('Forgeloop Autopilot')).toBe('Autopilot')
    expect(siblingShortName('Forgeloop')).toBe('Forgeloop')
  })

  it('asks the app to open the other one and reports it as opened', async () => {
    const api = fakeApi()
    expect(await pressSibling(api, { name: 'Forgeloop Autopilot', installed: true }, 0)).toEqual({ kind: 'opened' })
    expect(api.opened).toBe(1)
  })

  it('does not ask when the other app is not installed: it explains instead, and says it is a separate download', async () => {
    const api = fakeApi()
    const phase = await pressSibling(api, { name: 'Forgeloop Autopilot', installed: false }, 0)
    expect(phase).toEqual({ kind: 'problem', missing: true, message: missingMessage('Forgeloop Autopilot') })
    expect(missingMessage('Forgeloop Autopilot')).toMatch(/separate download/)
    expect(api.opened).toBe(0)
  })

  it('turns a refusal into a message and never throws', async () => {
    const api = fakeApi({ open: () => Promise.reject(new Error('Forgeloop Autopilot could not be started.')) })
    expect(await pressSibling(api, { name: 'Forgeloop Autopilot', installed: true }, 0)).toEqual({ kind: 'problem', missing: false, message: 'Forgeloop Autopilot could not be started.' })
    const blank = fakeApi({ open: () => Promise.reject(new Error('')) })
    expect(await pressSibling(blank, { name: 'Forgeloop', installed: true }, 0)).toMatchObject({ kind: 'problem', message: 'Forgeloop could not be started.' })
  })

  it('shows "opening" for at least the minimum time, so a fast answer still reads as an action', async () => {
    const started = Date.now()
    await pressSibling(fakeApi(), { name: 'Forgeloop Autopilot', installed: true }, 80)
    expect(Date.now() - started).toBeGreaterThanOrEqual(70)
  })

  it('reads the preview flags from the address', () => {
    expect(siblingPreviewFlag('?sibling=missing', 'missing')).toBe(true)
    expect(siblingPreviewFlag('?a=1&sibling=fails&b=2', 'fails')).toBe(true)
    expect(siblingPreviewFlag('?sibling=missingx', 'missing')).toBe(false)
    expect(siblingPreviewFlag('', 'missing')).toBe(false)
  })
})
