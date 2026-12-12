import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ObsidianVault } from '../src/shared/domain'
import { cleanObsidianVaults, newVaultId, obsidianFolderProblem, obsidianVaultsProblem } from '../src/shared/obsidian-helpers'
import { tempDir } from './helpers'
import { harness, type Harness } from './service-harness'

async function setVaults(h: Harness, vaults: ObsidianVault[], enabled = true): Promise<void> {
  const base = (await h.api.settings.get()).integrations
  await h.api.settings.set({ integrations: { ...base, obsidian: { enabled, vaults } } })
}

async function vaultDir(files: Record<string, string> = {}): Promise<string> {
  const dir = await tempDir('vault-')
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true })
    await writeFile(join(dir, path), text)
  }
  return dir
}

const statusOf = async (h: Harness) => (await h.api.integrations.status()).find((s) => s.kind === 'obsidian')

describe('Obsidian settings and status', () => {
  it('is off by default and has no credential to store', async () => {
    const h = await harness()
    expect(await statusOf(h)).toMatchObject({ kind: 'obsidian', enabled: false, configured: false, hasSecret: false })
    expect((await h.api.app.doctor()).some((c) => c.id === 'obsidian')).toBe(false)
    await expect(h.api.integrations.setSecret('obsidian', 'anything')).rejects.toThrow(/no token/i)
    expect(await statusOf(h)).toMatchObject({ hasSecret: false })
    expect(await h.api.integrations.clearSecret('obsidian')).toMatchObject({ kind: 'obsidian', hasSecret: false })
  })

  it('refuses a vault list that is not safe or not sensible, and says why', async () => {
    const h = await harness()
    const dir = await vaultDir()
    const vault = (extra: Partial<ObsidianVault> = {}): ObsidianVault => ({ id: 'notes', name: 'Notes', path: dir, ...extra })
    const cases: Array<[ObsidianVault[], RegExp]> = [
      [[vault({ path: 'relative/notes' })], /full path/],
      [[vault(), vault({ name: 'Again', path: join(dir, 'other') })], /id "notes"/],
      [[vault(), vault({ id: 'other', path: `${dir}/` })], /added twice/],
      [[vault({ inboxFolder: '../outside' })], /inbox folder of "Notes"/i],
      [[vault({ publishFolder: '.obsidian/plugins' })], /Hidden folders/],
      [[vault({ publishFolder: '/etc' })], /inside the vault/]
    ]
    for (const [vaults, message] of cases) await expect(setVaults(h, vaults), message.source).rejects.toThrow(message)
    expect((await h.api.settings.get()).integrations.obsidian.vaults).toEqual([])
  })

  it('stores the list tidied: no trailing slash, folders clean, ready values trimmed without repeats', async () => {
    const h = await harness()
    const dir = await vaultDir()
    await setVaults(h, [{ id: 'notes', name: '  Notes  ', path: `${dir}/`, publishFolder: ' Forgeloop/ ', inboxFolder: 'Tasks/Inbox/', readyValues: [' ready ', 'Ready', 'next', ''] }])
    expect((await h.api.settings.get()).integrations.obsidian).toEqual({
      enabled: true,
      vaults: [{ id: 'notes', name: 'Notes', path: dir, publishFolder: 'Forgeloop', inboxFolder: 'Tasks/Inbox', readyValues: ['ready', 'next'] }]
    })
  })

  it('reports a vault it can open, counts its notes on Test connection, and adds a setup row', async () => {
    const h = await harness()
    const dir = await vaultDir({ 'Tasks/a.md': '---\nstatus: ready\n---\nx', 'Tasks/b.md': 'plain', 'Other/c.md': 'elsewhere', '.obsidian/app.md': 'hidden' })
    await setVaults(h, [{ id: 'notes', name: 'Notes', path: dir, inboxFolder: 'Tasks' }])
    expect(await statusOf(h)).toMatchObject({ enabled: true, configured: true, hasSecret: false, warnings: [] })
    const tested = await h.api.integrations.test('obsidian')
    expect(tested.detail).toBe('Read Notes: 2 notes.')
    expect(await readFile(join(dir, 'Tasks/a.md'), 'utf8')).toContain('status: ready') // reading changed nothing
    expect((await h.api.app.doctor()).find((c) => c.id === 'obsidian')).toMatchObject({ status: 'ok' })
  })

  it('shows a vault whose folder is gone as a warning instead of failing', async () => {
    const h = await harness()
    const dir = await vaultDir()
    await setVaults(h, [{ id: 'gone', name: 'Gone', path: join(dir, 'missing') }])
    const status = await statusOf(h)
    expect(status).toMatchObject({ enabled: true, configured: false, warnings: ['The folder of "Gone" was not found.'] })
    expect((await h.api.app.doctor()).find((c) => c.id === 'obsidian')).toMatchObject({ status: 'warn' })
    // an unrelated setting still saves while the folder is missing
    await expect(h.api.settings.set({ checkForUpdates: false })).resolves.toBeDefined()
  })

  it('has nothing to switch on without a vault', async () => {
    const h = await harness()
    await setVaults(h, [])
    expect(await statusOf(h)).toMatchObject({ enabled: true, configured: false, detail: 'No vault is added yet.' })
  })
})

describe('a project and its vault', () => {
  it('may pick a listed vault, not an unknown one, and keeps one that was removed later', async () => {
    const h = await harness()
    const dir = await vaultDir()
    await setVaults(h, [{ id: 'notes', name: 'Notes', path: dir }])
    const project = await h.api.projects.createFromFolder(await tempDir('aif-prj-'))

    await expect(h.api.projects.save({ ...project, obsidianVaultId: 'nope' })).rejects.toThrow(/not in Settings/)
    const saved = await h.api.projects.save({ ...project, obsidianVaultId: 'notes' })
    expect(saved.obsidianVaultId).toBe('notes')

    await setVaults(h, [])
    const renamed = await h.api.projects.save({ ...saved, name: 'Renamed' })
    expect(renamed).toMatchObject({ name: 'Renamed', obsidianVaultId: 'notes' })
    await expect(h.api.projects.save({ ...saved, obsidianVaultId: 'other' })).rejects.toThrow(/not in Settings/)
  })
})

describe('the shared vault rules', () => {
  it('judge folders the same way everywhere', () => {
    expect(obsidianFolderProblem('')).toBeUndefined()
    expect(obsidianFolderProblem('Tasks/Inbox/')).toBeUndefined()
    for (const bad of ['..', 'a/../b', '/abs', '.obsidian', 'a/.git', 'a\\b', 'a//b']) expect(obsidianFolderProblem(bad), bad).toBeTruthy()
    expect(obsidianFolderProblem('x'.repeat(401))).toMatch(/too long/)
  })

  it('make ids and clean lists', () => {
    expect(newVaultId('My Notes!', [])).toBe('my-notes')
    expect(newVaultId('My Notes!', ['my-notes'])).toBe('my-notes-2')
    expect(newVaultId('???', [])).toBe('vault')
    expect(obsidianVaultsProblem([{ id: 'a', name: 'A', path: '/x' }, { id: 'b', name: 'B', path: '/x/' }])).toMatch(/twice/)
    expect(obsidianVaultsProblem([{ id: 'a', name: 'A', path: 'C:\\Users\\me\\vault' }])).toBeUndefined()
    expect(cleanObsidianVaults([{ id: 'a', name: ' A ', path: '/x//', readyValues: [] }])).toEqual([{ id: 'a', name: 'A', path: '/x' }])
    expect(cleanObsidianVaults([{ id: 'r', name: 'Root', path: '/' }])[0]?.path).toBe('/')
  })
})
