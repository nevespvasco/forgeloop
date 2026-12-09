import { describe, expect, it } from 'vitest'
import { executeRun } from '../src/core/engine/engine'
import { TEMPLATES } from '../src/core/templates'
import { factory, host, run, scripted } from './engine-helpers'

// Token-cost review, phase 1: the built-in feature template must not pay for work that has no effect.

const feature = TEMPLATES.find((t) => t.id === 'feature')!
const go = async (answer: (stepId: string, call: number) => string) => {
  const provider = scripted((req, call) => answer(String(req.system?.slice(0, 12)), call))
  const { h } = host(provider)
  const f = factory(feature.steps.map((s) => ({ ...s })) as never, { context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true } as never })
  const r = run(f, 'add a thing')
  await executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1 })
  return { r, provider }
}

describe('feature template', () => {
  it('does not rewrite the code after an approved review, and the summary still has the implementation', async () => {
    const { r, provider } = await go((who) => (who.startsWith('You are a me') ? 'Looks fine.\nVERDICT: APPROVED' : 'CODE-V1'))
    expect(r.status).toBe('succeeded')
    const refine = r.stepRuns.filter((s) => s.stepId === 'refine')
    expect(refine.every((s) => s.status === 'skipped')).toBe(true)
    const summary = provider.requests.at(-1)?.prompt ?? ''
    expect(summary).toContain('CODE-V1')
  })

  it('still refines when the review asks for changes, then stops once it approves', async () => {
    let reviews = 0
    const { r, provider } = await go((who) => {
      if (who.startsWith('You are a me')) return ++reviews === 1 ? 'Bug found.\nVERDICT: CHANGES REQUESTED' : 'Fine now.\nVERDICT: APPROVED'
      return 'CODE'
    })
    expect(r.status).toBe('succeeded')
    const refines = r.stepRuns.filter((s) => s.stepId === 'refine')
    expect(refines.map((s) => s.status)).toEqual(['succeeded', 'skipped'])
    expect(provider.requests.at(-1)?.prompt).toContain('Latest refinement')
  })
})
