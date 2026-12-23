import { describe, expect, it } from 'vitest'
import { AUTOPILOT_MARK, FORGELOOP_MARK } from '../src/shared/brand-marks'
import { missingMessage, pressSibling, previewSibling, siblingLabels, siblingNoticeBox, siblingPreviewFlag, siblingShortName, SIBLING_NOTICE_WIDTH, type SiblingApi } from '../src/shared/sibling-helpers'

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

  it('words the button for the eye, for a screen reader and for the live region', () => {
    const app = { name: 'Forgeloop Autopilot', installed: true }
    expect(siblingLabels(app, { kind: 'idle' })).toEqual({ short: 'Autopilot', label: 'Open Autopilot', aria: 'Open Forgeloop Autopilot', announce: '' })
    expect(siblingLabels(app, { kind: 'opening' })).toMatchObject({ label: 'Open Autopilot', announce: 'Opening Forgeloop Autopilot' })
    expect(siblingLabels(app, { kind: 'opened' })).toMatchObject({ label: 'Open Autopilot', announce: 'Forgeloop Autopilot opened' })
    expect(siblingLabels({ ...app, installed: false }, { kind: 'idle' })).toMatchObject({ label: 'Get Autopilot', aria: 'Forgeloop Autopilot is not installed' })
  })

  it('places the notice under the button and keeps it inside the window', () => {
    const rect = { left: 350, right: 380, bottom: 40 }
    expect(siblingNoticeBox(rect, 1000, 'left')).toEqual({ top: 48, left: 350 })
    expect(siblingNoticeBox(rect, 1000, 'right')).toEqual({ top: 48, left: 380 - SIBLING_NOTICE_WIDTH })
    expect(siblingNoticeBox({ left: 900, right: 930, bottom: 40 }, 1000, 'left').left).toBe(1000 - SIBLING_NOTICE_WIDTH - 8)
    expect(siblingNoticeBox({ left: 2, right: 20, bottom: 40 }, 1000, 'right').left).toBe(8)
  })

  it('answers for the preview as the other app would: installed, missing, or failing to start', async () => {
    const preview = (search: string) => previewSibling('Forgeloop', () => search)
    expect(await preview('').sibling()).toEqual({ name: 'Forgeloop', installed: true })
    expect(await preview('?sibling=missing').sibling()).toEqual({ name: 'Forgeloop', installed: false })
    await expect(preview('?sibling=fails').openSibling()).rejects.toThrow(/could not be started/)
    await expect(preview('?sibling=missing').openSibling()).rejects.toThrow(/not installed/)
    await expect(preview('').openSibling()).resolves.toBeUndefined()
  })

  it('keeps the two marks apart by colour: teal for Autopilot, orange for Forgeloop', () => {
    expect(AUTOPILOT_MARK.ringColor).not.toBe(FORGELOOP_MARK.ringColor)
  })
})
