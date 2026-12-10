import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, truncateSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { inspect } from 'node:util'
import { app } from 'electron'
import electronUpdater from 'electron-updater'
import { searchPath } from '@core/providers/executable'
import type { FoundUpdate, HostUpdater } from '@core/updates'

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
 * password), and the macOS app is handed to Squirrel, which refuses an unsigned app: core then offers the download page.
 */
export function createHostUpdater(): HostUpdater {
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

  let quitting = false
  app.on('before-quit', () => {
    quitting = true
  })

  const progress = new Set<(percent: number) => void>()
  autoUpdater.on('download-progress', (info) => {
    for (const listener of progress) listener(info.percent)
  })

  return {
    mode: 'in-place',
    async check(): Promise<FoundUpdate | null> {
      // Listen before asking, so a fast download or an early failure is not missed.
      let detach = (): void => undefined
      const downloaded = new Promise<void>((resolve, reject) => {
        const done = (): void => {
          detach()
          resolve()
        }
        const failed = (error: Error): void => {
          detach()
          reject(error)
        }
        detach = () => {
          autoUpdater.off('update-downloaded', done)
          autoUpdater.off('error', failed)
        }
        autoUpdater.on('update-downloaded', done)
        autoUpdater.on('error', failed)
      })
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
    async install() {
      // A copy restarted by the updater (or started from a launcher) may carry a PATH without the system folders, and the
      // .deb install looks up `pkexec` and `dpkg` through it: a miss there used to fail without a word.
      process.env.PATH = searchPath(process.env).join(delimiter)
      // Let the IPC call return its first tick before the install (which may block on the password prompt) starts.
      await new Promise<void>((resolve) => setImmediate(resolve))
      let failure: unknown
      const failed = (error: unknown): void => {
        failure ??= error
      }
      autoUpdater.on('error', failed)
      try {
        // Silent on Linux/macOS is ignored; restart the app once installed. Errors are emitted synchronously.
        autoUpdater.quitAndInstall(false, true)
      } catch (error) {
        failed(error)
      } finally {
        autoUpdater.off('error', failed)
      }
      if (failure !== undefined) throw failure instanceof Error ? failure : new Error(String(failure))
      // On success the updater quits on the next tick (macOS: once Squirrel has the app). Nothing quitting means nothing
      // was installed, so say so instead of leaving the button looking dead.
      const deadline = Date.now() + QUIT_WATCHDOG_MS
      while (!quitting && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100))
      if (!quitting) {
        log('error', 'install did not start: the app is still running')
        throw new Error('the installer did not start. Details are in updates.log in the app\'s logs folder.')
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
