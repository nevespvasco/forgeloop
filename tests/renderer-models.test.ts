import { describe, expect, it } from 'vitest'
import type { ProviderView, RunEvent, StepRun } from '@shared/domain'
import { recommendedTierModels } from '@shared/model-strategy'
import { describeEvent } from '../src/renderer/src/features/history/auditDetails'
import { describeTierPreset, stepModelPlan } from '../src/renderer/src/lib/modelStrategy'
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
      { providerId: 'api', tierModels: { strong: { providerId: 'cli', model: 'opus' } } }
    )
    const rows = stepModelPlan({ factory: f, providerTierModels: { api: { fast: 'claude-haiku-5-5' } }, defaultProviderId: undefined, providers })
    expect(rows.map((r) => [r.id, r.parent, r.label, r.reason])).toEqual([
      ['plan', undefined, 'Claude CLI · opus', "this factory's tier row (most capable, usual for this kind)"],
      ['fix', 'loop', 'Claude API · claude-sonnet-5-5', 'step override; model from a model that suits this tier (balanced, usual for this kind)'],
      ['docs', undefined, 'Claude API · claude-haiku-5-5', "factory default; model from the provider's model for this tier (Settings → Models) (fast and cheap, usual for this kind)"]
    ])
  })

  it('flags a step that would fail and shows notes for skipped tier rows', () => {
    const f = factory([step({ id: 'a', kind: 'review', prompt: 'r', providerId: 'off' }), step({ id: 'b', kind: 'plan', prompt: 'p' })], { tierModels: { strong: { providerId: 'gone' } } })
    const [a, b] = stepModelPlan({ factory: f, defaultProviderId: undefined, providers })
    expect(a?.problem).toContain('disabled')
    expect(b?.label).toBe('First ready provider')
    expect(b?.notes[0]).toContain('no longer exists')
  })

  it('names the first ready provider and its tier model when nothing picks one', () => {
    const f = factory([step({ id: 'b', kind: 'document', prompt: 'p' })])
    const [row] = stepModelPlan({ factory: f, defaultProviderId: undefined, autoProviderId: 'cli', providers })
    expect(row?.label).toBe('Claude CLI · haiku')
  })
})

describe('recommended tier preset in the UI', () => {
  it('lists what will be set', () => {
    const providers = [view('cli')]
    const text = describeTierPreset(recommendedTierModels(providers), providers)
    expect(text).toContain('Most capable: Claude CLI · opus')
    expect(text).toContain('Fast and cheap: Claude CLI · haiku')
  })

  it('names every provider when the best fit differs per tier', () => {
    const providers = [view('cli'), { ...view('local'), id: 'local', name: 'Local', kind: 'openai-compatible' as const, command: undefined, models: ['qwen3:8b'], defaultModel: '', requiresKey: false }]
    const text = describeTierPreset(recommendedTierModels(providers, 'local'), providers)
    expect(text).toContain('Claude CLI, Local')
    expect(text).toContain('Balanced: Local · qwen3:8b')
    expect(text).toContain('Most capable: Claude CLI · opus')
  })
})

describe('audit trail', () => {
  it('names the model and why on step.started', () => {
    const stepRun: StepRun = {
      path: 'plan', stepId: 'plan', title: 'Plan', kind: 'plan', status: 'running', output: '',
      providerName: 'Claude CLI', model: 'opus', modelSource: { provider: 'app', model: 'provider-tier', tier: 'strong' }
    }
    const event = { seq: 1, ts: 1, runId: 'r', type: 'step.started', step: stepRun } as RunEvent
    expect(describeEvent(event)).toBe("Plan (plan) · Claude CLI · opus (app default; model from the provider's model for this tier (Settings → Models) (most capable))")
  })

  it('still reads a history entry written by an earlier version', () => {
    const stepRun = {
      path: 'plan', stepId: 'plan', title: 'Plan', kind: 'plan', status: 'running', output: '',
      providerName: 'Claude CLI', model: 'opus', modelSource: { provider: 'app-kind', model: 'app-kind' }
    } as unknown as StepRun
    const event = { seq: 1, ts: 1, runId: 'r', type: 'step.started', step: stepRun } as RunEvent
    expect(describeEvent(event)).not.toContain('undefined')
  })
})
