import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  APP_NAME,
  keychainNameFor,
  LEGACY_APP_NAME,
  migrateUserData,
  MIGRATION_MARKER
} from '../src/core/store/user-data-migration'
import { tempDir } from './helpers'

async function legacyInstall(appData: string): Promise<string> {
  const legacy = join(appData, LEGACY_APP_NAME)
  await mkdir(join(legacy, 'data/runs'), { recursive: true })
  await mkdir(join(legacy, 'Local Storage/leveldb'), { recursive: true })
  await mkdir(join(legacy, 'Cache/Cache_Data'), { recursive: true })
  await writeFile(join(legacy, 'data/factories.json'), '[{"id":"f1"}]')
  await writeFile(join(legacy, 'data/secrets.json'), '{"provider:openai":"djEwAAAA"}')
  await writeFile(join(legacy, 'data/runs/r1.json'), '{"id":"r1"}')
  await writeFile(join(legacy, 'window-state.json'), '{"maximized":true}')
  await writeFile(join(legacy, 'Local State'), '{"os_crypt":{}}')
  await writeFile(join(legacy, 'Local Storage/leveldb/000003.log'), 'ai-factory.theme=dark')
  await writeFile(join(legacy, 'Cache/Cache_Data/blob'), 'x'.repeat(1000))
  await symlink('myhost-12345', join(legacy, 'SingletonLock'))
  return legacy
}

describe('migrateUserData', () => {
  it('starts fresh when there is no old folder', async () => {
    const appData = await tempDir()
    const result = migrateUserData(appData)
    expect(result).toEqual({ status: 'fresh', userDataDir: join(appData, APP_NAME) })
    expect(readdirSync(appData)).toEqual([])
  })

  it('copies the old folder, keeps the old one intact and records where it came from', async () => {
    const appData = await tempDir()
    const legacy = await legacyInstall(appData)
    const result = migrateUserData(appData, { now: () => 42 })
    const target = join(appData, APP_NAME)
    expect(result).toEqual({ status: 'migrated', userDataDir: target })

    expect(await readFile(join(target, 'data/factories.json'), 'utf8')).toBe('[{"id":"f1"}]')
    expect(await readFile(join(target, 'data/secrets.json'), 'utf8')).toBe('{"provider:openai":"djEwAAAA"}')
    expect(await readFile(join(target, 'data/runs/r1.json'), 'utf8')).toBe('{"id":"r1"}')
    expect(await readFile(join(target, 'window-state.json'), 'utf8')).toBe('{"maximized":true}')
    expect(await readFile(join(target, 'Local State'), 'utf8')).toBe('{"os_crypt":{}}')
    expect(await readFile(join(target, 'Local Storage/leveldb/000003.log'), 'utf8')).toContain('ai-factory.theme')
    // Caches and the old process's single-instance lock are not carried over.
    expect(existsSync(join(target, 'Cache'))).toBe(false)
    expect(() => lstatSync(join(target, 'SingletonLock'))).toThrow()

    const marker = JSON.parse(readFileSync(join(target, MIGRATION_MARKER), 'utf8'))
    expect(marker).toEqual({ from: LEGACY_APP_NAME, migratedAt: 42, keychainName: LEGACY_APP_NAME })

    // The old folder is untouched, and no staging folder is left behind.
    expect(readFileSync(join(legacy, 'data/factories.json'), 'utf8')).toBe('[{"id":"f1"}]')
    expect(lstatSync(join(legacy, 'SingletonLock')).isSymbolicLink()).toBe(true)
    expect(readdirSync(appData).sort()).toEqual([APP_NAME, LEGACY_APP_NAME].sort())
  })

  it('leaves an existing new folder alone, even when the old one is still there', async () => {
    const appData = await tempDir()
    await legacyInstall(appData)
    await mkdir(join(appData, APP_NAME, 'data'), { recursive: true })
    await writeFile(join(appData, APP_NAME, 'data/factories.json'), '[]')
    expect(migrateUserData(appData)).toEqual({ status: 'existing', userDataDir: join(appData, APP_NAME) })
    expect(readFileSync(join(appData, APP_NAME, 'data/factories.json'), 'utf8')).toBe('[]')
    expect(existsSync(join(appData, APP_NAME, MIGRATION_MARKER))).toBe(false)
  })

  it('runs once: the second start finds the new folder', async () => {
    const appData = await tempDir()
    await legacyInstall(appData)
    expect(migrateUserData(appData).status).toBe('migrated')
    expect(migrateUserData(appData).status).toBe('existing')
  })

  it('copies links inside the old folder as links, without following them', async () => {
    const appData = await tempDir()
    const outside = await tempDir()
    await writeFile(join(outside, 'secret.txt'), 'TOP SECRET')
    const legacy = await legacyInstall(appData)
    await symlink(outside, join(legacy, 'data/elsewhere'))
    migrateUserData(appData)
    const copied = join(appData, APP_NAME, 'data/elsewhere')
    expect(lstatSync(copied).isSymbolicLink()).toBe(true)
    expect(readlinkSync(copied)).toBe(outside)
  })

  it('follows the old folder itself when it is a link (dotfile setups)', async () => {
    const appData = await tempDir()
    const real = await tempDir()
    await mkdir(join(real, 'data'))
    await writeFile(join(real, 'data/factories.json'), '[{"id":"linked"}]')
    await symlink(real, join(appData, LEGACY_APP_NAME))
    expect(migrateUserData(appData).status).toBe('migrated')
    const target = join(appData, APP_NAME)
    expect(lstatSync(target).isDirectory()).toBe(true)
    expect(readFileSync(join(target, 'data/factories.json'), 'utf8')).toBe('[{"id":"linked"}]')
  })

  it('falls back to the old folder when the copy fails, and leaves nothing half-copied', async () => {
    if (process.getuid?.() === 0) return // root reads everything, so the failure cannot be provoked
    const appData = await tempDir()
    const legacy = await legacyInstall(appData)
    await writeFile(join(legacy, 'data/unreadable.json'), '{}')
    await chmod(join(legacy, 'data/unreadable.json'), 0o000)
    try {
      const result = migrateUserData(appData)
      expect(result.status).toBe('failed')
      expect(result.userDataDir).toBe(legacy)
      expect(result.error).toBeTruthy()
      expect(readdirSync(appData)).toEqual([LEGACY_APP_NAME])
    } finally {
      await chmod(join(legacy, 'data/unreadable.json'), 0o600)
    }
    // Fixed on the next start.
    expect(migrateUserData(appData).status).toBe('migrated')
  })
})

describe('keychainNameFor', () => {
  it('uses the new name for a fresh install', async () => {
    const appData = await tempDir()
    expect(keychainNameFor(join(appData, APP_NAME))).toBe(APP_NAME)
  })

  it('keeps the old keychain entry for a carried-over install', async () => {
    const appData = await tempDir()
    await legacyInstall(appData)
    const { userDataDir } = migrateUserData(appData)
    expect(keychainNameFor(userDataDir)).toBe(LEGACY_APP_NAME)
  })

  it('uses the old entry while running on the old folder after a failed copy', async () => {
    const appData = await tempDir()
    expect(keychainNameFor(join(appData, LEGACY_APP_NAME))).toBe(LEGACY_APP_NAME)
  })

  it('ignores a marker naming anything else', async () => {
    const appData = await tempDir()
    const dir = join(appData, APP_NAME)
    await mkdir(dir)
    await writeFile(join(dir, MIGRATION_MARKER), JSON.stringify({ keychainName: 'Chrome' }))
    expect(keychainNameFor(dir)).toBe(APP_NAME)
    await writeFile(join(dir, MIGRATION_MARKER), 'not json')
    expect(keychainNameFor(dir)).toBe(APP_NAME)
  })
})
