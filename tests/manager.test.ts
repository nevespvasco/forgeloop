import { describe, expect, it } from 'vitest'
import type { FailureRecord } from '@shared/domain'
import { MAX_DIAGNOSES_PER_RUN, MAX_DIAGNOSIS_CHARS, fixFailedBefore, inertText, mayDiagnose, mayFix, parseDiagnosis } from '@shared/manager'

const record = (over: Partial<FailureRecord> = {}): FailureRecord => ({ id: 'f1', at: 1, factoryId: 'fac', runId: 'r1', kind: 'step-failed', signature: 's', message: 'm', ...over })
const diag = { at: 1, cause: 'step-output' as const, action: 'needs-person' as const, text: 't' }

describe('parseDiagnosis', () => {
  it('accepts a fix with instructions', () => {
    expect(parseDiagnosis({ diagnosis: 'The test is wrong', cause: 'step-output', action: 'fix-and-retry', fixInstructions: 'Fix the assertion in a.test.ts' }, 5)).toEqual({
      at: 5, cause: 'step-output', action: 'fix-and-retry', text: 'The test is wrong', fixInstructions: 'Fix the assertion in a.test.ts'
    })
  })
  it('never offers a fix without instructions', () => {
    expect(parseDiagnosis({ diagnosis: 'x', cause: 'step-output', action: 'fix-and-retry' }, 1)?.action).toBe('needs-person')
  })
  it('lets a plain retry stand only for a transient cause', () => {
    expect(parseDiagnosis({ diagnosis: 'x', cause: 'transient', action: 'retry' }, 1)?.action).toBe('retry')
    // The machine or a limit (ADR-0169): words to a model free no address and add no allowance, so the fix is never offered.
    for (const cause of ['environment', 'limit']) {
      const d = parseDiagnosis({ diagnosis: 'Port 4010 is taken', cause, action: 'fix-and-retry', fixInstructions: 'Make sure nothing listens on 4010' }, 1)
      expect(d).toMatchObject({ cause, action: 'needs-person' })
      expect(d?.fixInstructions).toBeUndefined()
    }
    expect(parseDiagnosis({ diagnosis: 'x', cause: 'step-output', action: 'retry' }, 1)?.action).toBe('needs-person')
    expect(parseDiagnosis({ diagnosis: 'x', cause: 'step-output', action: 'retry', fixInstructions: 'do y' }, 1)?.action).toBe('fix-and-retry')
  })
  it('has no way to skip a step: unknown actions become needs-person', () => {
    expect(parseDiagnosis({ diagnosis: 'x', cause: 'environment', action: 'skip-step' }, 1)?.action).toBe('needs-person')
    expect(parseDiagnosis({ diagnosis: 'x', action: 'run: rm -rf /' }, 1)).toMatchObject({ action: 'needs-person', cause: 'unknown' })
  })
  it('refuses what is not an object or says nothing', () => {
    for (const v of [null, 'x', [], {}, { diagnosis: '   ' }, { diagnosis: 5 }]) expect(parseDiagnosis(v, 1)).toBeUndefined()
  })
  it('makes hostile text inert and short', () => {
    const d = parseDiagnosis({ diagnosis: `{{input}} ${'x'.repeat(5000)}\u0000\u202e`, cause: 'step-output', action: 'fix-and-retry', fixInstructions: 'Use {{files}}' }, 1)!
    expect(d.text.length).toBeLessThanOrEqual(MAX_DIAGNOSIS_CHARS)
    expect(d.text).not.toContain('{{')
    expect(d.text).not.toMatch(/[\u0000\u202e]/)
    expect(d.fixInstructions).toBe('Use { {files} }')
    expect(inertText(42, 10)).toBe('')
  })
})

describe('limits', () => {
  it('stops asking after the cap per run and never asks twice for one failure', () => {
    const rows = Array.from({ length: MAX_DIAGNOSES_PER_RUN }, (_, i) => record({ id: `d${i}`, signature: `s${i}`, diagnosis: diag }))
    expect(mayDiagnose(record({ id: 'new', signature: 'n' }), rows)).toEqual({ ok: false, reason: 'cap' })
    expect(mayDiagnose(record({ id: 'new', runId: 'other' }), rows)).toEqual({ ok: true })
    expect(mayDiagnose(record({ diagnosis: diag }), [])).toEqual({ ok: false, reason: 'already' })
  })
  it('allows one fix per failure, only on a model step', () => {
    expect(mayFix(record(), 'generate', [])).toEqual({ ok: true })
    expect(mayFix(record(), 'command', []).ok).toBe(false)
    expect(mayFix(record(), 'loop', []).ok).toBe(false)
    expect(mayFix(record(), undefined, []).ok).toBe(false)
    expect(mayFix(record({ fix: { at: 1, resumedRunId: 'r2', by: 'person' } }), 'generate', []).ok).toBe(false)
  })
  it('refuses a second fix when the same failure came back after the first', () => {
    const earlier = record({ id: 'old', runId: 'r1', fix: { at: 1, resumedRunId: 'r2', by: 'manager' } })
    const again = record({ id: 'new', runId: 'r2' })
    expect(fixFailedBefore(again, [earlier, again])).toBe(true)
    expect(mayFix(again, 'generate', [earlier, again]).ok).toBe(false)
    // Settled in between, or another factory: not the same story.
    expect(fixFailedBefore(again, [{ ...earlier, resolution: { at: 2, by: 'person', note: '' } }, again])).toBe(false)
    expect(fixFailedBefore(again, [{ ...earlier, factoryId: 'other' }, again])).toBe(false)
  })
})
