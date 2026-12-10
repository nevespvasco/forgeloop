import { execFile } from 'node:child_process'
import { lstat, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { InPlaceInstallUnavailable } from '@core/updates'

/**
 * Installing a downloaded macOS update without Squirrel, for a build that is not signed with a Developer ID (ADR-0081).
 *
 * Squirrel refuses to update an app without a Developer ID signature, so an unsigned copy swaps its own bundle: the zip
 * electron-updater downloaded and checked against the sha512 in `latest-mac.yml` is extracted with `ditto` (an argument
 * vector, never a shell) into a fresh folder next to the bundle, checked (one real `.app` folder, the same bundle id, the
 * version the feed promised), then moved into place with the old bundle kept until the new one is there. Nothing asks for
 * a password: a folder the user cannot write, a copy run from the disk image or from App Translocation, or any failure
 * leaves the installed app as it was and the update goes to the download page instead.
 *
 * No Electron import, so the steps are tested with temp folders and a fake `ditto`.
 */

export interface MacInstallDeps {
  /** Runs a program with separate arguments; resolves with its stdout, rejects when it fails. */
  run(file: string, args: readonly string[]): Promise<string>
}

export interface MacInstallRequest {
  /** The running app's bundle, e.g. `/Applications/Forgeloop.app`. */
  bundle: string
  /** The zip electron-updater downloaded and verified. */
  zip: string
  /** The version the feed announced; the extracted bundle must say the same. */
  version: string
}

const STAGING_PREFIX = '.forgeloop-update-'
const PLIST_LIMIT = 1024 * 1024
const DITTO = '/usr/bin/ditto'
const PLUTIL = '/usr/bin/plutil'
const CODESIGN = '/usr/bin/codesign'

export const realMacDeps: MacInstallDeps = {
  run: (file, args) =>
    new Promise((ok, fail) => {
      execFile(file, [...args], { timeout: 120_000, maxBuffer: 4 * 1024 * 1024, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } }, (error, stdout, stderr) => {
        if (error) fail(new Error(`${basename(file)} failed: ${String(stderr || error.message).trim().slice(0, 300)}`))
        else ok(`${stdout}${stderr}`)
      })
    })
}

/** The `.app` folder that holds an executable inside `Contents/MacOS`, or undefined when the app is not run from a bundle. */
export function bundleOf(execPath: string): string | undefined {
  const bundle = resolve(execPath, '..', '..', '..')
  return bundle.endsWith('.app') && basename(dirname(execPath)) === 'MacOS' ? bundle : undefined
}

/** True when Squirrel can install updates: the bundle carries a Developer ID signature. Any doubt counts as not signed. */
export async function signedForSquirrel(bundle: string, deps: MacInstallDeps = realMacDeps): Promise<boolean> {
  try {
    // codesign writes the details to stderr; `run` returns both streams.
    const out = await deps.run(CODESIGN, ['--display', '--verbose=2', '--', bundle])
    return /^Authority=Developer ID Application:/m.test(out)
  } catch {
    return false
  }
}

/** One value of an XML property list, read without a parser; undefined when the key is missing. */
export function plistString(xml: string, key: string): string | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`<key>${escaped}</key>\\s*<string>([^<]{0,200})</string>`).exec(xml)
  return match?.[1]?.trim()
}

async function bundleInfo(bundle: string, deps: MacInstallDeps): Promise<{ id?: string; version?: string }> {
  const file = join(bundle, 'Contents', 'Info.plist')
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size > PLIST_LIMIT) throw new Error('the update has no readable Info.plist')
  let text = await readFile(file, 'utf8')
  // A binary property list is turned into XML by the system tool; the text is only searched, never run.
  if (text.startsWith('bplist')) text = await deps.run(PLUTIL, ['-convert', 'xml1', '-o', '-', '--', file])
  return { id: plistString(text, 'CFBundleIdentifier'), version: plistString(text, 'CFBundleShortVersionString') }
}

/** Why this copy cannot replace itself, or undefined when it can try. */
export function cannotSelfInstall(bundle: string): string | undefined {
  if (bundle.includes('/AppTranslocation/')) return 'the app is running from a translocated copy: move it to Applications first'
  if (bundle.startsWith('/Volumes/')) return 'the app is running from the disk image: copy it to Applications first'
  return undefined
}

/** Leftovers of an install that stopped half-way (the app quit or crashed between the steps). */
async function removeStaleStaging(parent: string): Promise<void> {
  let names: string[] = []
  try {
    names = await readdir(parent)
  } catch {
    return
  }
  for (const name of names) {
    if (!name.startsWith(STAGING_PREFIX)) continue
    const dir = join(parent, name)
    // A folder still holding a previous app is the one copy left after a failed rollback: never removed here.
    if (await lstat(join(dir, 'previous.app')).then(() => true, () => false)) continue
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Replace `bundle` with the app inside `zip`. Resolves once the new bundle is in place (the caller relaunches); rejects
 * with a display-safe reason and leaves the old bundle where it was when anything goes wrong.
 */
export async function installMacUpdate(request: MacInstallRequest, deps: MacInstallDeps = realMacDeps): Promise<void> {
  const { bundle, zip, version } = request
  const blocked = cannotSelfInstall(bundle)
  if (blocked) throw new InPlaceInstallUnavailable(blocked)
  const parent = dirname(bundle)
  await removeStaleStaging(parent)

  const current = await bundleInfo(bundle, deps)
  if (!current.id) throw new Error('could not read the installed app\'s bundle id')

  // Next to the bundle, so the final move is a rename on the same volume. mkdtemp makes it 0700.
  let staging: string
  try {
    staging = await mkdtemp(join(parent, STAGING_PREFIX))
  } catch {
    throw new InPlaceInstallUnavailable(`Forgeloop cannot write to ${parent}`)
  }
  let keepStaging = false
  try {
    const unpacked = join(staging, 'unpacked')
    await deps.run(DITTO, ['-x', '-k', '--', zip, unpacked])

    const entries = (await readdir(unpacked)).filter((name) => name !== '__MACOSX')
    const name = entries.length === 1 ? entries[0]! : undefined
    if (!name || !name.endsWith('.app')) throw new Error('the update does not hold exactly one app')
    const fresh = join(unpacked, name)
    if (!(await lstat(fresh)).isDirectory()) throw new Error('the app in the update is not a folder')

    const next = await bundleInfo(fresh, deps)
    if (next.id !== current.id) throw new Error('the update is a different app')
    if (next.version !== version) throw new Error(`the update says version ${next.version ?? 'unknown'}, not ${version}`)

    // Swap: the old bundle steps aside inside the staging folder, the new one takes its place; put back on failure.
    const old = join(staging, 'previous.app')
    await rename(bundle, old)
    try {
      await rename(fresh, bundle)
    } catch (error) {
      try {
        await rename(old, bundle)
      } catch {
        // Never delete the only copy: the old app stays in the staging folder for the user to move back.
        keepStaging = true
        throw new Error(`the update could not be moved into place; the previous app is in ${old}`)
      }
      throw error
    }
  } catch (error) {
    if (!keepStaging) await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    const reason = error instanceof Error ? error.message : String(error)
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'EACCES' || code === 'EPERM') throw new InPlaceInstallUnavailable('macOS did not allow the app to replace itself')
    throw error instanceof Error ? error : new Error(reason)
  }
  // The running process keeps its files open; the old bundle can go now.
  await rm(staging, { recursive: true, force: true }).catch(() => undefined)
}
