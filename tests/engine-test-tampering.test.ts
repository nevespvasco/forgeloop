import { describe, expect, it } from 'vitest'
import type { Run, Step } from '../src/shared/domain'
import { executeRun, type EngineHost } from '../src/core/engine/engine'
import { AppRunConfigSchema } from '../src/shared/domain'
import type { WebHandle } from '../src/core/app-run/types'
import { tempDir } from './helpers'
import { factory, host, run, scripted, step } from './engine-helpers'

const go = (r: Run, h: EngineHost) => executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1 })
const pass = '```verification\n{"category":"baseline","verdict":"pass","findings":[]}\n```'
const suite = (id: string, verifies: Step['verifies'], prompt: string): Step => ({ ...step({ id, prompt }), verifies })
const verifyLoop = (body: Step[], max: number): Step => ({ ...step({ id: 'verify', prompt: '' }), kind: 'loop', maxIterations: max, stopWhenVerified: true, steps: body })

const skipped = 'diff --git a/tests/a.test.ts b/tests/a.test.ts\n--- a/tests/a.test.ts\n+++ b/tests/a.test.ts\n@@ -1,3 +1,3 @@\n-  it(\'a\', () => {\n+  it.skip(\'a\', () => {\n'

describe('tests weakened by a change (ADR-0160)', () => {
  const setup = () => {
    const provider = scripted(() => pass)
    const f = factory([verifyLoop([suite('base', 'baseline', 'checks last:{{steps.base.output}}')], 2)])
    return { provider, f }
  }

  it('fails the round although the checks passed, and tells the next round what it found', async () => {
    const { provider, f } = setup()
    const r = run(f, 'task')
    await go(r, host(provider, { buildDiff: async () => skipped }).h)
    expect(r.status).toBe('failed')
    expect(provider.requests).toHaveLength(2)
    expect(provider.requests[1]?.prompt).toContain('Findings about the tests in this change')
    expect(provider.requests[1]?.prompt).toContain('tests/a.test.ts')
  })

  it('lets a clean diff pass', async () => {
    const { provider, f } = setup()
    const r = run(f, 'task')
    await go(r, host(provider, { buildDiff: async () => 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n' }).h)
    expect(r.status).toBe('succeeded')
    expect(provider.requests).toHaveLength(1)
  })

  it('lets a task that carries the label remove tests', async () => {
    const { provider, f } = setup()
    const r = run(f, 'Remove the old sort. Labels: autopilot:allow-test-removal')
    await go(r, host(provider, { buildDiff: async () => skipped }).h)
    expect(r.status).toBe('succeeded')
  })
})

describe('criteria the task lists (ADR-0161)', () => {
  const note = '## Critérios de aceitação\n- Um filme marcado.\n- Série parcial só pede o que falta.\n'
  const block = (criteria?: unknown) => '```verification\n' + JSON.stringify({ category: 'acceptance', verdict: 'pass', findings: [], ...(criteria ? { criteria } : {}) }) + '\n```'
  const factoryOf = () => factory([verifyLoop([suite('base', 'baseline', 'checks'), suite('acceptance', 'acceptance', 'cover last:{{steps.acceptance.output}}')], 2)])
  const answer = (cover: (n: number) => string) => scripted((req) => (req.prompt.startsWith('checks') ? pass : cover(req.prompt.includes('"partial"') ? 2 : 1)))

  it('fails a passing review that leaves a criterion partly done, and the next round answers it', async () => {
    let round = 0
    const provider = scripted((req) => {
      if (req.prompt.startsWith('checks')) return pass
      round++
      return block([{ n: 1, status: 'met', evidence: 'a.ts' }, { n: 2, status: round === 1 ? 'partial' : 'met', evidence: 'b.ts' }])
    })
    const r = run(factoryOf(), note)
    await go(r, host(provider).h)
    expect(round).toBe(2)
    expect(r.status).toBe('succeeded')
    expect(provider.requests.filter((q) => q.prompt.startsWith('cover'))[1]?.prompt).toContain('partial')
  })

  it('does not accept a review that does not answer the criteria', async () => {
    const provider = answer(() => block())
    const r = run(factoryOf(), note)
    await go(r, host(provider).h)
    expect(r.status).toBe('failed')
  })

  it('does not ask anything of a task that lists no criteria', async () => {
    const provider = answer(() => block())
    const r = run(factoryOf(), 'Just do the thing')
    await go(r, host(provider).h)
    expect(r.status).toBe('succeeded')
  })
})

describe('a layer that changed needs a test (ADR-0163)', () => {
  const body = () => factory([verifyLoop([suite('base', 'baseline', 'checks last:{{steps.base.output}}')], 2)])
  const noTests = async () => ['server/api.ts']
  it('fails an autopilot run that changed code and no test of that part', async () => {
    const provider = scripted(() => pass)
    const r = { ...run(body(), 'task'), trigger: 'autopilot' as const }
    await go(r, host(provider, { changedPaths: noTests }).h)
    expect(r.status).toBe('failed')
    expect(provider.requests[1]?.prompt).toContain('`server/`')
  })
  it('lets the same change pass when a test of it came with it, or the task says none is needed', async () => {
    const withTest = scripted(() => pass)
    const a = { ...run(body(), 'task'), trigger: 'autopilot' as const }
    await go(a, host(withTest, { changedPaths: async () => ['server/api.ts', 'server/api.test.ts'] }).h)
    expect(a.status).toBe('succeeded')
    const labelled = scripted(() => pass)
    const b = { ...run(body(), 'Rename a field. Labels: autopilot:no-tests'), trigger: 'autopilot' as const }
    await go(b, host(labelled, { changedPaths: noTests }).h)
    expect(b.status).toBe('succeeded')
  })
  it('is not asked of a factory that is not the autopilot’s', async () => {
    const r = run(body(), 'task')
    await go(r, host(scripted(() => pass), { changedPaths: noTests }).h)
    expect(r.status).toBe('succeeded')
  })
})

describe('pages of the plan are captured too (ADR-0168)', () => {
  const plan = '```build-plan\n{"e2eSpecs":[],"decisions":[],"routes":["/movies","/movies/1","//evil.test","/a/../b"]}\n```'
  const ui = (): Step => ({ ...step({ id: 'ui-run', prompt: '', kind: 'device' } as never), kind: 'device', gate: 'none', app: AppRunConfigSchema.parse({ web: { command: 'npm run dev', url: 'http://localhost:5173/', keep: 'run', open: false, screenshot: true } }) } as never)
  const handle = (): WebHandle => ({ url: 'http://localhost:5173/', reused: false, startMs: 1, readyMs: 1, keep: 'run', release: async () => undefined })
  it('takes the app’s first page and then each safe route of the plan, on the same address', async () => {
    const seen: string[] = []
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])
    const { h } = host(scripted(() => plan), { web: { start: async () => handle(), capture: async (url: string) => (seen.push(url), png) }, screenshots: { save: async () => undefined, read: async () => null } } as never)
    const project = { context: { projectPath: await tempDir('aif-routes-'), include: [], exclude: [], maxBytes: 60_000, includeTree: true }, trustCommands: true }
    const r = run(factory([step({ id: 'plan', prompt: 'plan' }), ui()], project), 'task')
    await go(r, h)
    expect(seen).toEqual(['http://localhost:5173/', 'http://localhost:5173/movies', 'http://localhost:5173/movies/1'])
  })
})
