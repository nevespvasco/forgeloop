import type { DoctorCheck, IntegrationsSettings, IntegrationStatus, ProviderTestResult, ProviderView } from '@shared/domain'
import { isCommandProvider } from '@shared/domain-helpers'
import { isIntegration, type IntegrationId, type Route } from './route'
import type { Tone } from './work'

/** Pure rules of the Settings screens: what each line may say about itself. Nothing here claims more than was checked. */

export interface Standing {
  label: string
  tone: Tone
}

/** Whether a provider can run now, from what the computer check found and the last test. A key is only known to be saved until it is tested. */
export function providerStanding(provider: Pick<ProviderView, 'id' | 'kind' | 'enabled' | 'command' | 'requiresKey' | 'hasSecret'>, checks: readonly DoctorCheck[] | undefined, test: ProviderTestResult | undefined): Standing {
  if (!provider.enabled) return { label: 'Off', tone: 'neutral' }
  if (test) return test.ok ? { label: 'Works', tone: 'success' } : { label: 'Test failed', tone: 'error' }
  if (isCommandProvider(provider)) {
    if (!provider.command?.trim()) return { label: 'Needs a command', tone: 'warning' }
    const check = checks?.find((c) => c.id === `cli:${provider.id}`)
    if (!check) return { label: 'Not checked', tone: 'neutral' }
    return check.status === 'ok' ? { label: 'Installed', tone: 'success' } : { label: 'Not installed', tone: 'warning' }
  }
  if (provider.requiresKey === false) return { label: 'Not tested', tone: 'neutral' }
  return provider.hasSecret ? { label: 'Key saved', tone: 'success' } : { label: 'Needs a key', tone: 'warning' }
}

/** What an integration still needs, or that it is on. Being switched on is not the same as being connected. */
export function integrationStanding(id: IntegrationId, settings: IntegrationsSettings, status: (Pick<IntegrationStatus, 'configured'> & { hasSecret?: boolean }) | undefined, testFailed = false): Standing {
  if (!settings[id].enabled) return status?.hasSecret ? { label: 'Key saved, off', tone: 'warning' } : { label: 'Off', tone: 'neutral' }
  if (testFailed) return { label: 'Test failed', tone: 'error' }
  if (id === 'obsidian') return settings.obsidian.vaults.length > 0 ? { label: 'On', tone: 'success' } : { label: 'Needs a vault', tone: 'warning' }
  if (!status) return { label: 'Not checked', tone: 'neutral' }
  if (!status.configured) return { label: id === 'github' && settings.github.auth === 'gh' ? 'Needs a login' : 'Needs a key', tone: 'warning' }
  if (id === 'github' && !(settings.github.ci?.watch && settings.github.ci.autoFix)) return { label: 'Checks not followed', tone: 'warning' }
  if (id === 'notion' && !settings.notion.databaseId) return { label: 'Needs a board', tone: 'warning' }
  return { label: 'On', tone: 'success' }
}

/** A test that found an account worked. The service answers `configured: true` for a key that was refused too, so that alone proves nothing. */
export const testPassed = (r: Pick<IntegrationStatus, 'enabled' | 'configured' | 'account' | 'fix'>): boolean => r.enabled && r.configured && Boolean(r.account)

/** Where a line of the computer check is put right, when that is in this app. */
export function fixRoute(check: Pick<DoctorCheck, 'id' | 'status'>): { label: string; route: Route } | undefined {
  if (check.status === 'ok') return undefined
  if (check.id === 'providers' || check.id === 'default-provider' || check.id.startsWith('cli:')) return { label: 'Open providers', route: { view: 'settings', tab: 'providers' } }
  if (isIntegration(check.id)) return { label: 'Open integration', route: { view: 'settings', tab: 'integrations', integration: check.id } }
  return undefined
}

/** The other provider that takes over when the default one is removed or switched off: the first that is on and is not missing a key. */
export function nextDefault(providers: readonly Pick<ProviderView, 'id' | 'enabled' | 'requiresKey' | 'hasSecret'>[], leaving: string): string | undefined {
  return providers.find((p) => p.id !== leaving && p.enabled && (p.requiresKey === false || p.hasSecret))?.id
}
