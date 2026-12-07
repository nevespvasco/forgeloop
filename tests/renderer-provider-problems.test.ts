import { describe, expect, it } from 'vitest'
import type { ProviderView, Step } from '../src/shared/domain'
import { providerProblems } from '../src/renderer/src/lib/factoryFlow'

const provider = (id: string, extra: Partial<ProviderView> = {}): ProviderView =>
  ({ id, name: id.toUpperCase(), kind: 'openai-compatible', enabled: true, defaultModel: 'm', models: [], hasSecret: true, requiresKey: true, ...extra }) as ProviderView
const usable = (p: ProviderView): boolean => p.enabled && (!p.requiresKey || p.hasSecret)
const plan: Step = { id: 's', kind: 'plan', title: 'Plan', prompt: 'p', gate: 'none' } as Step
const factory = (extra: Record<string, unknown> = {}) => ({ steps: [plan], providerId: undefined, model: undefined, modelStrategy: undefined, ...extra })

describe('providerProblems', () => {
  it('does not warn about a disabled app default when another provider is ready: the run takes that one', () => {
    const providers = [provider('cli', { enabled: false }), provider('api')]
    expect(providerProblems(factory(), providers, { defaultProviderId: 'cli' }, usable)).toEqual({ notReady: [], noneReady: false })
  })

  it('warns about a provider the factory names, since the run uses it as named', () => {
    const providers = [provider('cli', { enabled: false }), provider('api')]
    expect(providerProblems(factory({ providerId: 'cli' }), providers, {}, usable).notReady).toEqual([{ id: 'cli', name: 'CLI', reason: 'disabled', factoryDefault: true }])
  })

  it('warns about a step or tier row that names a provider that is not ready, and about one that was removed', () => {
    const providers = [provider('api'), provider('nokey', { hasSecret: false })]
    const steps = [{ ...plan, providerId: 'nokey' }, { ...plan, id: 't', providerId: 'gone' }]
    const problems = providerProblems(factory({ steps }), providers, {}, usable)
    expect(problems.notReady.map((p) => [p.id, p.reason, p.factoryDefault])).toEqual([['nokey', 'no API key stored', false], ['gone', 'removed', false]])
  })

  it('says when no provider at all is ready, and stays quiet for a factory with no model steps', () => {
    const off = [provider('cli', { enabled: false })]
    expect(providerProblems(factory(), off, {}, usable).noneReady).toBe(true)
    expect(providerProblems(factory({ steps: [{ ...plan, kind: 'command', command: 'ls' }] }), off, {}, usable)).toEqual({ notReady: [], noneReady: false })
  })
})
