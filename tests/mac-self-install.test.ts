import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { InPlaceInstallUnavailable } from '../src/core/updates'
import {
  bundleOf,
  cannotSelfInstall,
  installMacUpdate,
  plistString,
  signedForSquirrel,
  type MacInstallDeps
} from '../src/main/mac-self-install'

const plist = (id: string, version: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n<key>CFBundleIdentifier</key>\n<string>${id}</string>\n<key>CFBundleShortVersionString</key>\n<string>${version}</string>\n</dict></plist>\n`

async function makeBundle(path: string, id: string, version: string, marker: string): Promise<void> {
  await mkdir(join(path, 'Contents', 'MacOS'), { recursive: true })
  await writeFile(join(path, 'Contents', 'Info.plist'), plist(id, version))
  await writeFile(join(path, 'Contents', 'MacOS', 'Forgeloop'), marker)
}

let root: string
let apps: string
let bundle: string

/** A `ditto` that "extracts" by building the given bundles into the destination; records every call. */
function fakeDitto(contents: Array<{ name: string; id: string; version: string }>, calls: string[][] = []): MacInstallDeps {
  return {
    async run(file, args) {
      calls.push([file, ...args])
      if (file.endsWith('ditto')) {
        const dest = args[args.length - 1]!
        await mkdir(dest, { recursive: true })
        for (const c of contents) await makeBundle(join(dest, c.name), c.id, c.version, `new ${c.version}`)
        return ''
      }
      throw new Error(`unexpected ${file}`)
    }
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mac-install-'))
  apps = join(root, 'Applications')
  bundle = join(apps, 'Forgeloop.app')
  await makeBundle(bundle, 'dev.forgeloop.app', '0.13.0', 'old 0.13.0')
})

afterEach(async () => {
  await chmod(apps, 0o755).catch(() => undefined)
  await rm(root, { recursive: true, force: true })
})

describe('installMacUpdate (ADR-0081)', () => {
  it('swaps the bundle for the one in the zip and leaves nothing behind', async () => {
    const calls: string[][] = []
    await installMacUpdate({ bundle, zip: '/tmp/u.zip', version: '0.14.0' }, fakeDitto([{ name: 'Forgeloop.app', id: 'dev.forgeloop.app', version: '0.14.0' }], calls))
    expect(await readFile(join(bundle, 'Contents', 'MacOS', 'Forgeloop'), 'utf8')).toBe('new 0.14.0')
    expect(await readdir(apps)).toEqual(['Forgeloop.app'])
    // ditto gets separate arguments, `--` before the paths
    expect(calls[0]?.slice(0, 5)).toEqual(['/usr/bin/ditto', '-x', '-k', '--', '/tmp/u.zip'])
  })

  it('refuses a different app, a different version, or more than one app, and keeps the old bundle', async () => {
    const cases = [
      [{ name: 'Forgeloop.app', id: 'com.someone.else', version: '0.14.0' }],
      [{ name: 'Forgeloop.app', id: 'dev.forgeloop.app', version: '0.13.9' }],
      [
        { name: 'Forgeloop.app', id: 'dev.forgeloop.app', version: '0.14.0' },
        { name: 'Other.app', id: 'dev.forgeloop.app', version: '0.14.0' }
      ],
      [{ name: 'Forgeloop', id: 'dev.forgeloop.app', version: '0.14.0' }]
    ]
    for (const contents of cases) {
      await expect(installMacUpdate({ bundle, zip: 'u.zip', version: '0.14.0' }, fakeDitto(contents))).rejects.toThrow()
      expect(await readFile(join(bundle, 'Contents', 'MacOS', 'Forgeloop'), 'utf8')).toBe('old 0.13.0')
      expect(await readdir(apps)).toEqual(['Forgeloop.app'])
    }
  })

  it('keeps the old bundle when extracting fails', async () => {
    const deps: MacInstallDeps = { run: async () => Promise.reject(new Error('ditto failed: bad zip')) }
    await expect(installMacUpdate({ bundle, zip: 'u.zip', version: '0.14.0' }, deps)).rejects.toThrow('bad zip')
    expect(await readdir(apps)).toEqual(['Forgeloop.app'])
  })

  it('says the download page is the way when it cannot write next to the app', async () => {
    if (process.getuid?.() === 0) return // root writes anywhere
    await chmod(apps, 0o555)
    const error = await installMacUpdate({ bundle, zip: 'u.zip', version: '0.14.0' }, fakeDitto([])).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(InPlaceInstallUnavailable)
  })

  it('never replaces a copy run from the disk image or App Translocation', async () => {
    expect(cannotSelfInstall('/Volumes/Forgeloop 0.13.0/Forgeloop.app')).toMatch(/disk image/)
    expect(cannotSelfInstall('/private/var/folders/x/AppTranslocation/ABC/d/Forgeloop.app')).toMatch(/translocated/)
    expect(cannotSelfInstall('/Applications/Forgeloop.app')).toBeUndefined()
    const error = await installMacUpdate({ bundle: '/Volumes/Forgeloop/Forgeloop.app', zip: 'u.zip', version: '1.0.0' }, fakeDitto([])).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(InPlaceInstallUnavailable)
  })

  it('clears leftovers of an interrupted install, but never one that still holds the previous app', async () => {
    await mkdir(join(apps, '.forgeloop-update-stale', 'unpacked'), { recursive: true })
    await mkdir(join(apps, '.forgeloop-update-keep', 'previous.app'), { recursive: true })
    await installMacUpdate({ bundle, zip: 'u.zip', version: '0.14.0' }, fakeDitto([{ name: 'Forgeloop.app', id: 'dev.forgeloop.app', version: '0.14.0' }]))
    expect((await readdir(apps)).sort()).toEqual(['.forgeloop-update-keep', 'Forgeloop.app'])
  })
})

describe('mac self-install helpers', () => {
  it('finds the bundle of the running executable', () => {
    expect(bundleOf('/Applications/Forgeloop.app/Contents/MacOS/Forgeloop')).toBe('/Applications/Forgeloop.app')
    expect(bundleOf('/usr/lib/forgeloop/forgeloop')).toBeUndefined()
  })

  it('reads one string of an XML property list', () => {
    const text = plist('dev.forgeloop.app', '1.2.3')
    expect(plistString(text, 'CFBundleIdentifier')).toBe('dev.forgeloop.app')
    expect(plistString(text, 'CFBundleShortVersionString')).toBe('1.2.3')
    expect(plistString(text, 'Missing')).toBeUndefined()
  })

  it('lets Squirrel install only into a Developer ID-signed app; any doubt means self-install', async () => {
    const answer = (text: string): MacInstallDeps => ({ run: async () => text })
    expect(await signedForSquirrel('/A.app', answer('Executable=/A\nAuthority=Developer ID Application: Someone (TEAM)\n'))).toBe(true)
    expect(await signedForSquirrel('/A.app', answer('Executable=/A\nSignature=adhoc\n'))).toBe(false)
    expect(await signedForSquirrel('/A.app', { run: async () => Promise.reject(new Error('code object is not signed at all')) })).toBe(false)
  })
})
