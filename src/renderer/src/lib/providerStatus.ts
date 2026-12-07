import { isCommandProvider } from '@shared/domain-helpers'
import type { DoctorCheck, ProviderView } from '@shared/domain'
import { formatRelative } from './format'

/** The verdict of the last "Test connection" for a provider. A test sends a real prompt, so a pass proves the login too. */
export interface ProviderTestRecord {
  ok: boolean
  /** When the test finished (ms since the epoch). */
  at: number
  /** The command the test ran, for a CLI: a different command today means the result is about something else. */
  command?: string
}

export interface ProviderStatus {
  /** Whether a run could use this provider as far as the app can tell. */
  ready: boolean
  /** The word shown on the Providers list row. */
  label: string
}

/**
 * What the Providers list says about a provider. The list alone only knows whether a command name is filled in;
 * the setup check knows whether the command is really on this computer, so a CLI is only "Ready" when that agrees.
 * Neither can tell whether a CLI is logged in, so the label says so until the user has run "Test connection"
 * (which sends a real prompt); after that the label reports what the test found.
 */
export function providerStatus(
  provider: ProviderView,
  checks: readonly DoctorCheck[],
  tests: Readonly<Record<string, ProviderTestRecord>> = {},
  now = Date.now()
): ProviderStatus {
  if (!provider.enabled) return { ready: false, label: 'Disabled' }
  if (isCommandProvider(provider)) {
    if (!provider.command?.trim()) return { ready: false, label: 'No command set' }
    const check = checks.find((c) => c.id === `cli:${provider.id}`)
    if (check && check.status !== 'ok') return { ready: false, label: 'Not installed' }
    const tested = tests[provider.id]
    if (tested && (tested.command ?? provider.command) === provider.command) {
      return tested.ok
        ? { ready: true, label: `Connected · tested ${formatRelative(tested.at, now)}` }
        : { ready: false, label: `Test failed ${formatRelative(tested.at, now)}` }
    }
    if (check) return { ready: true, label: 'Installed (login not checked)' }
    return { ready: true, label: 'Ready' }
  }
  return !provider.requiresKey || provider.hasSecret ? { ready: true, label: 'Ready' } : { ready: false, label: 'No API key' }
}

/** A next step for a failed "Test connection", chosen from what the message says. Empty when there is nothing safe to suggest. */
export function testFailureHint(message: string): string | undefined {
  if (/no api key/i.test(message)) return 'Paste the key in the API key section above, then test again.'
  if (/was not found|not found on/i.test(message)) return 'Install the command and log in once in a terminal, or set its full path under Command line details.'
  if (/could not reach|ECONNREFUSED|fetch failed/i.test(message)) return 'Check the Base URL, and that a local server (for example Ollama) is running.'
  if (/401|403|unauthori[sz]ed|invalid.*key/i.test(message)) return 'The service refused the key. Check it was copied completely and belongs to this service.'
  return undefined
}
