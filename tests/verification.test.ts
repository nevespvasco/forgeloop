import { describe, expect, it } from 'vitest'
import { executeRun } from '../src/core/engine/engine'
import type { Step } from '../src/shared/domain'
import { UNJUDGED_ERROR_PREFIX, VERIFICATION_ERROR_PREFIX } from '../src/shared/autopilot-helpers'
import {
  addVerification, classifyByRules, commandVerdict, generalChecks, isDocsPath, newVerification, parseVerificationPlan, parseVerificationVerdict, verificationStalled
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
    // A verdict after a file with fenced blocks of its own is still read (ADR-0114): the inner fence must not end the file's block early.
    const withFile = '```md file=d.md\n```ts\nx\n```\ntail\n```\n\n```verification\n{"category":"ui","verdict":"fail","findings":["a"]}\n```'
    expect(parseVerificationVerdict(withFile, 'ui')).toMatchObject({ verdict: 'fail', findings: ['a'] })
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
  it('tells a reviewer that gave no answer from one that found something wrong (ADR-0122)', () => {
    const block = (o: object) => `review\n\`\`\`verification\n${JSON.stringify(o)}\n\`\`\``
    // No usable answer: still not a pass, but nobody said the code is wrong.
    for (const text of ['looks good to me', '```verification\n{bad\n```', block({ category: 'ui', verdict: 'pass' }), block({ category: 'security', verdict: 'maybe' }), block([])])
      expect(parseVerificationVerdict(text, 'security'), text).toMatchObject({ verdict: 'fail', unjudged: true })
    // A real "fail" is a finding about the code and carries no mark.
    const real = parseVerificationVerdict(block({ category: 'security', verdict: 'fail', findings: ['SQL injection'] }), 'security')
    expect(real).toEqual({ verdict: 'fail', findings: ['SQL injection'] })
    expect(parseVerificationVerdict(block({ category: 'security', verdict: 'pass' }), 'security')).toEqual({ verdict: 'pass', findings: [] })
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

  describe('the fix step of the first round', () => {
    const fix: Step = { ...step({ id: 'fix', prompt: 'apply the fix' }), kind: 'refine' }
    const review = () => {
      let base = 0
      return scripted((req) => (req.prompt.includes('apply the fix') ? 'fixed' : req.prompt.includes('review base') ? verdict('baseline', ++base < 2 ? 'fail' : 'pass') : 'built'))
    }

    it('is skipped while no check has run, and runs once a round has found something', async () => {
      const provider = review()
      const { h } = host(provider)
      const r = await executeRun({ run: run(factory([loop([fix, suite('base', 'baseline')])]), 'task'), host: h, signal: new AbortController().signal })
      expect(r.status).toBe('succeeded')
      expect(r.stepRuns.find((s) => s.path === 'verify#1/fix')).toMatchObject({ status: 'skipped', skipReason: 'Nothing to fix yet: no check has run in this round.' })
      expect(r.stepRuns.find((s) => s.path === 'verify#2/fix')?.status).toBe('succeeded')
      expect(provider.requests.filter((q) => q.prompt.includes('apply the fix'))).toHaveLength(1)
    })

    it('still runs in the first round when an earlier answer left a file unwritten', async () => {
      const provider = review()
      const { h } = host(provider, { applyProposals: async () => ({ written: [], refused: [{ file: 'src/a.ts', reason: 'unclosed' as const }] }) })
      const build: Step = { ...step({ id: 'build', prompt: 'build it' }), kind: 'generate' }
      const r = await executeRun({ run: run(factory([build, loop([fix, suite('base', 'baseline')])]), 'task'), host: h, signal: new AbortController().signal })
      expect(r.stepRuns.find((s) => s.path === 'verify#1/fix')?.status).toBe('succeeded')
    })
  })

  describe('a reviewer that gives no usable answer (ADR-0122)', () => {
    const fixStep = step({ id: 'fix', prompt: 'apply the fix' })
    it('stops after the round without sending anything to fix, and says so', async () => {
      let fixes = 0
      const provider = scripted((req) => {
        if (req.prompt.includes('apply the fix')) return `fix ${++fixes}`
        return 'I looked at it and it seems fine.'
      })
      const { h, events } = host(provider)
      const r = await executeRun({ run: run(factory([loop([fixStep, suite('base', 'baseline')], 5)]), 'task'), host: h, signal: new AbortController().signal })
      expect(r.status).toBe('failed')
      expect(r.error?.startsWith(UNJUDGED_ERROR_PREFIX)).toBe(true)
      expect(r.error?.startsWith(VERIFICATION_ERROR_PREFIX)).toBe(false)
      expect(fixes).toBe(1)
      const rounds = events.filter((e) => e.type === 'verification.round')
      expect(rounds).toHaveLength(1)
      expect(rounds[0]).toMatchObject({ results: [expect.objectContaining({ category: 'baseline', verdict: 'fail', unjudged: true })] })
    })
    it('stops when only one of several reviewers was unjudged, even if another found a real problem', async () => {
      let fixes = 0
      const provider = scripted((req) => {
        if (req.prompt.includes('apply the fix')) return `fix ${++fixes}`
        if (req.prompt.includes('review sec')) return verdict('security', 'fail')
        return 'no block here'
      })
      const { h, events } = host(provider)
      const r = await executeRun({ run: run(factory([loop([fixStep, suite('base', 'baseline'), suite('sec', 'security')], 5)]), 'harden the token handling'), host: h, signal: new AbortController().signal })
      expect(r.error?.startsWith(UNJUDGED_ERROR_PREFIX)).toBe(true)
      expect(fixes).toBe(1)
      expect(events.find((e) => e.type === 'verification.round')).toMatchObject({
        results: expect.arrayContaining([expect.objectContaining({ category: 'baseline', unjudged: true }), expect.not.objectContaining({ unjudged: true })])
      })
    })
    it('still goes on to another round when the reviewer says the code is wrong', async () => {
      let fixes = 0
      let reviews = 0
      const provider = scripted((req) => {
        if (req.prompt.includes('apply the fix')) return `fix ${++fixes}`
        return verdict('baseline', ++reviews < 2 ? 'fail' : 'pass')
      })
      const { h } = host(provider)
      const r = await executeRun({ run: run(factory([loop([fixStep, suite('base', 'baseline')], 5)]), 'task'), host: h, signal: new AbortController().signal })
      expect(r.status).toBe('succeeded')
      expect(fixes).toBe(2)
    })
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

describe('the task coverage and the code review', () => {
  it('counts configuration as code and only documentation as docs', () => {
    for (const p of ['README.md', 'docs/guide.mdx', 'docs/img/shot.png', 'notes.txt']) expect(isDocsPath(p), p).toBe(true)
    for (const p of ['package.json', '.github/workflows/ci.yml', 'tsconfig.json', 'Makefile', 'docs/build.js', 'src/a.ts', 'vite.config.ts']) expect(isDocsPath(p), p).toBe(false)
  })
  it('picks the coverage from a task text and the review from a diff that is not only documentation', () => {
    const cats = (t: string, paths: string[]) => generalChecks(t, paths).map((h) => h.category)
    expect(cats('Add a filter', ['src/a.ts'])).toEqual(['acceptance', 'review'])
    expect(cats('Add a filter', ['README.md', 'docs/x.md'])).toEqual(['acceptance'])
    expect(cats('Add a filter', ['README.md', 'package.json'])).toEqual(['acceptance', 'review'])
    expect(cats('   ', ['src/a.ts'])).toEqual(['review'])
    expect(cats('Add a filter', [])).toEqual(['acceptance'])
  })
  it('reads what the diff added that nobody asked for as a warning, only from the task coverage', () => {
    const block = (category: string, v: string) => `\`\`\`verification\n${JSON.stringify({ category, verdict: v, findings: [], extras: ['renamed a helper'] })}\n\`\`\``
    expect(parseVerificationVerdict(block('acceptance', 'pass'), 'acceptance')).toEqual({ verdict: 'pass', findings: [], warnings: ['renamed a helper'] })
    expect(parseVerificationVerdict(block('review', 'pass'), 'review')).toEqual({ verdict: 'pass', findings: [] })
  })
})

describe('the task coverage and the code review in a verified loop', () => {
  const acc = (v: 'pass' | 'fail', extras: string[] = []) => `\`\`\`verification\n${JSON.stringify({ category: 'acceptance', verdict: v, findings: v === 'fail' ? ['the filter is not saved'] : [], extras })}\n\`\`\``
  const body = [suite('base', 'baseline'), suite('acceptance', 'acceptance'), suite('review', 'review')]

  it('runs the review only after the coverage passed, and a failed coverage fails the round without a review', async () => {
    let accCalls = 0
    const provider = scripted((req) => (req.prompt.includes('review acceptance') ? acc(++accCalls < 2 ? 'fail' : 'pass') : req.prompt.includes('review review') ? verdict('review', 'pass') : verdict('baseline', 'pass')))
    const { h, events } = host(provider, { changedPaths: async () => ['src/a.ts'] })
    const r = await executeRun({ run: run(factory([loop(body)]), 'Add a date filter'), host: h, signal: new AbortController().signal })
    expect(r.status).toBe('succeeded')
    expect(r.verification?.categories).toEqual(['baseline', 'acceptance', 'review'])
    expect(r.stepRuns.find((s) => s.path === 'verify#1/review')?.status).toBe('skipped')
    expect(r.stepRuns.find((s) => s.path === 'verify#1/review')?.skipReason).toMatch(/Waits for the task coverage/)
    expect(r.stepRuns.find((s) => s.path === 'verify#2/review')?.status).toBe('succeeded')
    const rounds = events.filter((e) => e.type === 'verification.round')
    expect(rounds[0]).toMatchObject({ results: expect.arrayContaining([expect.objectContaining({ category: 'review', verdict: 'fail', findings: [expect.stringMatching(/Waits for the task coverage/)] })]) })
  })
  it('skips the review for a diff that is only documentation, and a warning does not fail the round', async () => {
    const provider = scripted((req) => (req.prompt.includes('review acceptance') ? acc('pass', ['renamed a helper']) : verdict('baseline', 'pass')))
    const { h, events } = host(provider, { changedPaths: async () => ['README.md'] })
    const r = await executeRun({ run: run(factory([loop(body)]), 'Explain the setup'), host: h, signal: new AbortController().signal })
    expect(r.status).toBe('succeeded')
    expect(r.verification?.categories).toEqual(['baseline', 'acceptance'])
    expect(r.stepRuns.find((s) => s.path === 'verify#1/review')?.skipReason).toMatch(/Not needed for this task/)
    expect(events.find((e) => e.type === 'verification.round')).toMatchObject({ results: expect.arrayContaining([expect.objectContaining({ category: 'acceptance', verdict: 'pass', warnings: ['renamed a helper'] })]) })
  })
  it('leaves a factory without these suites as it was', async () => {
    const provider = scripted(() => verdict('baseline', 'pass'))
    const { h } = host(provider, { changedPaths: async () => ['src/a.ts'] })
    const r = await executeRun({ run: run(factory([loop([suite('base', 'baseline')])]), 'Add a date filter'), host: h, signal: new AbortController().signal })
    expect(r.status).toBe('succeeded')
    expect(r.verification?.categories).toEqual(['baseline'])
  })
})

describe('the last round reruns what the fixes touched (ADR-0155)', () => {
  const body = [suite('base', 'baseline'), suite('acceptance', 'acceptance'), suite('review', 'review'), suite('security', 'security'), suite('ui', 'ui')]
  /** The changed file holds one thing after round 1 and another from round 2 on: the fix of round 2 edited it. */
  const editedInRound2 = (file: string, uiCalls: () => number) => async () => ({ [file]: uiCalls() < 2 ? 'sha256:before' : 'sha256:after' })

  it('does not run the security review again for a fix to a label in a component, and still checks the task and the code', async () => {
    let uiCalls = 0
    const provider = scripted((req) => {
      const of = (id: string) => req.prompt.includes(`review ${id}`)
      if (of('ui')) return verdict('ui', ++uiCalls === 1 ? 'fail' : 'pass')
      return verdict(of('acceptance') ? 'acceptance' : of('review') ? 'review' : of('security') ? 'security' : 'baseline', 'pass')
    })
    const { h, events } = host(provider, { changedPaths: async () => ['src/renderer/SaveButton.tsx'], changeStamps: editedInRound2('src/renderer/SaveButton.tsx', () => uiCalls) })
    const r = await executeRun({ run: run(factory([loop(body)]), 'Fix the aria-label on the login button'), host: h, signal: new AbortController().signal })
    expect(r.status).toBe('succeeded')
    expect(r.verification?.categories).toEqual(['baseline', 'acceptance', 'review', 'security', 'ui'])
    const at = (p: string) => r.stepRuns.find((s) => s.path === p)
    // Round 3 confirms: the task coverage always, the review because code changed, the interface ran and passed in round 2.
    expect(at('verify#3/acceptance')?.status).toBe('succeeded')
    expect(at('verify#3/review')?.status).toBe('succeeded')
    expect(at('verify#3/security')?.status).toBe('skipped')
    expect(at('verify#3/security')?.skipReason).toMatch(/^Passed in round 1; no fix since then touched what it checks/)
    expect(provider.requests.filter((q) => q.prompt.includes('review security'))).toHaveLength(1)
    // The skipped check counts as a pass in the round's result.
    expect(events.filter((e) => e.type === 'verification.round').at(-1)).toMatchObject({ round: 3, results: expect.arrayContaining([expect.objectContaining({ category: 'security', verdict: 'pass' })]) })
  })

  it('runs the security review again when the fix touched what it checks', async () => {
    let uiCalls = 0
    const provider = scripted((req) => {
      const of = (id: string) => req.prompt.includes(`review ${id}`)
      if (of('ui')) return verdict('ui', ++uiCalls === 1 ? 'fail' : 'pass')
      return verdict(of('acceptance') ? 'acceptance' : of('review') ? 'review' : of('security') ? 'security' : 'baseline', 'pass')
    })
    const { h } = host(provider, { changedPaths: async () => ['src/renderer/SaveButton.tsx', 'src/main/auth.ts'], changeStamps: editedInRound2('src/main/auth.ts', () => uiCalls) })
    const r = await executeRun({ run: run(factory([loop(body)]), 'Fix the aria-label on the login button'), host: h, signal: new AbortController().signal })
    expect(r.status).toBe('succeeded')
    expect(r.stepRuns.find((s) => s.path === 'verify#3/security')?.status).toBe('succeeded')
  })
})

describe('what reviewers note without failing the change (ADR-0176)', () => {
  const out = (category: string, body: object) => `\`\`\`verification\n${JSON.stringify({ category, verdict: 'pass', findings: [], ...body })}\n\`\`\``
  const sr = (stepId: string, status: string, output: string, kind = 'custom') => ({ stepId, status, output, kind })
  it('reads notes from any reviewer, capped, and never as a finding', () => {
    expect(parseVerificationVerdict(out('api', { notes: ['the error shape differs', 3, ''] }), 'api')).toEqual({ verdict: 'pass', findings: [], notes: ['the error shape differs'] })
    expect(parseVerificationVerdict(out('api', { notes: Array.from({ length: 200 }, (_, n) => `n${n}`) }), 'api').notes?.length).toBeLessThanOrEqual(20)
    expect(parseVerificationVerdict(out('api', { notes: 'text' }), 'api').notes).toBeUndefined()
  })
  it('lists the notes of each reviewer’s last finished review once, and none from a command', async () => {
    const { knownIssuesOf } = await import('../src/core/integrations/pull-request')
    expect(knownIssuesOf({ stepRuns: [
      sr('acceptance', 'succeeded', out('acceptance', { notes: ['old'] })), sr('acceptance', 'succeeded', out('acceptance', { notes: ['seasons are partial'] })), sr('acceptance', 'skipped', ''),
      sr('api', 'succeeded', out('api', { notes: ['seasons are partial', 'no version bump'] })), sr('ui', 'succeeded', out('ui', { notes: ['printed'] }), 'command')
    ] } as never)).toEqual(['seasons are partial', 'no version bump'])
  })
})

describe('what the pull request says was added beyond the task', () => {
  it('reads the last finished coverage review, and nothing from one that did not finish', async () => {
    const { addedBeyondTheTask } = await import('../src/core/integrations/pull-request')
    const out = (extras: string[]) => `\`\`\`verification\n${JSON.stringify({ category: 'acceptance', verdict: 'pass', findings: [], extras })}\n\`\`\``
    const sr = (stepId: string, status: string, output: string) => ({ stepId, status, output })
    expect(addedBeyondTheTask({ stepRuns: [sr('acceptance', 'succeeded', out(['old'])), sr('acceptance', 'succeeded', out(['renamed a helper'])), sr('acceptance', 'failed', out(['half']))] } as never)).toEqual(['renamed a helper'])
    expect(addedBeyondTheTask({ stepRuns: [sr('review', 'succeeded', out(['x']))] } as never)).toEqual([])
  })
})

describe('the Autopilot template', () => {
  it('tells every reviewer to open a cut file and to report only what blocks (ADR-0115, ADR-0116)', async () => {
    const { TEMPLATES } = await import('../src/core/templates')
    const t = TEMPLATES.find((x) => x.id === 'autopilot')
    const reviewers = (t?.steps.find((s) => s.kind === 'loop')?.steps ?? []).filter((s) => s.verifies && s.verifies !== 'baseline')
    expect(reviewers.length).toBeGreaterThan(5)
    for (const s of reviewers) {
      expect(s.prompt, s.id).toContain('open the file in the project folder')
      expect(s.prompt, s.id).toContain('Leave out style, taste and optional improvements')
    }
  })
  it('shows the reviewers the task, the diff and the tests, and nothing the author wrote', async () => {
    const { TEMPLATES } = await import('../src/core/templates')
    const t = TEMPLATES.find((x) => x.id === 'autopilot')
    const suites = (t?.steps.find((s) => s.kind === 'loop')?.steps ?? []).filter((s) => s.verifies === 'acceptance' || s.verifies === 'review')
    expect(suites.map((s) => s.id)).toEqual(['acceptance', 'review'])
    for (const s of suites) {
      expect(s.prompt).toContain('{{diff}}')
      expect(s.prompt).toContain('{{steps.baseline.output}}')
      for (const author of ['implement', 'fixes', 'classify', 'explore']) expect(s.prompt, `${s.id} -> ${author}`).not.toContain(`{{steps.${author}`)
      expect(s.system).toMatch(/did not write/)
    }
  })
  it('fails the task coverage only on the core of the task, not on optional parts or ones it has no tool to check (ADR-0131)', async () => {
    const { TEMPLATES } = await import('../src/core/templates')
    const t = TEMPLATES.find((x) => x.id === 'autopilot')
    const acceptance = (t?.steps.find((s) => s.kind === 'loop')?.steps ?? []).find((s) => s.id === 'acceptance')
    expect(acceptance?.prompt).toContain('every part of the core of the task is done')
    expect(acceptance?.prompt).toContain('never fails the review')
    expect(acceptance?.prompt).toContain('"extras"')
    expect(acceptance?.prompt).not.toContain('only when every part of the task is done')
  })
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

describe('a loop that goes nowhere (ADR-0116)', () => {
  it('is stalled when one check failed in each of the last three rounds and the count never went down', () => {
    expect(verificationStalled([['review', 'ui'], ['review', 'data'], ['review', 'ui', 'api']])).toEqual(['review'])
    expect(verificationStalled([['ui', 'data', 'api', 'design'], ['ui', 'review', 'data', 'api'], ['ui', 'review', 'data', 'design', 'api']])).toEqual(['ui', 'data', 'api'])
  })
  it('is not stalled while it improves, with fewer than three rounds, or when no check failed every time', () => {
    expect(verificationStalled([['a', 'b', 'c'], ['a', 'b'], ['a']] as never)).toBeUndefined()
    expect(verificationStalled([['review'], ['review']])).toBeUndefined()
    expect(verificationStalled([['review'], ['ui'], ['data']])).toBeUndefined()
    expect(verificationStalled([[], [], []])).toBeUndefined()
    // Only the last three rounds count: an old bad stretch does not stop a loop that has since improved.
    expect(verificationStalled([['review', 'ui'], ['review', 'ui'], ['review', 'ui'], ['review'], []])).toBeUndefined()
  })
})

describe('verificationDrifting', () => {
  const fail = [['ui'], ['performance'], ['ui', 'design'], ['performance']] as const
  it('stops when documentation-only rounds keep finding new things', async () => {
    const { verificationDrifting } = await import('@shared/verification')
    expect(verificationDrifting(fail, [true, true, true, true])?.sort()).toEqual(['design', 'performance', 'ui'])
  })
  it('does not stop when code changed in the window, a round passed, or there are too few rounds', async () => {
    const { verificationDrifting } = await import('@shared/verification')
    expect(verificationDrifting(fail, [true, true, false, true])).toBeUndefined()
    expect(verificationDrifting([['ui'], [], ['ui'], ['ui']], [true, true, true, true])).toBeUndefined()
    expect(verificationDrifting(fail.slice(0, 3), [true, true, true])).toBeUndefined()
  })
})
