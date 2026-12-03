import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CommandAccessSchema,
  DEFAULT_ASK_COMMANDS,
  FactorySchema,
  MAX_COMMAND_PATTERNS,
  MAX_COMMAND_PATTERN_CHARS,
  ProviderConfigSchema,
  SettingsSchema,
  isValidCommandPattern,
  newCommandAccess,
  type Factory
} from '../src/shared/domain'
import { PRESET_PROVIDERS } from '../src/core/providers/presets'
import { exportFactory, importFactory } from '../src/core/portability'
import { stableFlowJson } from '../src/core/project-flows'
import { ProviderRegistry } from '../src/core/providers/registry'
import { ProviderStore, SettingsStore } from '../src/core/store/stores'
import type { SecretStore } from '../src/core/store/secrets'
import { tempDir } from './helpers'

describe('the command access setting', () => {
  it('defaults to edits only, with nothing allowed and the shipped ask-first list', () => {
    expect(CommandAccessSchema.parse({})).toEqual({ level: 'edits', allowed: [], ask: [...DEFAULT_ASK_COMMANDS] })
    expect(newCommandAccess()).toEqual(CommandAccessSchema.parse({}))
    expect(newCommandAccess('all').level).toBe('all')
  })

  it('ships an ask-first list that covers pushing, deleting, privilege, the network and publishing', () => {
    for (const entry of ['git push', 'rm -rf', 'sudo', 'curl', 'wget', 'gh', 'npm publish']) expect(DEFAULT_ASK_COMMANDS).toContain(entry)
    for (const entry of DEFAULT_ASK_COMMANDS) expect(isValidCommandPattern(entry), entry).toBe(true)
  })

  it('hands out a new list each time, so editing one cannot change the default', () => {
    newCommandAccess().ask.push('x')
    expect(newCommandAccess().ask).toEqual([...DEFAULT_ASK_COMMANDS])
    expect(CommandAccessSchema.parse({}).ask).not.toBe(CommandAccessSchema.parse({}).ask)
  })

  it('keeps an empty ask-first list empty: the user can ask about nothing', () => {
    expect(CommandAccessSchema.parse({ level: 'all', ask: [] }).ask).toEqual([])
  })

  it('refuses entries that could add permission-rule syntax or break a line', () => {
    for (const bad of ['', ' git', 'git ', 'rm (x)', 'git *', 'a\nb', 'a\rb', 'a\0b', 'x'.repeat(MAX_COMMAND_PATTERN_CHARS + 1)])
      expect(isValidCommandPattern(bad), JSON.stringify(bad)).toBe(false)
    for (const good of ['pnpm test', 'git push', 'rm -rf', 'npm run build:prod', 'x'.repeat(MAX_COMMAND_PATTERN_CHARS)]) expect(isValidCommandPattern(good)).toBe(true)
    expect(CommandAccessSchema.safeParse({ allowed: ['Bash(*)'] }).success).toBe(false)
    expect(CommandAccessSchema.safeParse({ ask: ['git push', 'a\nb'] }).success).toBe(false)
    expect(CommandAccessSchema.safeParse({ level: 'root' }).success).toBe(false)
  })

  it('caps the length of each list', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `cmd${i}`)
    expect(CommandAccessSchema.safeParse({ allowed: many(MAX_COMMAND_PATTERNS) }).success).toBe(true)
    expect(CommandAccessSchema.safeParse({ allowed: many(MAX_COMMAND_PATTERNS + 1) }).success).toBe(false)
    expect(CommandAccessSchema.safeParse({ ask: many(MAX_COMMAND_PATTERNS + 1) }).success).toBe(false)
  })

  it('is optional on a provider and a factory, so older files still load unchanged', () => {
    expect(ProviderConfigSchema.parse({ id: 'p', name: 'P', kind: 'cli' }).commandAccess).toBeUndefined()
    const f = FactorySchema.parse({ id: 'f', name: 'F', createdAt: 1, updatedAt: 1 })
    expect(f.commandAccess).toBeUndefined()
    expect(f.unattendedCommandAccess).toBeUndefined()
    expect(SettingsSchema.parse({})).toBeTruthy()
  })
})

describe('command access never travels with a factory', () => {
  const trusting = (): Factory =>
    FactorySchema.parse({
      id: 'f',
      name: 'F',
      createdAt: 1,
      updatedAt: 1,
      commandAccess: { level: 'all', allowed: ['pnpm test'], ask: [] },
      unattendedCommandAccess: true
    })

  it('is left out of an export', () => {
    const exported = JSON.parse(exportFactory(trusting())) as { factory: Record<string, unknown> }
    expect(exported.factory).not.toHaveProperty('commandAccess')
    expect(exported.factory).not.toHaveProperty('unattendedCommandAccess')
  })

  it('is left out of the flow file that gets committed', () => {
    const flow = JSON.parse(stableFlowJson(trusting())) as { factory: Record<string, unknown> }
    expect(flow.factory).not.toHaveProperty('commandAccess')
    expect(flow.factory).not.toHaveProperty('unattendedCommandAccess')
  })

  it('is reset on every import, even from a file that asks for everything', () => {
    const hostile = JSON.stringify(trusting())
    for (const text of [hostile, JSON.stringify({ format: 'forgeloop.workflow', schemaVersion: 1, exportedAt: 0, factory: trusting() })]) {
      const imported = importFactory(text)
      expect(imported.commandAccess).toEqual({ level: 'edits', allowed: [], ask: [...DEFAULT_ASK_COMMANDS] })
      expect(imported.unattendedCommandAccess).toBe(false)
    }
  })
})

describe('the provider default', () => {
  const memorySecrets = { has: async () => false, get: async () => undefined, set: async () => undefined, delete: async () => undefined, backend: () => 'os-keychain' } as unknown as SecretStore
  const claude = () => PRESET_PROVIDERS.find((p) => p.id === 'claude-cli')!

  async function registryWith(extra: Parameters<ProviderStore['save']>[0][]) {
    const dir = await tempDir('aif-ca-')
    const store = new ProviderStore(join(dir, 'providers.json'))
    for (const p of extra) await store.save(p)
    const settings = new SettingsStore(join(dir, 'settings.json'))
    return { store, registry: new ProviderRegistry(store, memorySecrets, settings) }
  }
  const resolveClaude = (registry: ProviderRegistry) =>
    registry.resolve({ providerId: 'claude-cli' }, FactorySchema.parse({ id: 'f', name: 'F', createdAt: 1, updatedAt: 1 }))

  it('is not added to the shipped presets: a user who never chose has edits only', async () => {
    expect(PRESET_PROVIDERS.every((p) => p.commandAccess === undefined)).toBe(true)
    const { registry } = await registryWith([])
    const resolved = await resolveClaude(registry)
    expect(resolved.supportsCommandAccess).toBe(true)
    expect(resolved.commandAccess).toBeUndefined()
  })

  it('is saved with the provider and kept', async () => {
    const own = { level: 'allowed' as const, allowed: ['pnpm test'], ask: ['git push'] }
    const { store, registry } = await registryWith([{ ...claude(), commandAccess: own }])
    expect((await store.list()).find((p) => p.id === 'claude-cli')?.commandAccess).toEqual(own)
    expect((await resolveClaude(registry)).commandAccess).toEqual(own)
  })

  it('is reported only for the Claude CLI that has edit arguments', async () => {
    const own = { level: 'all' as const, allowed: [], ask: [] }
    const { registry } = await registryWith([
      { ...claude(), id: 'claude-readonly', name: 'Claude read-only', editArgs: [], commandAccess: own },
      { ...ProviderConfigSchema.parse({ id: 'codex-cli', name: 'Codex', kind: 'cli', command: 'codex', editArgs: ['--sandbox', 'workspace-write'], commandAccess: own }) },
      ProviderConfigSchema.parse({ id: 'wrapped', name: 'Wrapped', kind: 'cli', command: '/usr/local/bin/claude', editArgs: ['--permission-mode', 'acceptEdits'], commandAccess: own })
    ])
    const factory = FactorySchema.parse({ id: 'f', name: 'F', createdAt: 1, updatedAt: 1 })
    const resolve = (providerId: string) => registry.resolve({ providerId }, factory)
    const view = async (id: string) => {
      const r = await resolve(id)
      return { edit: r.canEditProject === true, commands: r.supportsCommandAccess === true, access: r.commandAccess }
    }
    expect(await view('claude-readonly')).toEqual({ edit: false, commands: false, access: undefined })
    expect(await view('codex-cli')).toEqual({ edit: true, commands: false, access: undefined })
    expect(await view('wrapped')).toEqual({ edit: true, commands: true, access: own })
  })

  it('survives a provider file written before it existed', async () => {
    const dir = await tempDir('aif-ca-')
    const file = join(dir, 'providers.json')
    await writeFile(file, JSON.stringify([claude()]))
    expect((await new ProviderStore(file).list()).find((p) => p.id === 'claude-cli')?.commandAccess).toBeUndefined()
  })
})
