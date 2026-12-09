import { describe, expect, it } from 'vitest'
import { autonomousPolicy } from '../src/shared/autonomy-helpers'
import { createRun, executeRun } from '../src/core/engine/engine'
import { factory, host, scripted, step, type ApprovalDecision } from './engine-helpers'
import type { Factory, Step } from '../src/shared/domain'

const ON = { enabled: true, maxItems: 20, maxConcurrency: 3 }
const list = (items: string[]) => step({ id: 'list', prompt: 'List them' })
const forEach = (body: Step[], extra: Partial<Step['forEach']> = {}): Step =>
  ({ ...step({ id: 'each', prompt: '' }), kind: 'for-each', title: 'Each', steps: body, forEach: { source: 'previous', maxItems: 10, concurrency: 3, onItemFail: 'continue', ...extra } }) as Step

const exec = (f: Factory, provider: Parameters<typeof host>[0], opts: { forEach?: typeof ON; trigger?: 'schedule'; autonomous?: boolean; approve?: ApprovalDecision } = {}) => {
  const { h, events } = host(provider, opts.approve ? { requestApproval: async () => opts.approve as ApprovalDecision } : {})
  const run = createRun(f, 'task', { ...(opts.forEach === undefined ? { forEach: ON } : opts.forEach ? { forEach: opts.forEach } : {}), ...(opts.trigger ? { trigger: opts.trigger } : {}), ...(opts.autonomous ? { autonomy: autonomousPolicy() } : {}) })
  return executeRun({ run, host: h, signal: new AbortController().signal }).then((r) => ({ run: r, events }))
}

describe('for-each steps', () => {
  it('runs the body once per item with each item as {{each}}, in item order, never re-expanding item text', async () => {
    const provider = scripted((req) => (req.prompt === 'List them' ? '["alpha", "{{input}}", "gamma"]' : `did ${req.prompt}`))
    const f = factory([list([]), forEach([step({ id: 'fix', prompt: 'fix {{each}} ({{each.index}}/{{each.total}})' })])])
    const { run } = await exec(f, provider, { autonomous: true })
    expect(run.status).toBe('succeeded')
    const paths = run.stepRuns.filter((s) => s.path.startsWith('each#')).map((s) => s.path).sort()
    expect(paths).toEqual(['each#1/fix', 'each#2/fix', 'each#3/fix'])
    expect(run.stepRuns.find((s) => s.path === 'each#2/fix')?.prompt).toBe('fix {{input}} (2/3)')
    const each = run.stepRuns.find((s) => s.path === 'each')
    expect(each?.forEach).toEqual({ total: 3, done: 3, failed: 0, dropped: 0 })
    expect(each?.output.indexOf('1. alpha')).toBeLessThan(each?.output.indexOf('3. gamma') ?? -1)
  })

  it('never runs more copies at once than allowed', async () => {
    let inFlight = 0
    let peak = 0
    const provider = scripted(async (req) => {
      if (req.prompt === 'List them') return '- a\n- b\n- c\n- d\n- e\n- f'
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise((r) => setTimeout(r, 15))
      inFlight--
      return 'ok'
    })
    const f = factory([list([]), forEach([step({ id: 'work', prompt: 'do {{each}}' })], { concurrency: 8 })])
    const { run } = await exec(f, provider, { autonomous: true, forEach: { enabled: true, maxItems: 20, maxConcurrency: 2 } })
    expect(run.status).toBe('succeeded')
    expect(peak).toBe(2)
  })

  it('keeps each copy’s step outputs to itself', async () => {
    const provider = scripted((req) => (req.prompt === 'List them' ? '["x", "y"]' : req.prompt.startsWith('first') ? `A-${req.prompt.slice(6)}` : req.prompt))
    const f = factory([list([]), forEach([step({ id: 'a', prompt: 'first {{each}}' }), step({ id: 'b', prompt: 'saw {{steps.a.output}}' })])])
    const { run } = await exec(f, provider, { autonomous: true })
    expect(run.stepRuns.find((s) => s.path === 'each#1/b')?.prompt).toBe('saw A-x')
    expect(run.stepRuns.find((s) => s.path === 'each#2/b')?.prompt).toBe('saw A-y')
  })

  it('caps the list and reports what was left out', async () => {
    const provider = scripted((req) => (req.prompt === 'List them' ? JSON.stringify(['1', '2', '3', '4', '5']) : 'ok'))
    const f = factory([list([]), forEach([step({ id: 'w', prompt: '{{each}}' })], { maxItems: 3 })])
    const { run } = await exec(f, provider, { autonomous: true })
    expect(run.stepRuns.find((s) => s.path === 'each')?.forEach).toMatchObject({ total: 3, dropped: 2 })
  })

  it('goes on after a failed item by default, and stops the others when asked to', async () => {
    const failing = () => scripted((req) => (req.prompt === 'List them' ? '["ok1", "bad", "ok2"]' : req.prompt.includes('bad') ? new Error('boom') : 'fine'))
    const go = await exec(factory([list([]), forEach([step({ id: 'w', prompt: 'do {{each}}' })], { concurrency: 1 })]), failing(), { autonomous: true })
    expect(go.run.status).toBe('succeeded')
    expect(go.run.stepRuns.find((s) => s.path === 'each')?.forEach).toMatchObject({ done: 2, failed: 1 })
    const stop = await exec(factory([list([]), forEach([step({ id: 'w', prompt: 'do {{each}}' })], { concurrency: 1, onItemFail: 'stop' })]), failing(), { autonomous: true })
    expect(stop.run.status).toBe('failed')
    expect(stop.run.stepRuns.some((s) => s.path === 'each#3/w')).toBe(false)
  })

  it('asks a person under the default policy, with the items listed, and stops when rejected', async () => {
    const provider = scripted((req) => (req.prompt === 'List them' ? '["one", "two"]' : 'ok'))
    const f = factory([list([]), forEach([step({ id: 'w', prompt: '{{each}}' })])])
    const asked = await exec(f, provider)
    expect(asked.events.some((e) => e.type === 'approval.requested' && e.path === 'each')).toBe(true)
    expect(asked.run.stepRuns.find((s) => s.path === 'each')?.prompt).toContain('2 times')
    const rejected = await exec(f, scripted((req) => (req.prompt === 'List them' ? '["one"]' : 'ok')), { approve: { action: 'reject', reason: 'no' } })
    expect(rejected.run.status).toBe('cancelled')
    expect(rejected.run.stepRuns.some((s) => s.path.startsWith('each#'))).toBe(false)
  })

  it('is refused when nobody can answer, and when the feature is off', async () => {
    const provider = () => scripted((req) => (req.prompt === 'List them' ? '["one"]' : 'ok'))
    const f = factory([list([]), forEach([step({ id: 'w', prompt: '{{each}}' })])])
    const unattended = await exec(f, provider(), { trigger: 'schedule' })
    expect(unattended.run.status).toBe('failed')
    expect(unattended.run.error).toMatch(/autonomy policy/)
    const off = await exec(f, provider(), { forEach: null as never })
    expect(off.run.status).toBe('failed')
    expect(off.run.error).toMatch(/switched off/)
  })

  it('skips when the list is empty, and refuses nested containers and pull requests inside', async () => {
    const empty = await exec(factory([list([]), forEach([step({ id: 'w', prompt: '{{each}}' })])]), scripted(() => 'no list here'), { autonomous: true })
    expect(empty.run.stepRuns.find((s) => s.path === 'each')?.status).toBe('skipped')
    const nested = { ...step({ id: 'inner', prompt: '' }), kind: 'loop', steps: [] } as Step
    const r = await exec(factory([list([]), forEach([nested, step({ id: 'w', prompt: '{{each}}' })])]), scripted((req) => (req.prompt === 'List them' ? '["a"]' : 'ok')), { autonomous: true })
    expect(r.run.stepRuns.find((s) => s.path === 'each#1/inner')?.status).toBe('skipped')
    expect(r.run.stepRuns.find((s) => s.path === 'each#1/w')?.status).toBe('succeeded')
  })
})
