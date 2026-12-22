import { describe, expect, it } from 'vitest'
import type { Run, Step } from '../src/shared/domain'
import { executeRun, type EngineHost } from '../src/core/engine/engine'
import { heldForPerson } from '../src/core/integrations/pull-request'
import { VERIFICATION_ERROR_PREFIX } from '../src/shared/autopilot-helpers'
import { factory, host, run, scripted, step } from './engine-helpers'

type V = 'pass' | 'fail'
const block = (category: string, verdict: V, extra: object = {}) => `\`\`\`verification\n${JSON.stringify({ category, verdict, findings: verdict === 'fail' ? [`${category} finding`] : [], ...extra })}\n\`\`\``
const criteria = (...status: string[]) => ({ criteria: status.map((s, i) => ({ n: i + 1, status: s, evidence: 'src/a.ts' })) })
const TASK = 'Show the badge.\n\n## Acceptance criteria\n\n- The badge is shown\n- The badge has a label\n'

interface Options {
  trigger?: Run['trigger']
  task?: string
  /** Answers by call, the last one repeats. Round 1 fails `api`, so the task coverage is only remembered in round 2 and asked in round 3. */
  acceptance?: V[]
  /** The second criterion's status, by call. */
  second?: string[]
  api?: V[]
  security?: V[]
  base?: V[]
  ui?: V[]
  uiExit?: number[]
  /** What the changed files hold, given how many fixes ran. */
  files?: (fixes: number) => Record<string, string | null>
  /** The step after the loop fails the first time it runs. */
  afterFails?: boolean
}

async function play(o: Options = {}) {
  const calls: Record<string, number> = {}
  const nth = <T>(id: string, list: T[]): T => list[Math.min((calls[id] = (calls[id] ?? 0) + 1), list.length) - 1] as T
  const provider = scripted((q) => {
    if (q.prompt === 'fix') return nth('fix', ['fixed'])
    if (q.prompt === 'after') return nth('after', o.afterFails ? [new Error('the push was rejected'), 'opened'] : ['opened'])
    if (q.prompt === 'review acceptance') return block('acceptance', nth('acceptance', o.acceptance ?? ['pass', 'fail']), criteria('met', nth('second', o.second ?? ['met'])))
    if (q.prompt === 'review api') return block('api', nth('api', o.api ?? ['fail', 'pass']))
    if (q.prompt === 'review security') return block('security', nth('security', o.security ?? ['pass']))
    if (q.prompt === 'review ui') return block('ui', nth('ui', o.ui ?? ['pass']))
    return block('baseline', nth('base', o.base ?? ['pass']))
  })
  const review = (id: string, verifies: Step['verifies']): Step => ({ ...step({ id, prompt: `review ${id}` }), verifies })
  const body: Step[] = [
    { ...step({ id: 'fixes', prompt: 'fix' }), kind: 'refine' },
    review('base', 'baseline'), review('acceptance', 'acceptance'), review('api', 'api'), review('security', 'security'),
    ...(o.ui ? [review('ui', 'ui')] : []),
    ...(o.uiExit ? [{ ...step({ id: 'ui-tests', prompt: '' }), kind: 'command' as const, command: 'npm run ui', allowFailure: true, verifies: 'ui' as const }] : [])
  ]
  const loop: Step = { ...step({ id: 'verify', prompt: '' }), kind: 'loop', maxIterations: 2, stopWhenVerified: true, steps: body }
  const r = run(factory([loop, step({ id: 'after', prompt: 'after' })], { trustCommands: true, context: { projectPath: '/tmp/project' } as never }), o.task ?? TASK)
  r.trigger = o.trigger ?? 'autopilot'
  r.verification = { categories: ['baseline', 'acceptance', 'api', 'security', ...(o.ui || o.uiExit ? ['ui' as const] : [])], sources: {} }
  const extra: Partial<EngineHost> = {
    changeStamps: async () => (o.files ?? (() => ({ 'src/a.ts': 'a' })))(calls.fix ?? 0),
    runCommand: async () => ({ exitCode: nth('ui-tests', o.uiExit ?? [0]), output: 'out', timedOut: false })
  }
  const { h, events } = host(provider, extra)
  const done = await executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1 })
  /** What pressing Resume does: a new run that starts from what the first one left. */
  const resume = async () => {
    const next = run(done.factory, r.input)
    next.trigger = r.trigger
    next.verification = done.verification
    return executeRun({ run: next, host: h, signal: new AbortController().signal, retryDelayMs: 1, seed: done.stepRuns })
  }
  return { done, events, calls, resume, end: done.stepRuns.find((s) => s.path === 'verify')?.loopEnd }
}

describe('a run that would block after everything had passed goes on to a pull request held for a person (ADR-0176)', () => {
  it('ends the loop as held, only after the late fix round, and keeps the failure in the record', async () => {
    const { done, end, events } = await play()
    expect(done.error).toBeUndefined()
    expect(done.status).toBe('succeeded')
    // Round 2 passed, round 3 confirmed and disagreed, round 4 is the late fix round (ADR-0175).
    expect(end).toEqual({ reason: 'held', iterations: 4, held: [{ category: 'acceptance', findings: ['acceptance finding'] }] })
    expect(heldForPerson(done)).toEqual(end?.held)
    expect(done.stepRuns.find((s) => s.path === 'after')?.status).toBe('succeeded')
    expect(events.filter((e) => e.type === 'verification.round').at(-1)).toMatchObject({ round: 4, results: expect.arrayContaining([expect.objectContaining({ category: 'acceptance', verdict: 'fail' })]) })
  })

  it('stays held when the step after the loop fails and the run is resumed', async () => {
    const { done, calls, resume } = await play({ afterFails: true })
    expect(done.status).toBe('failed')
    const reviews = calls.acceptance
    const second = await resume()
    expect(second.status).toBe('succeeded')
    expect(calls.acceptance).toBe(reviews)
    expect(heldForPerson(second)).toEqual([{ category: 'acceptance', findings: ['acceptance finding'] }])
  })

  it('says which reviews did not read the change after the last fix', async () => {
    // Every fix edits a source file, and the contract review looks at routes: it passed in round 3, before the late fix.
    const { done, end } = await play({ files: (fixes) => ({ 'src/routes/a.ts': String(fixes) }) })
    expect(done.status).toBe('succeeded')
    expect(end?.held).toContainEqual({ category: 'api', findings: ['It did not read the change again after the last fix.'] })
  })

  it.each<[string, Options]>([
    ['a person started it', { trigger: 'manual' }],
    ['a criterion is only partly done', { second: ['met', 'partial'] }],
    ['the task lists no criteria to hold the coverage to', { task: 'Show the badge.' }],
    ['the project checks fail', { acceptance: ['pass'], base: ['pass', 'pass', 'fail'] }],
    ['the security review fails', { acceptance: ['pass', 'fail', 'fail'], security: ['pass', 'fail'], files: (fixes) => ({ 'src/auth/token.ts': String(fixes) }) }],
    ['the security review has not read the last fix', { files: (fixes) => ({ 'src/auth/token.ts': String(fixes) }) }],
    ['nobody can say what the files hold', { files: () => { throw new Error('no git') } }],
    ['no round had passed', { acceptance: ['pass'], api: ['fail'] }],
    ['a command fails next to a review of the same category', { acceptance: ['pass'], ui: ['pass', 'fail'], uiExit: [0, 1], files: (fixes) => ({ 'src/renderer/App.tsx': String(fixes) }) }]
  ])('blocks as before when %s', async (_name, options) => {
    const { done, end } = await play(options)
    expect(done.status).toBe('failed')
    expect(done.error).toContain(VERIFICATION_ERROR_PREFIX)
    expect(end).toBeUndefined()
    expect(done.stepRuns.some((s) => s.path === 'after' && s.status === 'succeeded')).toBe(false)
  })
})
