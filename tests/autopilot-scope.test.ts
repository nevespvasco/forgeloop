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
