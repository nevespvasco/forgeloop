import { describe, expect, it } from 'vitest'
import { executeRun } from '../src/core/engine/engine'
import { buildTaskFactory } from '../src/core/editions/autopilot/factory-builder'
import { defaultProjectConfig } from '../src/editions/autopilot/shared/types'
import { factory, host, run, scripted, step } from './engine-helpers'

const plan = '```verification-plan\n["security","ui","design"]\n```'
const go = async (keeps: Parameters<typeof step>[0]['classifyKeeps']) => {
  const r = run(factory([step({ id: 'c', prompt: 'which checks?', classifies: true, ...(keeps ? { classifyKeeps: keeps } : {}) })]))
  await executeRun({ run: r, host: host(scripted(() => plan)).h, signal: new AbortController().signal })
  return r.verification?.categories
}

describe('which checks the model may add', () => {
  it('adds what the model chose when nothing limits it', async () => {
    expect(await go(undefined)).toEqual(expect.arrayContaining(['baseline', 'security', 'ui', 'design']))
  })
  it('adds none of them when the step keeps none, so only the project, rules and the diff widen the checks', async () => {
    expect(await go([])).toEqual(['baseline'])
  })
  it('keeps just the categories it lists', async () => {
    expect((await go(['security']))?.sort()).toEqual(['baseline', 'security'])
  })
})

describe('the task factory', () => {
  const input = (modelChecks: boolean) => ({
    projectId: 'p', worktreeRoot: '/tmp/w', projectPath: '/tmp/p', config: { ...defaultProjectConfig(), modelChecks }, commands: {}, task: { id: 'T-1', title: 'A task' }, size: 'M' as const
  })
  it('lets the model choose only the cheap categories unless the project asks for all (ADR-0162)', () => {
    expect(buildTaskFactory(input(false) as never).steps.find((s) => s.id === 'classify')?.classifyKeeps).toEqual(['data', 'performance', 'api', 'dependencies'])
    expect(buildTaskFactory(input(true) as never).steps.find((s) => s.id === 'classify')?.classifyKeeps).toBeUndefined()
  })
  it('stops nothing for tokens or time: the budget only warns, with the project’s own thresholds', () => {
    const f = buildTaskFactory({ ...input(false), config: { ...defaultProjectConfig(), notify: { enabled: true, everyTokens: 500_000, everyMinutes: 10 } } } as never)
    expect(f.autonomy?.budget).toMatchObject({ onExceed: 'warn', notifyEveryTokens: 500_000, notifyEveryMinutes: 10 })
    const off = buildTaskFactory({ ...input(false), config: { ...defaultProjectConfig(), notify: { enabled: false, everyTokens: 1, everyMinutes: 1 } } } as never)
    expect(off.autonomy?.budget.notifyEveryTokens).toBeUndefined()
    expect(off.autonomy?.budget.onExceed).toBe('warn')
  })
})
