import { describe, expect, it } from 'vitest'
import type { DoctorCheck, IntegrationsSettings, ProviderView } from '@shared/domain'
import { fixRoute, integrationStanding, nextDefault, providerStanding, testPassed } from '../src/editions/autopilot/renderer/src/lib/settings'

const provider = (over: Partial<ProviderView> = {}): ProviderView => ({ id: 'p', kind: 'anthropic-api', enabled: true, requiresKey: true, hasSecret: false, ...over }) as ProviderView
const cli = provider({ kind: 'cli', command: 'claude', requiresKey: false })
const check = (id: string, status: DoctorCheck['status']): DoctorCheck => ({ id, label: id, status, detail: '' })

describe('what a provider says about itself', () => {
  it('claims nothing that was not checked', () => {
    expect(providerStanding(cli, undefined, undefined).label).toBe('Not checked')
    expect(providerStanding(cli, [], undefined)).toEqual({ label: 'Not checked', tone: 'neutral' })
    expect(providerStanding(cli, [check('cli:p', 'ok')], undefined).label).toBe('Installed')
    expect(providerStanding(cli, [check('cli:p', 'warn')], undefined).label).toBe('Not installed')
    expect(providerStanding(provider({ requiresKey: false }), [], undefined).label).toBe('Not tested')
  })
  it('tells a saved key from one that works', () => {
    expect(providerStanding(provider(), [], undefined).label).toBe('Needs a key')
    expect(providerStanding(provider({ hasSecret: true }), [], undefined).label).toBe('Key saved')
    expect(providerStanding(provider({ hasSecret: true }), [], { ok: true, message: '' }).label).toBe('Works')
    expect(providerStanding(provider({ hasSecret: true }), [], { ok: false, message: '' })).toEqual({ label: 'Test failed', tone: 'error' })
    expect(providerStanding(provider({ enabled: false }), [], { ok: true, message: '' }).label).toBe('Off')
  })
  it('hands the default to a provider that can be used', () => {
    expect(nextDefault([provider({ id: 'a' }), provider({ id: 'b' }), provider({ id: 'c', hasSecret: true })], 'a')).toBe('c')
    expect(nextDefault([provider({ id: 'a', hasSecret: true })], 'a')).toBeUndefined()
  })
})

describe('what an integration says about itself', () => {
  const settings = (over: object = {}): IntegrationsSettings => ({ github: { enabled: true, auth: 'token', ci: { watch: true, autoFix: true } }, linear: { enabled: true }, notion: { enabled: true }, typesafe: { enabled: false }, obsidian: { enabled: true, vaults: [] }, ...over }) as unknown as IntegrationsSettings
  it('is not connected just because it is switched on', () => {
    expect(integrationStanding('linear', settings(), { configured: false }).label).toBe('Needs a key')
    expect(integrationStanding('linear', settings(), undefined).label).toBe('Not checked')
    expect(integrationStanding('obsidian', settings(), undefined).label).toBe('Needs a vault')
    expect(integrationStanding('notion', settings(), { configured: true }).label).toBe('Needs a board')
    expect(integrationStanding('typesafe', settings(), { configured: true }).label).toBe('Off')
    // A key saved while it is off would look finished, and it is not; a key that was refused is not "On".
    expect(integrationStanding('typesafe', settings(), { configured: true, hasSecret: true }).label).toBe('Key saved, off')
    expect(integrationStanding('linear', settings(), { configured: true, hasSecret: true }, true)).toEqual({ label: 'Test failed', tone: 'error' })
  })
  it('names what GitHub still lacks', () => {
    expect(integrationStanding('github', settings(), { configured: true }).label).toBe('On')
    expect(integrationStanding('github', settings({ github: { enabled: true, auth: 'gh' } }), { configured: false }).label).toBe('Needs a login')
    expect(integrationStanding('github', settings({ github: { enabled: true, auth: 'token', ci: { watch: true, autoFix: false } } }), { configured: true }).label).toBe('Checks not followed')
  })
  it('passes a test only when an account was found: a refused key stays configured', () => {
    expect(testPassed({ enabled: true, configured: true })).toBe(false)
    expect(testPassed({ enabled: true, configured: true, account: 'me' })).toBe(true)
  })
})

describe('the way from a computer check to its fix', () => {
  it('opens the place that fixes it, and only when there is something to fix', () => {
    expect(fixRoute(check('cli:p', 'warn'))?.route).toEqual({ view: 'settings', tab: 'providers' })
    expect(fixRoute(check('github', 'warn'))?.route).toEqual({ view: 'settings', tab: 'integrations', integration: 'github' })
    expect(fixRoute(check('github', 'ok'))).toBeUndefined()
    expect(fixRoute(check('git', 'fail'))).toBeUndefined()
  })
})
