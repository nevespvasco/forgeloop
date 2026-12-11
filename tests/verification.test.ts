import { describe, expect, it } from 'vitest'
import { executeRun } from '../src/core/engine/engine'
import type { Step } from '../src/shared/domain'
import { VERIFICATION_ERROR_PREFIX } from '../src/shared/autopilot-helpers'
import {
  addVerification, classifyByRules, commandVerdict, newVerification, parseVerificationPlan, parseVerificationVerdict
} from '../src/shared/verification'
import { factory, host, run, scripted, step } from './engine-helpers'

describe('classifying a task by rules', () => {
  it('reads the words of the task', () => {
    const cats = (t: string) => classifyByRules(t).map((h) => h.category)
    expect(cats('Add a login with a password reset token')).toContain('security')
    expect(cats('Redesign the settings dialog and its dark mode')).toContain('ui')
    expect(cats('Add a migration for the new column')).toContain('data')
    expect(cats('Rename a variable')).toEqual([])
  })
  it('reads the paths of a diff and never returns baseline', () => {
    const hits = classifyByRules('', ['src/renderer/App.tsx', 'package.json', 'src/main/index.ts'])
    expect(hits.map((h) => h.category).sort()).toEqual(['dependencies', 'security', 'ui'])
    expect(hits.some((h) => (h.category as string) === 'baseline')).toBe(false)
  })
  it('survives a hostile, huge input quickly', () => {
    const t = Date.now()
    classifyByRules('a'.repeat(5_000_000), Array.from({ length: 5000 }, (_, i) => `x/${'y'.repeat(200)}${i}`))
    expect(Date.now() - t).toBeLessThan(1500)
  })
})

describe('the plan only grows', () => {
  it('always has baseline, drops unknown names and keeps a stable order', () => {
    const base = newVerification()
    const { plan, added } = addVerification(base, ['ui', 'security', 'made-up' as never], 'model')
    expect(plan.categories).toEqual(['baseline', 'security', 'ui'])
    expect(added).toEqual(['ui', 'security'])
    expect(addVerification(plan, ['ui'], 'model').added).toEqual([])
    expect(base.categories).toEqual(['baseline'])
  })
})

describe('what a model or command says', () => {
  it('reads the verification-plan block and drops unknown categories', () => {
    expect(parseVerificationPlan('x\n```verification-plan\n["security","nope",{"category":"ui"}]\n```')).toEqual(['security', 'ui'])
    expect(parseVerificationPlan('no block')).toEqual([])
    expect(parseVerificationPlan('```verification-plan\n{bad\n```')).toEqual([])
  })
  it('passes only on an explicit pass for the right category', () => {
    const block = (o: object) => `review\n\`\`\`verification\n${JSON.stringify(o)}\n\`\`\``
    expect(parseVerificationVerdict(block({ category: 'security', verdict: 'pass' }), 'security').verdict).toBe('pass')
    expect(parseVerificationVerdict(block({ category: 'ui', verdict: 'pass' }), 'security').verdict).toBe('fail')
    expect(parseVerificationVerdict(block({ category: 'security', verdict: 'fail', findings: ['SQL injection'] }), 'security').findings).toEqual(['SQL injection'])
    expect(parseVerificationVerdict('looks good to me', 'security').verdict).toBe('fail')
    expect(parseVerificationVerdict(block({ category: 'security', verdict: 'maybe' }), 'security').verdict).toBe('fail')
  })
  it('trusts only the engine’s own exit line for a command', () => {
    expect(commandVerdict('ok\nexit code: 0', 'baseline').verdict).toBe('pass')
    expect(commandVerdict('exit code: 0\nboom\nexit code: 1', 'baseline').verdict).toBe('fail')
    expect(commandVerdict('exit code: 0\nstill going', 'baseline').verdict).toBe('fail')
  })
})

const suite = (id: string, verifies: Step['verifies']): Step => ({ ...step({ id, prompt: `review ${id}` }), verifies })
const verdict = (category: string, v: 'pass' | 'fail') => `\`\`\`verification\n${JSON.stringify({ category, verdict: v, findings: v === 'fail' ? ['fix it'] : [] })}\n\`\`\``
const loop = (body: Step[], max = 3): Step => ({ ...step({ id: 'verify', prompt: '' }), kind: 'loop', maxIterations: max, stopWhenVerified: true, steps: body })

describe('the verification loop', () => {
  it('skips suites that were not chosen and stops when all chosen ones pass in one round', async () => {
    const provider = scripted((req) => (req.prompt.includes('review sec') ? verdict('security', 'pass') : verdict('baseline', 'pass')))
    const f = factory([loop([suite('base', 'baseline'), suite('sec', 'security'), suite('ui', 'ui')])])
    const { h, events } = host(provider)
    const r = await executeRun({ run: run(f, 'Add a login with a password'), host: h, signal: new AbortController().signal })
    expect(r.status).toBe('succeeded')
    expect(r.verification?.categories).toEqual(['baseline', 'security'])
    expect(r.stepRuns.find((s) => s.path === 'verify#1/ui')?.status).toBe('skipped')
    const round = events.find((e) => e.type === 'verification.round')
    expect(round).toMatchObject({ round: 1 })
    expect(r.stepRuns.find((s) => s.path === 'verify')?.loopEnd?.reason).toBe('verified')
  })

  it('runs every suite again until all pass in the same round', async () => {
    let secCalls = 0
    const provider = scripted((req) => {
      const text = req.prompt
      if (text.includes('review sec')) return verdict('security', ++secCalls < 2 ? 'fail' : 'pass')
      return verdict('baseline', 'pass')
    })
    const f = factory([loop([suite('base', 'baseline'), suite('sec', 'security')])])
    const { h } = host(provider)
    const r = await executeRun({ run: run(f, 'harden the token handling'), host: h, signal: new AbortController().signal })
    expect(r.status).toBe('succeeded')
    expect(r.stepRuns.find((s) => s.path === 'verify')?.loopEnd).toMatchObject({ reason: 'verified', iterations: 2 })
    expect(r.stepRuns.find((s) => s.path === 'verify#2/base')?.status).toBe('succeeded')
  })

  it('fails the run with the verification prefix when the rounds run out', async () => {
    const provider = scripted(() => verdict('baseline', 'fail'))
    const f = factory([loop([suite('base', 'baseline')], 2)])
    const { h } = host(provider)
    const r = await executeRun({ run: run(f, 'task'), host: h, signal: new AbortController().signal })
    expect(r.status).toBe('failed')
    expect(r.error?.startsWith(VERIFICATION_ERROR_PREFIX)).toBe(true)
  })

  it('fails when the task needs a category the factory has no suite for', async () => {
    const provider = scripted(() => verdict('baseline', 'pass'))
    const f = factory([loop([suite('base', 'baseline')])])
    const { h } = host(provider)
    const r = await executeRun({ run: run(f, 'fix the password hashing'), host: h, signal: new AbortController().signal })
    expect(r.status).toBe('failed')
    expect(r.error).toContain('no check for Security review')
  })

  it('widens the plan from the real diff and from a classifier step, never narrows it', async () => {
    const provider = scripted((req) => {
      const text = req.prompt
      if (text.includes('classify')) return '```verification-plan\n["ui"]\n```'
      return verdict(text.includes('review ui') ? 'ui' : text.includes('review data') ? 'data' : 'baseline', 'pass')
    })
    const f = factory([
      { ...step({ id: 'cls', prompt: 'classify' }), classifies: true },
      loop([suite('base', 'baseline'), suite('ui', 'ui'), suite('data', 'data')])
    ])
    const { h, events } = host(provider, { changedPaths: async () => ['db/migrations/001.sql'] })
    const r = await executeRun({ run: run(f, 'tidy'), host: h, signal: new AbortController().signal })
    expect(r.status).toBe('succeeded')
    expect(r.verification?.categories).toEqual(['baseline', 'ui', 'data'])
    expect(events.filter((e) => e.type === 'verification.planned').length).toBe(3)
  })
})

describe('the Autopilot template', () => {
  it('has one suite for every category, inside a verified loop, and a pull-request step that follows its checks', async () => {
    const { TEMPLATES } = await import('../src/core/templates')
    const { VERIFICATION_CATEGORIES } = await import('../src/shared/verification')
    const t = TEMPLATES.find((x) => x.id === 'autopilot')
    expect(t).toBeDefined()
    const loopStep = t?.steps.find((s) => s.kind === 'loop')
    expect(loopStep?.stopWhenVerified).toBe(true)
    expect((loopStep?.steps ?? []).map((s) => s.verifies).filter(Boolean).sort()).toEqual([...VERIFICATION_CATEGORIES].sort())
    expect(t?.steps.some((s) => s.classifies)).toBe(true)
    expect(t?.steps.find((s) => s.kind === 'pull-request')?.pullRequest?.afterOpen).toMatchObject({ follow: true, autoFix: true })
  })
})
