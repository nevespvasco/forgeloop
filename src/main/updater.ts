import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import electronUpdater from 'electron-updater'
import type { FoundUpdate, HostUpdater } from '@core/updates'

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
    return { mode: 'unsupported', check: async () => null, onProgress: () => undefined, install: () => undefined }
  }

  autoUpdater.autoDownload = true
  autoUpdater.allowDowngrade = false
  autoUpdater.allowPrerelease = false
  // An AppImage or macOS update that is staged is applied when the app next quits, so "Restart" is optional. A .deb
  // would ask for the admin password while the app is closing, which is surprising: it waits for the button.
  autoUpdater.autoInstallOnAppQuit = packageType() !== 'deb'
  autoUpdater.logger = {
    info: () => undefined,
    debug: () => undefined,
    warn: (message: unknown) => console.warn('[updates]', message),
    error: (message: unknown) => console.warn('[updates]', message)
  }

  // An 'error' event with no listener would crash the main process; checks add their own listener on top of this one.
  autoUpdater.on('error', () => undefined)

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
    install() {
      // Silent on Linux/macOS is ignored; restart the app once installed.
      setImmediate(() => autoUpdater.quitAndInstall(false, true))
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
