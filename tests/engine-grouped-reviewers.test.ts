import { describe, expect, it } from 'vitest'
import type { Step } from '../src/shared/domain'
import { executeRun } from '../src/core/engine/engine'
import { factory, host, run, scripted, step, type GenerateRequest } from './engine-helpers'

const suite = (id: string, verifies: Step['verifies'], extra: Partial<Step> = {}): Step => ({ ...step({ id, prompt: `review ${id}` }), kind: 'review', verifies, ...extra })
const verdict = (category: string, v: 'pass' | 'fail') => `\`\`\`verification\n${JSON.stringify({ category, verdict: v, findings: v === 'fail' ? ['fix it'] : [] })}\n\`\`\``
const plan = '```verification-plan\n["acceptance","review","security"]\n```'
const group = (children: Step[], staggerSec?: number): Step => ({ ...step({ id: 'reviewers', prompt: '' }), kind: 'parallel', steps: children, ...(staggerSec ? { staggerSec } : {}) })
const factoryOf = (children: Step[], staggerSec?: number) =>
  factory([
    { ...step({ id: 'classify', prompt: 'classify' }), classifies: true },
    { ...step({ id: 'verify', prompt: '' }), kind: 'loop', maxIterations: 3, stopWhenVerified: true, steps: [suite('baseline', 'baseline'), suite('acceptance', 'acceptance'), group(children, staggerSec)] }
  ])
const reviewers = [suite('review', 'review'), suite('security', 'security')]
const answerer = (answers: (id: string, call: number) => string | Error) => {
  const calls = new Map<string, number>()
  return (req: GenerateRequest): string | Error => {
    if (req.prompt.startsWith('classify')) return plan
    const id = /review (\w+)/.exec(req.prompt)?.[1] ?? ''
    const n = (calls.get(id) ?? 0) + 1
    calls.set(id, n)
    return answers(id, n)
  }
}
const go = async (provider: ReturnType<typeof scripted>, f = factoryOf(reviewers), extra = {}) => {
  const { h, events } = host(provider, extra)
  const r = await executeRun({ run: run(f, 'task'), host: h, signal: new AbortController().signal })
  return { r, events }
}

describe('reviewers in a parallel group inside a verified loop', () => {
  it('runs the code review in the first round once the task coverage passed', async () => {
    const { r } = await go(scripted(answerer((id) => verdict(id, 'pass'))))
    expect(r.status).toBe('succeeded')
    expect(r.stepRuns.find((s) => s.path === 'verify#1/reviewers/review')?.status).toBe('succeeded')
    expect(r.stepRuns.some((s) => s.path.startsWith('verify#2/'))).toBe(false)
  })

  it('lets the other reviewers finish when one fails the change, and reruns only the failed one', async () => {
    const { r } = await go(scripted(answerer((id, n) => verdict(id, id === 'security' && n === 1 ? 'fail' : 'pass'))))
    expect(r.status).toBe('succeeded')
    expect(r.stepRuns.find((s) => s.path === 'verify#1/reviewers/review')?.status).toBe('succeeded')
    expect(r.stepRuns.find((s) => s.path === 'verify#2/reviewers/security')?.status).toBe('succeeded')
    expect(r.stepRuns.find((s) => s.path === 'verify#2/reviewers/review')?.status).toBe('skipped')
  })

  it('holds the code review back while the task coverage fails', async () => {
    const { r } = await go(scripted(answerer((id, n) => verdict(id, id === 'acceptance' && n === 1 ? 'fail' : 'pass'))))
    expect(r.stepRuns.find((s) => s.path === 'verify#1/reviewers/review')?.status).toBe('skipped')
    expect(r.stepRuns.find((s) => s.path === 'verify#2/reviewers/review')?.status).toBe('succeeded')
  })

  it('fails the run when a reviewer crashes, as one after the other did', async () => {
    const { r } = await go(scripted(answerer((id) => (id === 'security' ? new Error('crashed') : verdict(id, 'pass')))))
    expect(r.status).toBe('failed')
    expect(r.error).toContain('crashed')
  })

  it('puts protected files back one reviewer at a time', async () => {
    let inside = 0
    let most = 0
    await go(scripted(answerer((id) => verdict(id, 'pass'))), factoryOf(reviewers), {
      guardChanges: async () => {
        most = Math.max(most, ++inside)
        await new Promise((done) => setTimeout(done, 5))
        inside--
        return []
      }
    })
    expect(most).toBe(1)
  })
})

describe('a staggered parallel group', () => {
  const timed = async (children: Step[], staggerSec?: number) => {
    const started = new Map<string, number>()
    const finished = new Map<string, number>()
    const answer = answerer((id) => verdict(id, 'pass'))
    const provider = scripted(async (req) => {
      const id = /review (\w+)/.exec(req.prompt)?.[1] ?? 'classify'
      started.set(id, Date.now())
      await new Promise((done) => setTimeout(done, 40))
      finished.set(id, Date.now())
      return answer(req)
    })
    await go(provider, factoryOf(children, staggerSec))
    return { started, finished }
  }

  it('starts the first reviewer of each tier ahead of the others of that tier', async () => {
    const children = [suite('review', 'review', { tier: 'balanced' }), suite('security', 'security', { tier: 'balanced' }), suite('ui', 'ui', { tier: 'fast' })]
    const f = factoryOf(children, 1)
    expect((f.steps[1]?.steps?.[2] as Step).staggerSec).toBe(1)
    const { started, finished } = await timed([...children], 1)
    // `security` waits for the delay or for `review` to finish, whichever comes first; the leader of another tier does not wait.
    expect(started.get('security') as number).toBeGreaterThanOrEqual(finished.get('review') as number)
  })

  it('lets the next reviewer of the tier lead when the first one is skipped', async () => {
    const children = [suite('ui', 'ui', { tier: 'balanced', disabled: true }), suite('review', 'review', { tier: 'balanced' }), suite('security', 'security', { tier: 'balanced' })]
    const { started, finished } = await timed(children, 1)
    expect(started.get('security') as number).toBeGreaterThanOrEqual(finished.get('review') as number)
  })

  it('starts them all at once without the field', async () => {
    const { started, finished } = await timed(reviewers)
    expect(started.get('security') as number).toBeLessThan(finished.get('review') as number)
  })

  it('stops a reviewer still waiting its turn when the run is cancelled', async () => {
    const controller = new AbortController()
    const provider = scripted((req) => {
      if (req.prompt.startsWith('classify')) return plan
      if (req.prompt.includes('review review')) controller.abort()
      return verdict('acceptance', 'pass')
    })
    const { h } = host(provider)
    const r = await executeRun({ run: run(factoryOf(reviewers, 30), 'task'), host: h, signal: controller.signal })
    expect(r.status).toBe('cancelled')
    expect(provider.requests.some((q) => q.prompt.includes('review security'))).toBe(false)
  })
})
