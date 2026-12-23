import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, truncateSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { inspect } from 'node:util'
import { app, autoUpdater as nativeUpdater } from 'electron'
import electronUpdater from 'electron-updater'
import { searchPath } from '@core/providers/executable'
import type { FoundUpdate, HostUpdater } from '@core/updates'
import type { LeaveGuard } from './leave-guard'
import { bundleOf, installMacUpdate, signedForSquirrel } from './mac-self-install'
import { waitForStaged } from './update-staging'

/**
 * How long "Restart" waits for the app to start quitting before it says the install did not happen. On Linux the install
 * has finished (password prompt included) by the time it is waited for; macOS hands the app to Squirrel first.
 */
const QUIT_WATCHDOG_MS = process.platform === 'darwin' ? 30_000 : 5000
const LOG_LIMIT = 256 * 1024

/**
 * The updater's warnings and errors, in `<logs>/updates.log`. A copy of the app that the updater restarted has its output
 * sent nowhere, so without this file a failed install leaves no trace. Holds only what the updater says (versions, file
 * paths, feed URLs); capped and started again when full.
 */
function updateLog(): (level: string, message: unknown) => void {
  let file: string | undefined
  try {
    const dir = app.getPath('logs')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    file = join(dir, 'updates.log')
  } catch {
    file = undefined
  }
  return (level, message) => {
    const text = typeof message === 'string' ? message : inspect(message, { depth: 2, breakLength: Infinity })
    console.warn(`[updates] ${level}: ${text}`)
    if (!file) return
    try {
      if (existsSync(file) && statSync(file).size > LOG_LIMIT) truncateSync(file, 0)
      appendFileSync(file, `${new Date().toISOString()} ${level} ${text}\n`, { encoding: 'utf8', mode: 0o600 })
    } catch {
      /* logging must never break an update */
    }
  }
}

/**
 * Electron's self-updater behind core's `HostUpdater` (ADR-0038).
 *
 * The feed and the packages come from the project's GitHub releases (the `publish` block of electron-builder.yml,
 * baked into the package as app-update.yml). Downloads are checked against the sha512 the feed lists before they are
 * staged. The AppImage replaces itself, the .deb is installed with `pkexec`/`sudo dpkg -i` (the system asks for the
 * password), and the macOS app is handed to Squirrel, which refuses an unsigned app: the download then fails and core
 * offers the download page instead of a Restart button that cannot work.
 */
export function createHostUpdater(guard: LeaveGuard): HostUpdater {
  const { autoUpdater } = electronUpdater
  // FORGELOOP_DISABLE_UPDATES=1 keeps tests and benchmarks of a packaged build off the network.
  const supported =
    process.env.FORGELOOP_DISABLE_UPDATES !== '1' &&
    app.isPackaged &&
    (process.platform === 'linux' || process.platform === 'darwin') &&
    autoUpdater.isUpdaterActive()
  if (!supported) {
    return { mode: 'unsupported', check: async () => null, onProgress: () => undefined, install: async () => undefined }
  }

  autoUpdater.autoDownload = true
  autoUpdater.allowDowngrade = false
  autoUpdater.allowPrerelease = false
  // An AppImage or macOS update that is staged is applied when the app next quits, so "Restart" is optional. A .deb
  // would ask for the admin password while the app is closing, which is surprising: it waits for the button.
  autoUpdater.autoInstallOnAppQuit = packageType() !== 'deb'
  const log = updateLog()
  autoUpdater.logger = {
    // The install steps log at info level ("Install: ...", "Executing: ..."): keep those, they say how far it got.
    info: (message: unknown) => {
      if (typeof message === 'string' && /^(Install|Executing|Running as|Auto install|Update installer)/.test(message)) log('info', message)
    },
    debug: () => undefined,
    warn: (message: unknown) => log('warn', message),
    error: (message: unknown) => log('error', message)
  }

  // An 'error' event with no listener would crash the main process; checks and installs add their own on top of this one.
  autoUpdater.on('error', (error: unknown) => log('error', error))

  // macOS: Squirrel installs only into a Developer ID-signed app; any other copy replaces its own bundle (ADR-0081).
  // Decided once, on the first check, because it runs codesign.
  const bundle = process.platform === 'darwin' ? bundleOf(process.execPath) : undefined
  let selfInstallDecision: Promise<boolean> | undefined
  const selfInstall = (): Promise<boolean> => {
    if (process.platform !== 'darwin') return Promise.resolve(false)
    selfInstallDecision ??= bundle ? signedForSquirrel(bundle).then((signed) => !signed) : Promise.resolve(false)
    return selfInstallDecision
  }
  /** The zip a self-installing Mac downloaded, and the version the feed gave it. */
  let staged: { zip: string; version: string } | undefined

  let quitting = false
  app.on('before-quit', (event) => {
    // The shell listens first: a quit it holds back to ask about unsaved edits is not a quit.
    if (!event.defaultPrevented) quitting = true
  })

  const progress = new Set<(percent: number) => void>()
  autoUpdater.on('download-progress', (info) => {
    for (const listener of progress) listener(info.percent)
  })

  /**
   * A Mac that installs the update itself: ready once electron-updater has the zip and has checked its sha512. Squirrel is
   * not involved, so its errors (an unsigned app has no signature for it to read) are only logged, never a failure here;
   * a failed download rejects `downloadPromise`.
   */
  async function checkForSelfInstall(): Promise<FoundUpdate | null> {
    let file: string | undefined
    const seen = (event: { downloadedFile?: unknown }): void => {
      if (typeof event?.downloadedFile === 'string') file = event.downloadedFile
    }
    autoUpdater.on('update-downloaded', seen)
    const stop = (): void => {
      autoUpdater.off('update-downloaded', seen)
    }
    try {
      const result = await autoUpdater.checkForUpdates()
      if (!result?.isUpdateAvailable) {
        stop()
        return null
      }
      const version = result.updateInfo.version
      const downloaded = (result.downloadPromise ?? Promise.reject(new Error('the update was not downloaded'))).then(
        () => {
          stop()
          if (!file) throw new Error('the downloaded update could not be found')
          staged = { zip: file, version }
        },
        (error: unknown) => {
          stop()
          throw error
        }
      )
      downloaded.catch(() => undefined) // core attaches its own handler
      return { version, downloaded }
    } catch (error) {
      stop()
      throw error
    }
  }

  async function installAndQuit(): Promise<void> {
    // A copy restarted by the updater (or started from a launcher) may carry a PATH without the system folders, and the
    // .deb install looks up `pkexec` and `dpkg` through it: a miss there used to fail without a word.
    process.env.PATH = searchPath(process.env).join(delimiter)
    // Let the IPC call return its first tick before the install (which may block on the password prompt) starts.
    await new Promise<void>((resolve) => setImmediate(resolve))
    let failure: unknown
    const failed = (error: unknown): void => {
      failure ??= error
    }
    if (staged && bundle) {
      try {
        // Throws InPlaceInstallUnavailable when pressing again cannot help (core then links to the release page).
        await installMacUpdate({ bundle, zip: staged.zip, version: staged.version })
      } catch (error) {
        log('error', error)
        throw error
      }
      log('info', `Install: replaced ${bundle} with ${staged.version}; relaunching`)
      app.relaunch()
      app.quit()
    } else {
      autoUpdater.on('error', failed)
      try {
        // Silent on Linux/macOS is ignored; restart the app once installed. Errors are emitted synchronously.
        autoUpdater.quitAndInstall(false, true)
      } catch (error) {
        failed(error)
      } finally {
        autoUpdater.off('error', failed)
      }
    }
    if (failure !== undefined) throw failure instanceof Error ? failure : new Error(String(failure))
    // On success the app quits on the next tick (macOS through Squirrel: once Squirrel has the app). Nothing quitting means nothing
    // was installed, so say so instead of leaving the button looking dead.
    const deadline = Date.now() + QUIT_WATCHDOG_MS
    while (!quitting && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100))
    if (!quitting) {
      log('error', 'install did not start: the app is still running')
      throw new Error('the installer did not start. Details are in updates.log in the app\'s logs folder.')
    }
  }

  return {
    mode: 'in-place',
    async check(): Promise<FoundUpdate | null> {
      const self = await selfInstall()
      // Self-installing: never hand the zip to Squirrel (it would refuse it); the button swaps the bundle instead.
      if (self) autoUpdater.autoInstallOnAppQuit = false
      if (self) return checkForSelfInstall()
      // Listen before asking, so a fast download or an early failure is not missed. Through Squirrel, "downloaded" means
      // Squirrel has checked and staged it, not just that the zip is on disk (see waitForStaged).
      const { ready: downloaded, detach } = waitForStaged(autoUpdater, nativeUpdater, process.platform === 'darwin')
      downloaded.catch(() => undefined) // core attaches its own handler only when an update is found
      try {
        const result = await autoUpdater.checkForUpdates()
        if (!result?.isUpdateAvailable) {
          detach()
          return null
        }
        result.downloadPromise?.catch(() => undefined) // its failure also arrives as the 'error' event above
        return { version: result.updateInfo.version, downloaded }
      } catch (error) {
        detach()
        throw error
      }
    },
    onProgress(listener) {
      progress.add(listener)
    },
    mayQuit: () => guard.mayLeave(),
    async install() {
      // Core asked already (`mayQuit`), and past this point the package may be replaced: nothing may hold the quit back.
      guard.release()
      try {
        await installAndQuit()
      } catch (error) {
        guard.rearm() // the app stays open, with whatever was unsaved
        throw error
      }
    }
  }
}

/** `deb`, `rpm`, … for a system package (electron-builder writes this file); undefined for an AppImage. */
function packageType(): string | undefined {
  const file = join(process.resourcesPath, 'package-type')
  try {
    return existsSync(file) ? readFileSync(file, 'utf8').trim() : undefined
  } catch {
    return undefined
  }
}
