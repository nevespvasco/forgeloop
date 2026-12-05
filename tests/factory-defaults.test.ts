import { describe, expect, it } from 'vitest'
import { FactorySchema, SettingsSchema, type FactoryDefaults } from '../src/shared/domain'
import { applyFactoryDefaults, hasAnyDefault, matchesDefaults, withSection } from '../src/shared/factory-defaults-helpers'
import { exportFactory } from '../src/core/portability'
import { harness } from './service-harness'
import { testProject } from './helpers'

const blank = () => FactorySchema.parse({ id: 'f1', name: 'New', steps: [], createdAt: 1, updatedAt: 1 })

describe('factory defaults helpers', () => {
  it('fills only what the factory left unset', () => {
    const defaults: FactoryDefaults = { providerId: 'p', model: 'm', workspace: { mode: 'worktree' }, budget: { maxCostUsd: 2 }, skills: ['a'] }
    const next = applyFactoryDefaults(blank(), defaults)
    expect(next.providerId).toBe('p')
    expect(next.workspace?.mode).toBe('worktree')
    expect(next.budget?.maxCostUsd).toBe(2)
    expect(next.skills).toEqual(['a'])

    const chosen = { ...blank(), providerId: 'own', model: 'own-m', skills: ['b'] }
    const kept = applyFactoryDefaults(chosen, defaults)
    expect(kept.providerId).toBe('own')
    expect(kept.model).toBe('own-m')
    expect(kept.skills).toEqual(['b'])
  })

  it('lets a template context win and replaces only the built-in file limit', () => {
    const base = blank()
    const withTemplate = { ...base, context: { ...base.context, exclude: ['dist'], maxBytes: 10_000 } }
    const next = applyFactoryDefaults(withTemplate, { context: { exclude: ['x'], maxBytes: 90_000, includeTree: false } })
    expect(next.context.exclude).toEqual(['dist'])
    expect(next.context.maxBytes).toBe(10_000)
    expect(next.context.includeTree).toBe(false)
    expect(applyFactoryDefaults(base, { context: { maxBytes: 90_000 } }).context.maxBytes).toBe(90_000)
  })

  it('never switches a safety setting on, even from a hand-edited settings file', () => {
    const settings = SettingsSchema.parse({ factoryDefaults: { trustCommands: true, commandAccess: 'all', allowUserSkills: true, afterOpen: { autoFix: true }, model: 'm' } })
    const next = applyFactoryDefaults(blank(), settings.factoryDefaults)
    expect(next.trustCommands).toBeFalsy()
    expect(next.model).toBe('m')
    expect(JSON.stringify(settings.factoryDefaults)).not.toContain('trustCommands')
  })

  it('tracks whether a factory matches the default, per section', () => {
    const worktree = { ...blank(), workspace: { mode: 'worktree' as const } }
    const defaults = withSection(undefined, 'workspace', worktree)
    expect(matchesDefaults(worktree, defaults, 'workspace')).toBe(true)
    expect(matchesDefaults(blank(), defaults, 'workspace')).toBe(false)
    expect(matchesDefaults(blank(), undefined, 'budget')).toBe(true)
  })

  it('replaces one section and clears it when nothing is chosen, keeping the others', () => {
    let d = withSection(undefined, 'budget', { budget: { maxTokens: 5000 } })
    d = withSection(d, 'skills', { skills: ['a'] })
    expect(hasAnyDefault(d)).toBe(true)
    d = withSection(d, 'budget', {})
    expect(d.budget).toBeUndefined()
    expect(d.skills).toEqual(['a'])
    expect(hasAnyDefault(withSection(d, 'skills', {}))).toBe(false)
  })
})

describe('factory defaults in core', () => {
  it('start a template-made factory with the remembered choices and are never exported', async () => {
    const h = await harness()
    await h.api.settings.set({ factoryDefaults: { workspace: { mode: 'worktree' }, budget: { maxCostUsd: 3 } } })
    const made = await h.api.factories.createFromTemplate('pr-description', undefined, await testProject(h.api))
    // The project decides where a run works, so that default does not apply inside it (ADR-0042, ADR-0046).
    expect(made.workspace).toBeUndefined()
    expect(made.budget?.maxCostUsd).toBe(3)
    expect(made.trustCommands).toBeFalsy()
    const out = JSON.stringify(exportFactory(made))
    expect(out).not.toContain('factoryDefaults')
    expect((await h.api.settings.get()).factoryDefaults?.budget?.maxCostUsd).toBe(3)
  })
})
