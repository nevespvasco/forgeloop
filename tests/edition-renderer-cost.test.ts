import { describe, expect, it } from 'vitest'
import { contextOf, costKindOf, costStepsOf, usageCostSteps } from '../src/editions/autopilot/renderer/src/lib/cost'
import { usageHistory } from '../src/editions/autopilot/shared/usage'
import type { Run, StepRun } from '@shared/domain'

const step = (path: string, extra: Partial<StepRun> = {}): StepRun =>
  ({ path, stepId: path.split('/').pop()?.replace(/#\d+$/, '') ?? path, title: path, kind: 'generate', status: 'succeeded', output: '', startedAt: 1000, finishedAt: 3000, ...extra }) as StepRun
const run = (stepRuns: StepRun[]): Pick<Run, 'stepRuns' | 'factory'> => ({ stepRuns, factory: { id: 'f', name: 'f', steps: [{ id: 'verify', title: 'Verify until clean', kind: 'loop' }] } as unknown as Run['factory'] })

describe('cost waterfall steps', () => {
  it('maps step kinds to the waterfall kinds', () => {
    expect(costKindOf('command')).toBe('tool')
    expect(costKindOf('loop')).toBe('agent')
    expect(costKindOf('review')).toBe('llm')
  })
  it('keeps a loop\'s rounds inside one group, named from the factory when the loop has no run of its own', () => {
    const steps = costStepsOf(run([
      step('implement', { model: 'opus', usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.5 } }),
      step('verify#1/baseline', { kind: 'command', iteration: 1, startedAt: 4000, finishedAt: 5000 }),
      step('verify#2/baseline', { kind: 'command', iteration: 2, startedAt: 6000, finishedAt: 9000 })
    ]))
    expect(steps.map((s) => s.id)).toEqual(['implement', 'verify'])
    expect(steps[0]).toMatchObject({ kind: 'llm', detail: 'opus', tokensIn: 10, tokensOut: 2, cost: 0.5, duration: 2000 })
    expect(steps[1]).toMatchObject({ name: 'Verify until clean', kind: 'agent' })
    expect(steps[1]?.children?.map((c) => [c.name, c.kind, c.duration])).toEqual([['verify#1/baseline · round 1', 'tool', 1000], ['verify#2/baseline · round 2', 'tool', 3000]])
  })
  it('leaves out steps that never ran and gives a running step no duration', () => {
    const steps = costStepsOf(run([step('a', { status: 'skipped' }), step('b', { status: 'pending', startedAt: undefined }), step('c', { status: 'running', finishedAt: undefined })]))
    expect(steps.map((s) => s.id)).toEqual(['c'])
    expect(steps[0]?.duration).toBeUndefined()
  })
})

describe('context window view', () => {
  const parts = [{ source: 'files' as const, tokens: 300 }, { source: 'task' as const, tokens: 100 }]
  it('takes the last model step that recorded its prompt, biggest part first', () => {
    const view = contextOf(run([step('a', { model: 'm1', promptParts: [{ source: 'task', tokens: 5 }] }), step('b', { model: 'm2', startedAt: 9000, promptParts: parts, context: { used: 400, size: 200_000 } })]))
    expect(view).toMatchObject({ model: 'm2', limit: 200_000 })
    expect(view?.categories.map((c) => [c.id, c.tokens])).toEqual([['files', 300], ['task', 100]])
  })
  it('has no limit when the agent did not report a window, and nothing without a recorded prompt', () => {
    expect(contextOf(run([step('a', { model: 'm', promptParts: parts })]))?.limit).toBeUndefined()
    expect(contextOf(run([step('a', { model: 'm' })]))).toBeUndefined()
  })
})

describe('usage as waterfall steps', () => {
  it('groups a project\'s listed tasks and the rest of its spend, and splits tokens in and out', () => {
    const day = new Date().setHours(12, 0, 0, 0)
    const h = usageHistory({
      now: day,
      days: 2,
      projects: [{ id: 'p', name: 'Shop' }],
      rows: [{ projectId: 'p', taskId: 'T-1', title: 'One', runId: 'r1' }],
      runs: [
        { id: 'r1', startedAt: day, usage: { inputTokens: 900, outputTokens: 100, costUsd: 1 }, trigger: 'autopilot', projectId: 'p' },
        { id: 'r2', startedAt: day, usage: { inputTokens: 90, outputTokens: 10, costUsd: 0.5 }, trigger: 'autopilot', projectId: 'p' }
      ]
    })
    expect(h.all.inputTokens.at(-1)).toBe(990)
    const [project] = usageCostSteps(h)
    expect(project).toMatchObject({ id: 'p', name: 'Shop', kind: 'agent' })
    expect(project?.children?.map((c) => [c.name, c.cost, c.tokensIn, c.tokensOut])).toEqual([['T-1 One', 1, 900, 100], ['Other tasks', 0.5, 90, 10]])
  })
})
