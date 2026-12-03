import { describe, expect, it } from 'vitest'
import type { ProviderView, RunEvent, StepRun } from '@shared/domain'
import { recommendedKindModels } from '@shared/model-strategy'
import { describeEvent } from '../src/renderer/src/features/history/auditDetails'
import { describePreset, mergePreset, stepModelPlan } from '../src/renderer/src/lib/modelStrategy'
import { factory, step } from './engine-helpers'

const view = (id: string, extra: Partial<ProviderView> = {}): ProviderView => ({
  id, name: id === 'cli' ? 'Claude CLI' : id, kind: 'cli', command: 'claude', enabled: true, description: '', defaultModel: '', models: [],
  requiresKey: false, args: [], promptVia: 'stdin', timeoutSec: 900, builtin: false, hasSecret: false, ...extra
})

describe('stepModelPlan', () => {
  const providers = [view('cli'), view('api', { kind: 'anthropic-api', name: 'Claude API', defaultModel: 'claude-sonnet-5-5', hasSecret: true, requiresKey: true }), view('off', { enabled: false })]

  it('explains every model step, including loop and group children, and skips commands', () => {
    const f = factory(
      [
        step({ id: 'plan', kind: 'plan', prompt: 'p' }),
        step({ id: 'cmd', kind: 'command', prompt: '', command: 'npm test' }),
        step({ id: 'loop', kind: 'loop', prompt: '', steps: [step({ id: 'fix', kind: 'refine', prompt: 'f', providerId: 'api' })] }),
        step({ id: 'docs', kind: 'document', prompt: 'd' })
      ],
      { providerId: 'api', kindModels: { plan: { providerId: 'cli', model: 'opus' } } }
    )
    const rows = stepModelPlan({ factory: f, appKindModels: { document: { model: 'claude-haiku-5-5' } }, defaultProviderId: undefined, providers })
    expect(rows.map((r) => [r.id, r.parent, r.label, r.reason])).toEqual([
      ['plan', undefined, 'Claude CLI · opus', "this factory's kind mapping"],
      ['fix', 'loop', 'Claude API · claude-sonnet-5-5', 'step override'],
      ['docs', undefined, 'Claude API · claude-haiku-5-5', 'factory default; model from kind mapping in Settings']
    ])
  })

  it('flags a step that would fail and shows notes for skipped mappings', () => {
    const f = factory([step({ id: 'a', kind: 'review', prompt: 'r', providerId: 'off' }), step({ id: 'b', kind: 'plan', prompt: 'p' })], { kindModels: { plan: { providerId: 'gone' } } })
    const [a, b] = stepModelPlan({ factory: f, appKindModels: undefined, defaultProviderId: undefined, providers })
    expect(a?.problem).toContain('disabled')
    expect(b?.label).toBe('First ready provider')
    expect(b?.notes[0]).toContain('no longer exists')
  })
})

describe('recommended preset in the UI', () => {
  it('lists what will be set and keeps kinds the preset does not touch', () => {
    const providers = [view('cli')]
    const preset = recommendedKindModels(providers)
    const text = describePreset(preset, providers)
    expect(text).toContain('Plan: Claude CLI · opus (most capable)')
    expect(text).toContain('Document: Claude CLI · haiku (fast and cheap)')
    expect(mergePreset({ custom: { model: 'x' }, plan: { model: 'old' } }, preset)).toMatchObject({ custom: { model: 'x' }, plan: { providerId: 'cli', model: 'opus' } })
  })

  it('names every provider when the best fit differs per kind', () => {
    const providers = [view('cli'), { ...view('local'), id: 'local', name: 'Local', kind: 'openai-compatible' as const, command: undefined, models: ['qwen3:8b'], defaultModel: '', requiresKey: false }]
    const text = describePreset(recommendedKindModels(providers, 'local'), providers)
    expect(text).toContain('Claude CLI, Local')
    expect(text).toContain('Generate: Local · qwen3:8b (balanced)')
    expect(text).toContain('Plan: Claude CLI · opus (most capable)')
  })
})

describe('audit trail', () => {
  it('names the model and why on step.started', () => {
    const stepRun: StepRun = {
      path: 'plan', stepId: 'plan', title: 'Plan', kind: 'plan', status: 'running', output: '',
      providerName: 'Claude CLI', model: 'opus', modelSource: { provider: 'app-kind', model: 'app-kind' }
    }
    const event = { seq: 1, ts: 1, runId: 'r', type: 'step.started', step: stepRun } as RunEvent
    expect(describeEvent(event)).toBe('Plan (plan) · Claude CLI · opus (kind mapping in Settings)')
  })
})
