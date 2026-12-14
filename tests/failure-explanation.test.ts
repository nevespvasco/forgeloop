import { describe, expect, it } from 'vitest'
import { explainVerificationFailure, failureFromRun } from '@shared/failures-helpers'
import type { StepRun } from '@shared/domain'

const verdict = (category: string, v: 'pass' | 'fail') => `x\n\`\`\`verification\n${JSON.stringify({ category, verdict: v, findings: v === 'fail' ? ['a nit'] : [] })}\n\`\`\``
const step = (path: string, stepId: string, kind: StepRun['kind'], output: string): StepRun => ({ path, stepId, title: stepId, kind, status: 'succeeded', output })
const factory = { steps: [{ id: 'verify', steps: [{ id: 'ui', verifies: 'ui' }, { id: 'design', verifies: 'design' }] }] } as never
const doc = (n: number) => `\`\`\`\`md file=docs/design/spec.md\n${'x'.repeat(n)}\n\`\`\`\``

describe('explainVerificationFailure', () => {
  it('says a doc-only loop with changing findings looks like a concept task', () => {
    const stepRuns = [
      step('verify#1/fixes', 'fixes', 'refine', doc(5000)), step('verify#1/ui', 'ui', 'review', verdict('ui', 'fail')),
      step('verify#2/fixes', 'fixes', 'refine', doc(6000)), step('verify#2/design', 'design', 'review', verdict('design', 'fail'))
    ]
    const text = explainVerificationFailure({ stepRuns, factory }) ?? ''
    expect(text).toContain('only wrote documentation')
    expect(text).toContain('docs/design/spec.md')
    expect(text).toContain('something different')
  })
  it('points at a real problem when the same check fails every round on code', () => {
    const stepRuns = [
      step('verify#1/fixes', 'fixes', 'refine', '```ts file=src/a.ts\nx\n```'), step('verify#1/ui', 'ui', 'review', verdict('ui', 'fail')),
      step('verify#2/fixes', 'fixes', 'refine', '```ts file=src/a.ts\ny\n```'), step('verify#2/ui', 'ui', 'review', verdict('ui', 'fail'))
    ]
    const text = explainVerificationFailure({ stepRuns, factory }) ?? ''
    expect(text).not.toContain('documentation')
    expect(text).toContain('failed in every round')
  })
  it('says nothing with fewer than two failing rounds, and is attached to a failed run', () => {
    expect(explainVerificationFailure({ stepRuns: [], factory })).toBeUndefined()
    const c = failureFromRun({ id: 'r', factoryId: 'f', status: 'failed', error: 'Verification did not pass: UI review still failing after 4 rounds.', stepRuns: [], startedAt: 1, factory }, undefined)
    expect(c?.kind).toBe('verification-failed')
    expect(c?.explanation).toBeUndefined()
  })
})

describe('repeatedResumeWarning', () => {
  const stalled = (n: number) => ({ status: 'failed' as const, error: `Verification did not pass: UI review, Design still failing after ${n} rounds.` })
  const cancelled = { status: 'cancelled' as const, error: 'Cancelled by user' }
  it('warns on the third attempt at the same verification failure, whatever the round numbers say', async () => {
    const { repeatedResumeWarning } = await import('@shared/failures-helpers')
    expect(repeatedResumeWarning([stalled(4), stalled(8)])).toMatch(/attempt 3 on the same verification failure/)
    expect(repeatedResumeWarning([stalled(4), cancelled, stalled(8), stalled(12)])).toMatch(/attempt 4/)
  })
  it('stays quiet for the first and second attempt, another failure, or a failure that is not about verification', async () => {
    const { repeatedResumeWarning } = await import('@shared/failures-helpers')
    expect(repeatedResumeWarning([stalled(4)])).toBeUndefined()
    expect(repeatedResumeWarning([stalled(4), { status: 'failed', error: 'A step failed: boom' }])).toBeUndefined()
    expect(repeatedResumeWarning([{ status: 'failed', error: 'The command exited with 1' }, { status: 'failed', error: 'The command exited with 1' }, { status: 'failed', error: 'The command exited with 1' }])).toBeUndefined()
    expect(repeatedResumeWarning([cancelled, stalled(4)])).toBeUndefined()
    expect(repeatedResumeWarning([])).toBeUndefined()
  })
})
