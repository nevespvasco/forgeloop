import { describe, expect, it } from 'vitest'
import { SCOPE_CONFIRMED_LABEL, conceptualScope, scopeQuestion } from '@autopilot/shared/scope'

describe('conceptualScope', () => {
  it.each([
    ['### Escopo (apenas conceptual)\n- x', 'apenas conceptual'],
    ['Escopo apenas teórico', 'apenas teórico'],
    ['This is a design only task', 'design only'],
    ['Just a wireframe only, no code please', 'wireframe only'],
    ['Deliver the concept: no implementation', 'no implementation']
  ])('finds %j', (text, matched) => expect(conceptualScope(text)).toBe(matched))
  it('leaves ordinary tasks alone', () => {
    expect(conceptualScope('Add a retry queue for invoice webhooks, with tests.')).toBeUndefined()
    expect(conceptualScope('Fix the design system tokens in the header')).toBeUndefined()
  })
  it('is skipped by the confirming label and survives hostile input', () => {
    expect(conceptualScope('apenas conceptual', ['Autopilot:Scope-Confirmed'])).toBeUndefined()
    expect(SCOPE_CONFIRMED_LABEL).toBe('autopilot:scope-confirmed')
    expect(() => conceptualScope('apenas '.repeat(100_000))).not.toThrow()
  })
  it('quotes only a cleaned, capped match', () => {
    expect(scopeQuestion('a"b\nc')).toContain('"a b c"')
  })
})

describe('reasonWithContext', () => {
  it('adds the why after the engine line, and fits what a task row can hold', async () => {
    const { reasonWithContext } = await import('@autopilot/shared/failure')
    expect(reasonWithContext('Verification did not pass: X.', 'It only wrote documentation.')).toBe('Verification did not pass: X. Why: It only wrote documentation.')
    const long = reasonWithContext('E'.repeat(400), 'W'.repeat(900))
    expect(long.length).toBeLessThanOrEqual(500)
    expect(long).toContain(' Why: ')
  })
  it('leaves the line alone when there is no why, it is already in the line, or there is no room for it', async () => {
    const { reasonWithContext } = await import('@autopilot/shared/failure')
    expect(reasonWithContext('The run failed.', undefined)).toBe('The run failed.')
    expect(reasonWithContext('Only docs were changed.', 'Only docs were changed.')).toBe('Only docs were changed.')
    expect(reasonWithContext('a'.repeat(100), 'a why that is long enough to count as text', 120)).toBe('a'.repeat(100))
  })
})
