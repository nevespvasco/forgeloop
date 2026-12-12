import { describe, expect, it } from 'vitest'
import { testFailureHint } from '@shared/provider-hints'

describe('testFailureHint', () => {
  it('points at the key when none is stored or the service refuses it', () => {
    expect(testFailureHint('No API key is saved for this provider.')).toMatch(/key/i)
    expect(testFailureHint('401 Unauthorized')).toMatch(/refused the key/i)
  })

  it('points at the command or the address for the other common failures', () => {
    expect(testFailureHint('The command "codex" was not found on PATH')).toMatch(/Install the command/)
    expect(testFailureHint('fetch failed')).toMatch(/Base URL/)
  })

  it('suggests nothing for a message it does not recognise', () => {
    expect(testFailureHint('The model said no.')).toBeUndefined()
  })
})
