import { describe, expect, it } from 'vitest'
import type { DoctorCheck, ProviderView } from '../src/shared/domain'
import { providerStatus } from '../src/renderer/src/lib/providerStatus'

function provider(patch: Partial<ProviderView>): ProviderView {
  return {
    id: 'p',
    name: 'P',
    kind: 'anthropic-api',
    enabled: true,
    description: '',
    defaultModel: '',
    models: [],
    requiresKey: true,
    args: [],
    promptVia: 'stdin',
    timeoutSec: 900,
    builtin: false,
    hasSecret: false,
    ...patch
  } as ProviderView
}

const cliCheck = (id: string, status: DoctorCheck['status']): DoctorCheck => ({ id: `cli:${id}`, label: 'x', status, detail: '' })

describe('providerStatus', () => {
  it('says an API provider without a key needs one', () => {
    expect(providerStatus(provider({}), [])).toEqual({ ready: false, label: 'No API key' })
  })

  it('says an API provider with a key is ready', () => {
    expect(providerStatus(provider({ hasSecret: true }), [])).toEqual({ ready: true, label: 'Ready' })
  })

  it('says a disabled provider is disabled whatever else is true', () => {
    expect(providerStatus(provider({ enabled: false, hasSecret: true }), []).label).toBe('Disabled')
  })

  it('does not call a CLI ready when the setup check could not find the command', () => {
    const cli = provider({ id: 'claude-cli', kind: 'cli', command: 'claude', requiresKey: false })
    expect(providerStatus(cli, [cliCheck('claude-cli', 'warn')])).toEqual({ ready: false, label: 'Not installed' })
  })

  it('says a found CLI is installed but that its login is not checked', () => {
    const cli = provider({ id: 'claude-cli', kind: 'cli', command: 'claude', requiresKey: false })
    expect(providerStatus(cli, [cliCheck('claude-cli', 'ok')])).toEqual({ ready: true, label: 'Installed (login not checked)' })
  })

  it('keeps a CLI ready until the setup check has answered', () => {
    const cli = provider({ id: 'claude-cli', kind: 'cli', command: 'claude', requiresKey: false })
    expect(providerStatus(cli, [])).toEqual({ ready: true, label: 'Ready' })
  })

  it('says a CLI with no command has none set', () => {
    const cli = provider({ kind: 'cli', command: '  ', requiresKey: false })
    expect(providerStatus(cli, [])).toEqual({ ready: false, label: 'No command set' })
  })

  describe('after a connection test', () => {
    const cli = provider({ id: 'claude-cli', kind: 'cli', command: 'claude', requiresKey: false })
    const now = 1_000_000_000_000

    it('says a CLI that passed the test is connected, replacing the login warning', () => {
      const status = providerStatus(cli, [cliCheck('claude-cli', 'ok')], { 'claude-cli': { ok: true, at: now - 5 * 60_000, command: 'claude' } }, now)
      expect(status).toEqual({ ready: true, label: 'Connected · tested 5m ago' })
    })

    it('says a CLI that failed the test failed it', () => {
      const status = providerStatus(cli, [cliCheck('claude-cli', 'ok')], { 'claude-cli': { ok: false, at: now, command: 'claude' } }, now)
      expect(status).toEqual({ ready: false, label: 'Test failed just now' })
    })

    it('ignores a result about a different command', () => {
      const status = providerStatus(cli, [cliCheck('claude-cli', 'ok')], { 'claude-cli': { ok: true, at: now, command: '/old/claude' } }, now)
      expect(status.label).toBe('Installed (login not checked)')
    })

    it('still says not installed when the command has vanished since the test', () => {
      const status = providerStatus(cli, [cliCheck('claude-cli', 'warn')], { 'claude-cli': { ok: true, at: now, command: 'claude' } }, now)
      expect(status).toEqual({ ready: false, label: 'Not installed' })
    })
  })
})
