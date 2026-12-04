import { describe, expect, it } from 'vitest'
import { shortcutMayStartRun } from '../src/renderer/src/lib/hotkeys'

const base = { typing: false, onControl: false, inApproval: false, runBusy: false }

describe('shortcutMayStartRun (Ctrl/Cmd+Enter outside a text field)', () => {
  it('starts a run from the page itself', () => {
    expect(shortcutMayStartRun(base)).toBe(true)
  })

  it('leaves Ctrl+Enter to a text field', () => {
    expect(shortcutMayStartRun({ ...base, typing: true })).toBe(false)
  })

  it('does not start a second paid run while one is running or waiting', () => {
    expect(shortcutMayStartRun({ ...base, runBusy: true })).toBe(false)
  })

  it('does not start a run from an approval panel, where the key means approve', () => {
    expect(shortcutMayStartRun({ ...base, inApproval: true })).toBe(false)
  })

  it('does not start a run from a focused button or link, which the user is about to press', () => {
    expect(shortcutMayStartRun({ ...base, onControl: true })).toBe(false)
  })
})
