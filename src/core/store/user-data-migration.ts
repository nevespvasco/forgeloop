/**
 * Carrying an install over from the app's previous name (ADR-0026).
 *
 * Electron keeps everything (our `data/` folder, window state, the renderer's localStorage, the encryption key's
 * local state) in one per-user folder named after the app. When the app was renamed, that folder name changed too, so on
 * the first start under the new name the old folder is copied over. It is copied, not moved: the old folder stays as
 * it was, so nothing is lost if the copy is interrupted or the old version is still installed.
 *
 * Synchronous on purpose: it must finish before Electron reads the user data folder, which happens right after the main
 * script's top level returns.
 */
import { cpSync, existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export const APP_NAME = 'Forgeloop'
/** The name the app had up to 0.3.x. Used only to find and carry over an existing install. */
export const LEGACY_APP_NAME = 'AI Factory'
/** Written into the new folder by the migration; its presence means "this install came from the old name". */
export const MIGRATION_MARKER = 'migrated-from.json'

/**
 * Top-level entries of the old folder that are not copied: Chromium caches (rebuilt on demand) and the single-instance
 * lock files, which point at the old process and would make the new one think it is already running.
 */
const SKIPPED_ENTRIES = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GrShaderCache',
  'ShaderCache',
  'Crashpad',
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket'
])

export interface UserDataMigration {
  /**
   * `fresh`: no old folder, nothing to do. `existing`: the new folder is already there (normal start).
   * `migrated`: the old folder was just copied. `failed`: the copy failed and the old folder is used as is for this start.
   */
  status: 'fresh' | 'existing' | 'migrated' | 'failed'
  /** The folder the app must use as its user data folder for this start. */
  userDataDir: string
  error?: string
}

interface MigrationMarker {
  from: string
  migratedAt: number
  /** The name the OS keychain entry for saved secrets was created under (see `keychainNameFor`). */
  keychainName: string
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * Makes sure `<appData>/<to>` exists with the user's data in it, copying `<appData>/<from>` when only the old one exists.
 * Never touches the old folder and never overwrites an existing new folder.
 */
export function migrateUserData(
  appDataDir: string,
  options: { from?: string; to?: string; now?: () => number } = {}
): UserDataMigration {
  const from = options.from ?? LEGACY_APP_NAME
  const to = options.to ?? APP_NAME
  const target = join(appDataDir, to)
  const legacy = join(appDataDir, from)
  if (existsSync(target)) return { status: 'existing', userDataDir: target }
  if (!isDirectory(legacy)) return { status: 'fresh', userDataDir: target }

  // Copy into a staging folder and rename it into place, so the new folder either holds a complete copy or does not exist.
  const staging = join(appDataDir, `.${to}.migrating-${process.pid}`)
  try {
    rmSync(staging, { recursive: true, force: true })
    // The old folder itself may be a symlink (dotfile setups): copy what it points at. Inside it, links stay links.
    const source = realpathSync(legacy)
    cpSync(source, staging, {
      recursive: true,
      verbatimSymlinks: true,
      preserveTimestamps: true,
      errorOnExist: true,
      force: false,
      filter: (src) => !(dirname(src) === source && SKIPPED_ENTRIES.has(basename(src)))
    })
    const marker: MigrationMarker = { from, migratedAt: (options.now ?? Date.now)(), keychainName: from }
    writeFileSync(join(staging, MIGRATION_MARKER), JSON.stringify(marker, null, 2) + '\n', { mode: 0o600 })
    try {
      renameSync(staging, target)
    } catch (error) {
      // Another instance won the race and already put a complete copy in place: use it.
      if (existsSync(target)) {
        rmSync(staging, { recursive: true, force: true })
        return { status: 'existing', userDataDir: target }
      }
      throw error
    }
    return { status: 'migrated', userDataDir: target }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    // Keep working on the old folder rather than starting empty; the copy is tried again on the next start.
    return { status: 'failed', userDataDir: legacy, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * The name Electron must have while it sets up encryption, which names the OS keychain (macOS) or Secret Service /
 * KWallet (Linux) entry holding the key that encrypts saved secrets. An install carried over from the old name keeps
 * the old entry, or every saved API key and token would stop decrypting; a new install uses the new name.
 */
export function keychainNameFor(userDataDir: string): string {
  if (basename(userDataDir) === LEGACY_APP_NAME) return LEGACY_APP_NAME // running on the old folder (failed copy)
  try {
    const marker = JSON.parse(readFileSync(join(userDataDir, MIGRATION_MARKER), 'utf8')) as Partial<MigrationMarker>
    // Only names this app has ever had: the marker lives in a user-writable folder.
    if (marker.keychainName === LEGACY_APP_NAME) return LEGACY_APP_NAME
  } catch {
    // no marker, or unreadable: a fresh install
  }
  return APP_NAME
}
