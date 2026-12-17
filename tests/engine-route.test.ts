import { describe, expect, it } from 'vitest'
import type { Run, Step } from '../src/shared/domain'
import { executeRun, type EngineHost } from '../src/core/engine/engine'
import { routeProblems } from '../src/shared/route-helpers'
import { factory, host, run, scripted, step } from './engine-helpers'

const go = (r: Run, h: EngineHost, extra: Partial<Parameters<typeof executeRun>[0]> = {}) =>
  executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1, ...extra })
const route = (id: string, routes: Step['routes'], extra: Partial<Step> = {}): Step => ({ ...step({ id, prompt: '' }), kind: 'route', routes, ...extra })
const contains = (value: string, source = 'previous') => ({ source, op: 'contains' as const, value })
const statuses = (r: Run) => r.stepRuns.map((s) => `${s.path}:${s.status}`)

/** Triage answers "spec", "small" or "question"; the rest echo their id. */
const triageFlow = (): Step[] => [
  step({ id: 'triage', prompt: 'triage {{input}}' }),
  route('pick', [
    { to: 'spec', when: contains('spec') },
    { to: 'implement', when: contains('small') },
    { to: 'answer', when: contains('question') }
  ]),
  step({ id: 'spec', prompt: 'spec' }),
  step({ id: 'implement', prompt: 'implement' }),
  step({ id: 'answer', prompt: 'answer' })
]

describe('route steps (ADR-0144)', () => {
  it('takes the first route whose condition holds and records the steps it jumps over as skipped', async () => {
    const provider = scripted((req) => (req.prompt.startsWith('triage') ? 'small change' : req.prompt))
    const r = run(factory(triageFlow()))
    await go(r, host(provider).h)
    expect(r.status).toBe('succeeded')
    expect(statuses(r)).toEqual(['triage:succeeded', 'pick:succeeded', 'spec:skipped', 'implement:succeeded', 'answer:succeeded'])
    expect(r.stepRuns.find((s) => s.path === 'pick')).toMatchObject({ routedTo: 'implement', output: 'Went to "implement" (its condition held).' })
    expect(r.stepRuns.find((s) => s.path === 'spec')?.skipReason).toBe('Skipped: "pick" went to "implement".')
    // The route passes the output before it through: implement's {{previous}} would still be the triage.
    expect(provider.requests.map((q) => q.prompt)).toEqual(['triage task', 'implement', 'answer'])
  })

  it('goes on to the next step when no route is taken, or to `otherwise`, or to the end', async () => {
    const provider = scripted((req) => (req.prompt.startsWith('triage') ? 'nothing matches' : req.prompt))
    const r1 = run(factory(triageFlow()))
    await go(r1, host(provider).h)
    expect(r1.stepRuns.find((s) => s.path === 'pick')).toMatchObject({ routedTo: 'next', output: 'No route was taken: on to the next step.' })
    expect(statuses(r1).filter((s) => s.endsWith('skipped'))).toEqual([])

    const flow = triageFlow()
    ;(flow[1] as Step).otherwise = 'end'
    const r2 = run(factory(flow))
    await go(r2, host(provider).h)
    expect(r2.status).toBe('succeeded')
    expect(statuses(r2)).toEqual(['triage:succeeded', 'pick:succeeded', 'spec:skipped', 'implement:skipped', 'answer:skipped'])
  })

  it('goes back to an earlier step, and fails with fixed words past the limit', async () => {
    let reviews = 0
    const provider = scripted((req) => (req.prompt === 'review' ? (++reviews < 3 ? 'revise please' : 'approved') : req.prompt))
    const steps = [step({ id: 'spec', prompt: 'spec' }), step({ id: 'review', prompt: 'review' }), route('again', [{ to: 'spec', when: contains('revise') }]), step({ id: 'build', prompt: 'build' })]
    const r = run(factory(steps))
    await go(r, host(provider).h)
    expect(r.status).toBe('succeeded')
    expect(r.stepRuns.map((s) => s.path)).toEqual(['spec', 'review', 'again', 'spec@2', 'review@2', 'again@2', 'spec@3', 'review@3', 'again@3', 'build'])

    reviews = -10
    const limited = run(factory([steps[0] as Step, steps[1] as Step, { ...(steps[2] as Step), maxVisits: 1 }, steps[3] as Step]))
    await go(limited, host(provider).h)
    expect(limited.status).toBe('failed')
    expect(limited.error).toContain('"again" sent the run back to "spec" more than 1 time.')
  })

  it('asks a person when a judged route is in doubt, and does not take it when nobody can answer', async () => {
    const provider = scripted((req) => req.prompt)
    const steps = [step({ id: 'a', prompt: 'a' }), route('pick', [{ to: 'c', when: { source: 'previous', op: 'judged', value: '', question: 'Is it big?' } }]), step({ id: 'b', prompt: 'b' }), step({ id: 'c', prompt: 'c' })]
    const asked: string[] = []
    const attended = run(factory(steps))
    await go(attended, host(provider, {
      judge: { noul: async () => 0.5 },
      requestApproval: async (path, gate) => {
        asked.push(`${path}:${gate}`)
        return { action: 'approve' }
      }
    }).h)
    expect(asked).toEqual(['pick:condition'])
    expect(attended.stepRuns.find((s) => s.path === 'pick')?.routedTo).toBe('c')

    const nobody = run(factory(steps))
    nobody.trigger = 'schedule'
    await go(nobody, host(provider, { judge: { noul: async () => 0.5 } }).h)
    expect(nobody.stepRuns.find((s) => s.path === 'pick')?.routedTo).toBe('next')
  })

  it('a resume follows the way the earlier run went instead of deciding again', async () => {
    let calls = 0
    const provider = scripted((req) => {
      calls++
      if (req.prompt.startsWith('triage')) return calls === 1 ? 'small' : 'spec'
      if (req.prompt === 'answer' && calls < 4) return new Error('provider down')
      return req.prompt
    })
    const f = factory(triageFlow())
    const first = run(f)
    await go(first, host(provider).h, { retryDelayMs: 1 })
    expect(first.status).toBe('failed')
    const second = run(f)
    await go(second, host(provider).h, { seed: first.stepRuns })
    expect(second.status).toBe('succeeded')
    // triage was not asked again (it would now say "spec"): the copied route still goes to implement.
    expect(statuses(second)).toEqual(['triage:succeeded', 'pick:succeeded', 'spec:skipped', 'implement:succeeded', 'answer:succeeded'])
  })

  it('refuses a route inside a parallel group, to itself, or to a step that is not next to it', () => {
    const inner = route('r', [{ to: 'x' }])
    expect(routeProblems([{ ...step({ id: 'p', prompt: '' }), kind: 'parallel', steps: [inner, step({ id: 'x', prompt: '' })] }])[0]?.message).toMatch(/parallel/)
    expect(routeProblems([route('r', [{ to: 'r' }])])[0]?.message).toMatch(/itself/)
    expect(routeProblems([route('r', [{ to: 'elsewhere' }])])[0]?.message).toMatch(/not a step next to/)
    expect(routeProblems([route('r', [])])[0]?.message).toMatch(/at least one/)
    expect(routeProblems([route('r', [{ to: 'end' }])])).toEqual([])
  })
})

describe('resume point after a route went back (ADR-0144)', () => {
  it('names the later visit that stopped', async () => {
    const { resumePoint } = await import('../src/shared/resume-helpers')
    const steps = [step({ id: 'spec', prompt: '' }), route('again', [{ to: 'spec' }]), step({ id: 'build', prompt: '' })]
    const records = [
      { path: 'spec', stepId: 'spec', title: 'spec', kind: 'custom' as const, status: 'succeeded' as const, output: '' },
      { path: 'again', stepId: 'again', title: 'again', kind: 'route' as const, status: 'succeeded' as const, output: '', routedTo: 'spec' },
      { path: 'spec@2', stepId: 'spec', title: 'spec', kind: 'custom' as const, status: 'failed' as const, output: '' }
    ]
    expect(resumePoint(steps, records)).toMatchObject({ stepId: 'spec' })
  })
})
