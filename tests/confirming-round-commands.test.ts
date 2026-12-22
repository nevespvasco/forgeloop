import { describe, expect, it } from 'vitest'
import type { Run, RunEvent, Step } from '../src/shared/domain'
import { executeRun, type EngineHost } from '../src/core/engine/engine'
import { changedSpecsRun, checksTheAppRan } from '../src/core/integrations/pull-request'
import { BASE_CHECKS_ID } from '../src/shared/base-checks'
import { CHANGED_SPECS_ID } from '../src/shared/changed-specs'
import { evidenceFrom } from '../src/editions/autopilot/shared/evidence'
import { factory, host, run, scripted, step } from './engine-helpers'

const verdict = (category: string, v: 'pass' | 'fail') => `\`\`\`verification\n${JSON.stringify({ category, verdict: v, findings: v === 'fail' ? ['fix it'] : [] })}\n\`\`\``
const command = (id: string, text: string, extra: Partial<Step> = {}): Step => ({ ...step({ id, prompt: '' }), kind: 'command', command: text, allowFailure: true, verifies: 'baseline', ...extra })
const CHECKS = command('baseline', 'npm test')
const SPECS = command(CHANGED_SPECS_ID, 'npm run e2e --', { changedSpecs: true })

/**
 * Round 1 fails the security review and passes the rest; round 2 passes everything with the task coverage only remembered, so round 3 is
 * the one that confirms. `coverage` is what the task coverage answers each time it is asked.
 */
async function scenario(options: { files?: () => Record<string, string | null>; noStamps?: boolean; throws?: boolean; coverage?: ('pass' | 'fail')[]; checks?: Step[]; output?: string; before?: Step[]; max?: number; onCommand?: (line: string) => void; onReview?: () => void }) {
  let security = 0
  let coverage = 0
  const provider = scripted((q) => {
    if (q.prompt === 'fix') return 'fixed'
    options.onReview?.()
    return q.prompt === 'review sec' ? verdict('security', ++security === 1 ? 'fail' : 'pass') : verdict('acceptance', options.coverage?.[coverage++] ?? 'pass')
  })
  const lines: string[] = []
  const extra: Partial<EngineHost> = {
    changedSpecs: async () => ['e2e/a.spec.ts'],
    runCommand: async (text, request) => {
      const line = request.argv ? [request.argv.file, ...request.argv.args].join(' ') : text
      lines.push(line)
      options.onCommand?.(line)
      return { exitCode: 0, output: options.output ?? 'ok', timedOut: false }
    },
    ...(options.noStamps ? {} : { changeStamps: async () => { if (options.throws) throw new Error('no git'); return { ...(options.files?.() ?? { 'src/a.ts': 'same' }) } } })
  }
  const body: Step[] = [
    { ...step({ id: 'fixes', prompt: 'fix' }), kind: 'refine' },
    ...(options.checks ?? [CHECKS, SPECS]),
    { ...step({ id: 'acceptance', prompt: 'review acc' }), verifies: 'acceptance' },
    { ...step({ id: 'sec', prompt: 'review sec' }), verifies: 'security' }
  ]
  const loop: Step = { ...step({ id: 'verify', prompt: '' }), kind: 'loop', maxIterations: options.max ?? 4, stopWhenVerified: true, steps: body }
  const r: Run = run(factory([...(options.before ?? []), loop], { trustCommands: true, context: { projectPath: '/tmp/project' } as never }), 'task')
  r.verification = { categories: ['baseline', 'acceptance', 'security'], sources: {} }
  const { h, events } = host(provider, extra)
  const done = await executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1 })
  const statuses = (id: string) => done.stepRuns.filter((s) => s.path.startsWith('verify#') && s.stepId === id).map((s) => s.status)
  return { done, events, lines, statuses, count: (text: string) => lines.filter((l) => l.startsWith(text)).length }
}

describe('the confirming round does not run a command again on the files it already passed on (ADR-0172)', () => {
  it('skips the checks and the specs, counts them as a pass and still asks the task coverage', async () => {
    const { done, events, statuses, count } = await scenario({})
    expect(done.error).toBeUndefined()
    expect(done.status).toBe('succeeded')
    expect(statuses('baseline')).toEqual(['succeeded', 'succeeded', 'skipped'])
    expect(statuses(CHANGED_SPECS_ID)).toEqual(['succeeded', 'succeeded', 'skipped'])
    expect(statuses('acceptance')).toEqual(['succeeded', 'skipped', 'succeeded'])
    expect([count('npm test'), count('npm run e2e')]).toEqual([2, 2])
    expect(done.stepRuns.find((s) => s.path === 'verify#3/baseline')?.skipReason).toBe('Passed in round 2; no file changed since the command ran.')
    expect(events.filter((e) => e.type === 'verification.round').at(-1)).toMatchObject({ round: 3, results: expect.arrayContaining([expect.objectContaining({ category: 'baseline', verdict: 'pass' })]) })
  })

  it('runs a command again when a file changed after it started, even inside the same round', async () => {
    // Something after the checks (the guard, a reviewer) changes a file: the end of round 2 equals the start of round 3, the checks saw neither.
    let version = 0
    const { done, statuses } = await scenario({ files: () => ({ 'src/a.ts': String(version) }), onReview: () => version++ })
    expect(done.status).toBe('succeeded')
    expect(statuses('baseline')).toEqual(['succeeded', 'succeeded', 'succeeded'])
  })

  it('runs again only the command whose files changed since', async () => {
    let version = 0
    // The checks themselves leave a file behind: the specs ran after it, so only the checks saw something else.
    const { statuses } = await scenario({ files: () => ({ 'src/a.ts': String(Math.min(version, 2)) }), onCommand: (line) => { if (line === 'npm test') version++ } })
    expect(statuses('baseline')).toEqual(['succeeded', 'succeeded', 'succeeded'])
    expect(statuses(CHANGED_SPECS_ID)).toEqual(['succeeded', 'succeeded', 'skipped'])
  })

  it('runs them again when a file could not be read, or when nobody can say what the files hold', async () => {
    for (const options of [{ files: () => ({ 'src/a.ts': null }) }, { noStamps: true }, { throws: true }]) {
      const { done, statuses } = await scenario(options)
      expect(done.status).toBe('succeeded')
      expect(statuses('baseline')).toEqual(['succeeded', 'succeeded', 'succeeded'])
      expect(statuses(CHANGED_SPECS_ID)).toEqual(['succeeded', 'succeeded', 'succeeded'])
    }
  })

  it('runs them again in the round after a confirming round that failed', async () => {
    const { done, statuses } = await scenario({ coverage: ['pass', 'fail', 'pass'], max: 6 })
    expect(done.status).toBe('succeeded')
    expect(statuses('baseline').slice(0, 4)).toEqual(['succeeded', 'succeeded', 'skipped', 'succeeded'])
  })

  it('leaves a check a model does as it was', async () => {
    const { statuses } = await scenario({ checks: [CHECKS, { ...step({ id: 'model-check', prompt: 'review base' }), verifies: 'baseline', kind: 'custom' }] })
    expect(statuses('model-check')).not.toContain('skipped')
  })
})

describe('what a skipped command leaves for the pull request (ADR-0172)', () => {
  it('still lists the specs that ran and their result', async () => {
    const { done } = await scenario({})
    expect(changedSpecsRun(done)).toEqual(['Result: passed.', '`e2e/a.spec.ts`'])
  })

  it('keeps the checks that already failed on the base, in the evidence and in the list of checks', async () => {
    const measured = '::check test 0\n::check lint 1'
    const { done, events, statuses } = await scenario({ output: measured, checks: [CHECKS], before: [{ ...command(BASE_CHECKS_ID, 'npm test'), verifies: undefined }] })
    expect(statuses('baseline').at(-1)).toBe('skipped')
    const rounds = events.filter((e) => e.type === 'verification.round') as unknown as Extract<RunEvent, { type: 'verification.round' }>[]
    const warnings = rounds.map((r) => r.results.find((x) => x.category === 'baseline')?.warnings)
    expect(warnings[1]?.length).toBeGreaterThan(0)
    expect(warnings[2]).toEqual(warnings[1])
    expect(evidenceFrom(rounds, { sha: 'abc', at: 1, source: 'run' as never, paths: [] })?.warnings).toEqual(warnings[1])
    expect(checksTheAppRan(done).length).toBeGreaterThan(0)
  })
})
