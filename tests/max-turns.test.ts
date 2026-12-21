import { describe, expect, it } from 'vitest'
import { ProviderConfigSchema, StepSchema, type ProviderConfig } from '../src/shared/domain'
import { maxTurnsArgs } from '../src/core/providers/cli'
import { buildTaskFactory } from '../src/core/editions/autopilot/factory-builder'
import { defaultProjectConfig } from '../src/editions/autopilot/shared/types'

const claude = (over: Partial<ProviderConfig> = {}): ProviderConfig =>
  ProviderConfigSchema.parse({ id: 'claude-cli', name: 'Claude CLI', kind: 'cli', command: 'claude', args: ['-p', '-'], promptVia: 'stdin', ...over })

describe('the turn limit of the Claude CLI (ADR-0166)', () => {
  it('asks for it before a trailing dash, and nothing when the step has none', () => {
    expect(maxTurnsArgs(claude(), ['-p', '-'], 80)).toEqual(['-p', '--max-turns', '80', '-'])
    expect(maxTurnsArgs(claude(), ['-p'], 80)).toEqual(['-p', '--max-turns', '80'])
    expect(maxTurnsArgs(claude(), ['-p', '-'], undefined)).toEqual(['-p', '-'])
  })
  it('never overrides the provider’s own, and refuses a value that is not a whole number in range', () => {
    expect(maxTurnsArgs(claude(), ['-p', '--max-turns', '5', '-'], 80)).toEqual(['-p', '--max-turns', '5', '-'])
    expect(maxTurnsArgs(claude(), ['-p'], 0)).toEqual(['-p'])
    expect(maxTurnsArgs(claude(), ['-p'], 1.5)).toEqual(['-p'])
    expect(maxTurnsArgs(claude(), ['-p'], 5000)).toEqual(['-p'])
  })
  it('is for the Claude CLI only', () => {
    expect(maxTurnsArgs(ProviderConfigSchema.parse({ id: 'x', name: 'Other', kind: 'cli', command: 'other', args: ['-p'], promptVia: 'stdin' }), ['-p'], 80)).toEqual(['-p'])
  })
  it('is a field a step may carry, within range', () => {
    expect(StepSchema.safeParse({ id: 's', title: 's', kind: 'generate', prompt: 'p', maxTurns: 80 }).success).toBe(true)
    expect(StepSchema.safeParse({ id: 's', title: 's', kind: 'generate', prompt: 'p', maxTurns: 0 }).success).toBe(false)
  })
  it('is set on the autopilot’s model steps, well above what a run used, and never on a command', () => {
    const f = buildTaskFactory({ projectId: 'p', worktreeRoot: '/tmp/w', projectPath: '/tmp/p', config: { ...defaultProjectConfig(), integrationBranch: 'develop' }, commands: {}, task: { id: 'T-1', title: 'A task' }, size: 'M' } as never)
    const turns = (id: string) => f.steps.find((s) => s.id === id)?.maxTurns
    expect(turns('implement')).toBeGreaterThanOrEqual(200)
    expect(turns('classify')).toBeLessThanOrEqual(50)
    expect(f.steps.find((s) => s.id === 'base-checks')?.maxTurns).toBeUndefined()
    const reviewers = f.steps.find((s) => s.id === 'verify')?.steps?.filter((s) => s.kind === 'review') ?? []
    expect(reviewers.length).toBeGreaterThan(0)
    for (const r of reviewers) expect(r.maxTurns, r.id).toBeLessThanOrEqual(40)
  })
})
