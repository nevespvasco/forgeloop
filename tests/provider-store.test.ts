import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isProviderAdded, listedProviders, ProviderConfigSchema } from '../src/shared/domain'
import { PRESET_PROVIDERS } from '../src/core/providers/presets'
import { ProviderStore } from '../src/core/store/stores'
import { tempDir } from './helpers'

const byId = (list: { id: string; added?: boolean }[]) => Object.fromEntries(list.map((p) => [p.id, p.added]))

describe('providers in the list and in the Add menu', () => {
  it('ships Claude in the list and the other presets for the Add menu', async () => {
    const store = new ProviderStore(join(await tempDir('aif-prov-'), 'providers.json'))
    expect(byId(await store.list())).toEqual({ anthropic: true, 'claude-cli': true, 'codex-cli': false, 'gemini-cli': false, openai: false, ollama: false })
  })

  it('adds a preset when it is saved with added, removes it again, and always lists custom providers', async () => {
    const store = new ProviderStore(join(await tempDir('aif-prov-'), 'providers.json'))
    const codex = PRESET_PROVIDERS.find((p) => p.id === 'codex-cli')!
    await store.save({ ...codex, added: true, enabled: true })
    expect(byId(await store.list())['codex-cli']).toBe(true)
    await store.save({ ...codex, added: false, enabled: false })
    expect(byId(await store.list())['codex-cli']).toBe(false)

    await store.save(ProviderConfigSchema.parse({ id: 'mine', name: 'Mine', kind: 'cli', command: 'x' }))
    const saved = await store.list()
    expect(saved.find((p) => p.id === 'mine')?.added).toBe(true)
    expect(listedProviders(saved).map((p) => p.id)).toEqual(['anthropic', 'claude-cli', 'mine'])
  })

  it('reads a file written before the flag existed: presets the user switched on stay, untouched ones leave the list', async () => {
    const dir = await tempDir('aif-prov-')
    const file = join(dir, 'providers.json')
    const legacy = PRESET_PROVIDERS.map(({ added: _added, ...p }) => (p.id === 'openai' ? { ...p, enabled: true } : p.id === 'claude-cli' ? { ...p, enabled: false } : p))
    await writeFile(file, JSON.stringify(legacy))
    expect(byId(await new ProviderStore(file).list())).toEqual({ anthropic: true, 'claude-cli': true, 'codex-cli': false, 'gemini-cli': false, openai: true, ollama: false })
  })

  it('treats a missing flag as added', () => {
    expect(isProviderAdded({})).toBe(true)
    expect(isProviderAdded({ added: false })).toBe(false)
  })
})

describe('edit args of CLI presets', () => {
  const claude = () => PRESET_PROVIDERS.find((p) => p.id === 'claude-cli')!

  it('ships edit args for the CLI presets', () => {
    for (const id of ['claude-cli', 'codex-cli', 'gemini-cli']) expect(PRESET_PROVIDERS.find((p) => p.id === id)?.editArgs?.length).toBeGreaterThan(0)
  })

  it('fills them in for a provider file saved before they existed', async () => {
    const file = join(await tempDir('aif-prov-'), 'providers.json')
    const { editArgs: _editArgs, ...old } = claude()
    await writeFile(file, JSON.stringify([old]))
    expect((await new ProviderStore(file).list()).find((p) => p.id === 'claude-cli')?.editArgs).toEqual(claude().editArgs)
  })

  it('keeps what the user set, including an empty list that keeps the tool read-only', async () => {
    const store = new ProviderStore(join(await tempDir('aif-prov-'), 'providers.json'))
    await store.save({ ...claude(), editArgs: [] })
    expect((await store.list()).find((p) => p.id === 'claude-cli')?.editArgs).toEqual([])
    await store.save({ ...claude(), editArgs: ['--mine'] })
    expect((await store.list()).find((p) => p.id === 'claude-cli')?.editArgs).toEqual(['--mine'])
  })
})
