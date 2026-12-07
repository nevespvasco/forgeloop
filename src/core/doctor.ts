import { randomBytes } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DoctorCheck, ProviderConfig, Settings } from '@shared/domain'
import { isCommandProvider } from '@shared/domain-helpers'
import { findExecutable } from './providers/executable'
import type { Cipher } from './store/secrets'

export interface DoctorDeps {
  dataDir: string
  secretBackend(): ReturnType<Cipher['backend']>
  providers(): Promise<ProviderConfig[]>
  hasSecret(providerId: string): Promise<boolean>
  settings(): Promise<Settings>
  /** Injectable for tests; defaults to the real lookups. */
  findExecutable?: (command: string) => string | null
  gitVersion(): Promise<string | null>
  /** Rows for the GitHub / Notion integrations that are switched on (no network). */
  integrations?(): Promise<DoctorCheck[]>
  /** Rows for device targets (browser, Android emulator, iOS simulator). */
  devices?(): Promise<DoctorCheck[]>
}

/**
 * Setup checklist for the Settings page. Details only ever mention names, paths and versions,
 * never key material.
 */
export async function runDoctor(deps: DoctorDeps): Promise<DoctorCheck[]> {
  const find = deps.findExecutable ?? ((c: string) => findExecutable(c))
  const checks: DoctorCheck[] = []
  const providers = await deps.providers()

  // 1. Secret storage
  const backend = await deps.secretBackend()
  if (backend === 'os-keychain') {
    checks.push({ id: 'secrets', label: 'Secret storage', status: 'ok', detail: 'API keys are encrypted with the operating system keychain.' })
  } else if (backend === 'basic-text') {
    checks.push({
      id: 'secrets',
      label: 'Secret storage',
      status: 'warn',
      detail: 'No system keyring was found. API keys are only obfuscated with a built-in key, which does not protect them from other programs on this computer.',
      fix: 'Install and unlock a keyring (GNOME Keyring or KWallet), restart the app and re-enter your keys. Or use a CLI provider, which stores no keys.'
    })
  } else {
    checks.push({
      id: 'secrets',
      label: 'Secret storage',
      status: 'fail',
      detail: 'Secure storage is unavailable, so API keys cannot be saved.',
      fix: 'Install a system keyring (libsecret with GNOME Keyring or KWallet), or use a CLI provider such as Claude CLI, which needs no key.'
    })
  }

  // 2. Providers: usable at all, and each enabled CLI individually.
  const usable: ProviderConfig[] = []
  const cliChecks: DoctorCheck[] = []
  for (const provider of providers) {
    if (!provider.enabled) continue
    if (isCommandProvider(provider)) {
      const found = provider.command ? find(provider.command) : null
      if (found) usable.push(provider)
      cliChecks.push(
        found
          ? { id: `cli:${provider.id}`, label: `${provider.name} (${provider.kind === 'acp' ? 'ACP agent' : 'CLI'})`, status: 'ok', detail: `Found at ${found}.` }
          : {
              id: `cli:${provider.id}`,
              label: `${provider.name} (${provider.kind === 'acp' ? 'ACP agent' : 'CLI'})`,
              status: 'warn',
              detail: `The command "${provider.command ?? ''}" was not found on PATH or in the usual install folders.`,
              fix: `Install it and log in once in a terminal, set its absolute path in Settings → Providers → ${provider.name}, or disable this provider.`
            }
      )
    } else if (!provider.requiresKey || (await deps.hasSecret(provider.id))) {
      usable.push(provider)
    }
  }
  checks.push(
    usable.length > 0
      ? {
          id: 'providers',
          label: 'AI provider',
          status: 'ok',
          detail: `${usable.length} usable: ${usable.map((p) => p.name).join(', ')}.`
        }
      : {
          id: 'providers',
          label: 'AI provider',
          status: 'fail',
          detail: 'No enabled provider is ready to use.',
          fix: 'Open Settings → Providers: paste an API key, or enable a CLI you have installed (Claude CLI, Codex CLI, Gemini CLI) or a local model.'
        }
  )
  checks.push(...cliChecks)

  // 3. Default provider
  const settings = await deps.settings()
  const chosen = settings.defaultProviderId ? providers.find((p) => p.id === settings.defaultProviderId) : undefined
  if (!settings.defaultProviderId) {
    checks.push({
      id: 'default-provider',
      label: 'Default provider',
      status: 'warn',
      detail: usable[0] ? `None chosen; the first usable provider (${usable[0].name}) is used.` : 'None chosen.',
      fix: 'Pick a default in Settings → Providers so runs behave the same every time.'
    })
  } else if (!chosen || !chosen.enabled || !usable.some((p) => p.id === chosen.id)) {
    checks.push({
      id: 'default-provider',
      label: 'Default provider',
      status: 'warn',
      detail: chosen ? `"${chosen.name}" is ${chosen.enabled ? 'not ready (missing key or command)' : 'disabled'}.` : 'The chosen default provider no longer exists.',
      fix: 'Choose another default, or finish setting this one up, in Settings → Providers.'
    })
  } else {
    checks.push({ id: 'default-provider', label: 'Default provider', status: 'ok', detail: `${chosen.name} is the default.` })
  }

  // 4. git
  const version = await deps.gitVersion().catch(() => null)
  checks.push(
    version
      ? { id: 'git', label: 'Git', status: 'ok', detail: version }
      : {
          id: 'git',
          label: 'Git',
          status: 'warn',
          detail: 'git was not found.',
          fix: 'Install git (for example `sudo apt install git` or `brew install git`) to use the Git panel and the {{diff}} variable.'
        }
  )

  // 5. Integrations (only the ones the user switched on)
  checks.push(...((await deps.integrations?.().catch(() => [])) ?? []))
  checks.push(...((await deps.devices?.().catch(() => [])) ?? []))

  // 6. Data directory
  try {
    await mkdir(deps.dataDir, { recursive: true })
    const probe = join(deps.dataDir, `.write-test-${randomBytes(4).toString('hex')}`)
    await writeFile(probe, 'ok', { mode: 0o600 })
    await rm(probe, { force: true })
    checks.push({ id: 'data-dir', label: 'Data folder', status: 'ok', detail: `${deps.dataDir} is writable.` })
  } catch (error) {
    checks.push({
      id: 'data-dir',
      label: 'Data folder',
      status: 'fail',
      detail: `${deps.dataDir} is not writable (${(error as NodeJS.ErrnoException).code ?? 'error'}).`,
      fix: 'Fix the folder permissions or free some disk space; runs and settings cannot be saved until this works.'
    })
  }

  return checks
}
