import { describe, expect, it } from 'vitest'
import { createRun, executeRun } from '../src/core/engine/engine'
import { FOLLOW_UPS_RULE, followUpsOf } from '../src/shared/follow-ups'
import { factory, host, run, scripted, step, type ApprovalDecision, type EngineEvent } from './engine-helpers'

const fu = (...titles: string[]): string => `\`\`\`followups\n${JSON.stringify(titles.map((title) => ({ title, detail: `do ${title}` })))}\n\`\`\``
const signal = () => new AbortController().signal
const followUpEvents = (events: EngineEvent[]) => events.filter((e): e is Extract<EngineEvent, { type: 'step.follow-ups' }> => e.type === 'step.follow-ups')

describe('follow-ups the model proposes (ADR-0084)', () => {
  it('records them from the answer, keeps the block out of what comes next and asks nobody', async () => {
    const provider = scripted((_req, n) => (n === 1 ? `Fixed the bug.\n\n${fu('Add a test')}` : 'second'))
    const r = run(factory([step({ id: 'a', prompt: 'a', reportFollowUps: true }), step({ id: 'b', prompt: 'b: {{previous}}' })]))
    const asked: string[] = []
    const { h, events } = host(provider, { requestApproval: async (path): Promise<ApprovalDecision> => (asked.push(path), { action: 'approve' }) })
    await executeRun({ run: r, host: h, signal: signal() })

    expect(r.status).toBe('succeeded')
    expect(asked).toEqual([])
    expect(provider.requests[0]?.system).toContain(FOLLOW_UPS_RULE)
    expect(provider.requests[1]?.system ?? '').not.toContain(FOLLOW_UPS_RULE)
    expect(r.stepRuns[0]?.output).toBe('Fixed the bug.')
    expect(r.stepRuns[0]?.followUps).toEqual([{ id: 'fu1', title: 'Add a test', detail: 'do Add a test' }])
    expect(provider.requests[1]?.prompt).toBe('b: Fixed the bug.')
    const recorded = followUpEvents(events)
    expect(recorded).toHaveLength(1)
    expect(recorded[0]).toMatchObject({ path: 'a', items: [{ id: 'fu1', title: 'Add a test' }] })
    // The audit trail has them before the step's last snapshot.
    expect(events.findIndex((e) => e.type === 'step.follow-ups')).toBeLessThan(events.findIndex((e) => e.type === 'step.finished' && e.step.path === 'a'))
  })

  it('leaves a step that did not ask for them alone', async () => {
    const answer = `Done.\n\n${fu('Something else')}`
    const provider = scripted(() => answer)
    const r = run(factory([step({ id: 'a', prompt: 'a' })]))
    const { h, events } = host(provider)
    await executeRun({ run: r, host: h, signal: signal() })
    expect(provider.requests[0]?.system ?? '').not.toContain(FOLLOW_UPS_RULE)
    expect(r.stepRuns[0]?.output).toBe(answer)
    expect(r.stepRuns[0]?.followUps).toBeUndefined()
    expect(followUpEvents(events)).toHaveLength(0)
  })

  it('keeps a malformed block in the text and records nothing', async () => {
    const answer = 'Done.\n\n```followups\n[not json\n```'
    const r = run(factory([step({ id: 'a', prompt: 'a', reportFollowUps: true })]))
    const { h, events } = host(scripted(() => answer))
    await executeRun({ run: r, host: h, signal: signal() })
    expect(r.stepRuns[0]?.output).toBe(answer)
    expect(r.stepRuns[0]?.followUps).toBeUndefined()
    expect(followUpEvents(events)).toHaveLength(0)
  })

  it('counts only the answer the step finished with, not the attempts a reviewer rejected', async () => {
    const provider = scripted((_req, n) => `Draft ${n}.\n\n${fu(n === 1 ? 'First idea' : 'Second idea')}`)
    const r = run(factory([step({ id: 'a', prompt: 'a', gate: 'after', reportFollowUps: true })]))
    const decisions: ApprovalDecision[] = [{ action: 'reject', retry: true, reason: 'again' }, { action: 'approve' }]
    const { h, events } = host(provider, { requestApproval: async () => decisions.shift() as ApprovalDecision })
    await executeRun({ run: r, host: h, signal: signal() })
    expect(provider.requests).toHaveLength(2)
    expect(r.stepRuns[0]?.followUps?.map((f) => f.title)).toEqual(['Second idea'])
    expect(followUpEvents(events)).toHaveLength(1)
  })

  it('keeps one copy of each follow-up across the iterations of a loop', async () => {
    const provider = scripted((_req, n) => (n === 1 ? fu('Same thing') : fu('same  thing', 'Other')))
    const body = step({ id: 'in', prompt: 'in', reportFollowUps: true })
    const r = run(factory([step({ id: 'l', prompt: '', kind: 'loop', maxIterations: 2, steps: [body] })]))
    const { h } = host(provider)
    await executeRun({ run: r, host: h, signal: signal() })
    expect(provider.requests).toHaveLength(2)
    expect(followUpsOf(r).map((f) => [f.id, f.title])).toEqual([['fu1', 'Same thing'], ['fu2', 'Other']])
  })

  it('stops at 20 follow-ups for the whole run', async () => {
    const titles = (from: number): string[] => Array.from({ length: 10 }, (_, i) => `task ${from + i}`)
    const provider = scripted((_req, n) => fu(...titles((n - 1) * 10)))
    const r = run(factory(['a', 'b', 'c'].map((id) => step({ id, prompt: id, reportFollowUps: true }))))
    const { h, events } = host(provider)
    await executeRun({ run: r, host: h, signal: signal() })
    expect(followUpsOf(r)).toHaveLength(20)
    expect(r.stepRuns[2]?.followUps).toBeUndefined()
    expect(followUpEvents(events)).toHaveLength(2)
  })

  it('records them on a run nobody is watching, and asks nobody there either', async () => {
    const r = createRun(factory([step({ id: 'a', prompt: 'a', reportFollowUps: true })]), 'task', { trigger: 'schedule' })
    const { h } = host(scripted(() => `ok\n${fu('Later')}`), { requestApproval: async () => ({ action: 'reject' }) })
    await executeRun({ run: r, host: h, signal: signal() })
    expect(r.status).toBe('succeeded')
    expect(followUpsOf(r).map((f) => f.title)).toEqual(['Later'])
  })
})
