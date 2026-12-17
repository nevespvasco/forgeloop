import { describe, expect, it } from 'vitest'
import { executeRun } from '../src/core/engine/engine'
import { BASE_CHECK_RULE, MAX_BASE_CHECK_PATHS, WRONG_BASE_ERROR, parseBaseCheck, plausibleBranchName, readsBase } from '../src/shared/base-check'
import { factory, host, run, scripted, step } from './engine-helpers'

const block = (value: unknown): string => `The code is elsewhere.\n\n\`\`\`base-check\n${typeof value === 'string' ? value : JSON.stringify(value)}\n\`\`\``
const signal = () => new AbortController().signal

describe('the base-check block (ADR-0138)', () => {
  it('reads the branch and the missing paths', () => {
    expect(parseBaseCheck(block({ branch: 'feature/coolify-deploy', missing: ['web/src/pages/HomePage.tsx', './web/src/Icon.tsx'] }))).toEqual({
      branch: 'feature/coolify-deploy',
      missing: ['web/src/pages/HomePage.tsx', 'web/src/Icon.tsx']
    })
  })

  it('tells the model that another attempt at the same task is not a wrong base (ADR-0141)', () => {
    expect(BASE_CHECK_RULE).toContain('already does this task itself')
    expect(BASE_CHECK_RULE).toContain('never name it and never copy from it')
  })

  it('names the branch without its remote', () => {
    expect(parseBaseCheck(block({ branch: 'origin/feature/x', missing: ['a.ts'] }))?.branch).toBe('feature/x')
    expect(parseBaseCheck(block({ branch: 'refs/remotes/upstream/feature/x', missing: ['a.ts'] }))?.branch).toBe('feature/x')
  })

  it('refuses branches that are options, ranges or not branches at all', () => {
    for (const branch of ['--upload-pack=evil', 'HEAD', 'main..develop', 'a b', 'x@{1}', 'feature/', '/abs', 'x.lock', '', 'a'.repeat(201), 'naïve'])
      expect(parseBaseCheck(block({ branch, missing: ['a.ts'] })), branch).toBeUndefined()
    expect(plausibleBranchName('feature/coolify-deploy')).toBe(true)
  })

  it('drops unsafe paths, and a report with none left', () => {
    expect(parseBaseCheck(block({ branch: 'feature/x', missing: ['../etc/passwd', '/abs', 'C:/x', 'ok.ts', 'ok.ts', 7] }))?.missing).toEqual(['ok.ts'])
    expect(parseBaseCheck(block({ branch: 'feature/x', missing: ['../up'] }))).toBeUndefined()
    expect(parseBaseCheck(block({ branch: 'feature/x' }))).toBeUndefined()
  })

  it('caps the paths and removes control characters', () => {
    const many = Array.from({ length: 50 }, (_, i) => `f${i}.ts`)
    expect(parseBaseCheck(block({ branch: 'feature/x', missing: many }))?.missing).toHaveLength(MAX_BASE_CHECK_PATHS)
    expect(parseBaseCheck(block({ branch: 'feature/x\u0007', missing: ['a\u0000.ts'] }))).toEqual({ branch: 'feature/x', missing: ['a.ts'] })
  })

  it('ignores text that is not a well-formed block, and takes the last good one', () => {
    expect(parseBaseCheck('no block here')).toBeUndefined()
    expect(parseBaseCheck(block('{not json'))).toBeUndefined()
    expect(parseBaseCheck(block(['feature/x']))).toBeUndefined()
    const two = `${block({ branch: 'feature/a', missing: ['a.ts'] })}\n\n${block('{bad')}`
    expect(parseBaseCheck(two)?.branch).toBe('feature/a')
  })

  it('applies only to a flagged step of an Autopilot run, in its first pass', () => {
    expect(readsBase({ reportsBase: true }, 'autopilot', undefined)).toBe(true)
    expect(readsBase({ reportsBase: true }, 'autopilot', 1)).toBe(true)
    expect(readsBase({ reportsBase: true }, 'autopilot', 2)).toBe(false)
    expect(readsBase({ reportsBase: true }, 'manual', undefined)).toBe(false)
    expect(readsBase({}, 'autopilot', undefined)).toBe(false)
  })
})

describe('the engine stops on a reported wrong base (ADR-0138)', () => {
  const answer = block({ branch: 'feature/x', missing: ['src/Home.tsx'] })

  it('stops an Autopilot run before the next step, and keeps the report on the step', async () => {
    const provider = scripted(() => answer)
    const r = run(factory([step({ id: 'implement', prompt: 'do it', reportsBase: true }), step({ id: 'next', prompt: 'next' })]))
    r.trigger = 'autopilot'
    const { h } = host(provider)
    await executeRun({ run: r, host: h, signal: signal() })
    expect(r.status).toBe('failed')
    expect(r.error).toBe(WRONG_BASE_ERROR)
    expect(provider.requests).toHaveLength(1)
    expect(provider.requests[0]?.system).toContain(BASE_CHECK_RULE)
    expect(r.stepRuns[0]).toMatchObject({ status: 'failed', baseReport: { branch: 'feature/x', missing: ['src/Home.tsx'] } })
  })

  it('never stops an attended run, even with the flag', async () => {
    const provider = scripted(() => answer)
    const r = run(factory([step({ id: 'implement', prompt: 'do it', reportsBase: true }), step({ id: 'next', prompt: 'next' })]))
    const { h } = host(provider)
    await executeRun({ run: r, host: h, signal: signal() })
    expect(r.status).toBe('succeeded')
    expect(provider.requests[0]?.system ?? '').not.toContain(BASE_CHECK_RULE)
    expect(r.stepRuns[0]?.baseReport).toBeUndefined()
  })

  it('goes on when the code is there (no block)', async () => {
    const provider = scripted(() => 'Implemented.')
    const r = run(factory([step({ id: 'implement', prompt: 'do it', reportsBase: true })]))
    r.trigger = 'autopilot'
    const { h } = host(provider)
    await executeRun({ run: r, host: h, signal: signal() })
    expect(r.status).toBe('succeeded')
  })

  it('reads a report only in the first pass of a loop', async () => {
    const provider = scripted((_req, n) => (n === 1 ? 'built slice 1' : answer))
    const body = step({ id: 'slice', prompt: 'slice', reportsBase: true })
    const r = run(factory([step({ id: 'build', prompt: '', kind: 'loop', maxIterations: 2, steps: [body] })]))
    r.trigger = 'autopilot'
    const { h } = host(provider)
    await executeRun({ run: r, host: h, signal: signal() })
    expect(r.status).toBe('succeeded')
    expect(provider.requests).toHaveLength(2)
    expect(provider.requests[1]?.system ?? '').not.toContain(BASE_CHECK_RULE)
  })
})
