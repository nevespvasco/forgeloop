/**
 * What both editions' main processes share: the hardened window, the session rules, the keychain cipher, the host and the IPC
 * dispatcher (ADR-0004, ADR-0093). An edition's entry point only says its name, its icon, which bridge table it answers and
 * which services it runs.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserWindow, Menu, app, dialog, ipcMain, safeStorage, session, shell, type WebContents } from 'electron'
import { IPC } from '@shared/api'
import type { RunEvent } from '@shared/domain'
import { isLoopbackHttpUrl } from '@shared/domain-helpers'
import { describeUnsaved, toUnsavedKinds } from '@shared/unsaved'
import type { Host } from '@core/app-services'
import { errorMessage } from '@core/errors'
import { createEventCoalescer } from '@core/engine/event-coalescer'
import { createSiblingLauncher, nodeSiblingDeps, type SiblingDescriptor } from '@core/sibling-launcher'
import type { Cipher } from '@core/store/secrets'
import { capturePage } from './capture-page'
import { createLeaveGuard } from './leave-guard'
import { createHostUpdater } from './updater'
import { loadWindowState, trackWindowState } from './window-state'

export const isDev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL

export const keychainCipher: Cipher = {
  async backend() {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return 'unavailable'
    // On Linux without a keyring (no libsecret/kwallet) Electron silently falls back to a fixed key.
    const selected = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : undefined
    return selected === 'basic_text' || selected === 'unknown' ? 'basic-text' : 'os-keychain'
  },
  encrypt: (plain) => safeStorage.encryptStringAsync(plain),
  async decrypt(data) {
    return (await safeStorage.decryptStringAsync(data)).result
  }
}

/** A script another process runs (the approval script, the MCP script): a packaged app runs the copy `asarUnpack` put beside the archive. */
export function scriptLauncher(file: string): { execPath: string; script: string } {
  const script = join(import.meta.dirname, file).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
  return { execPath: process.execPath, script }
}

/** Linux only: the window's own icon, used by docks when no launcher matches it. macOS takes the bundle's icon. */
function linuxWindowIcon(iconFolder: string): string | undefined {
  if (process.platform !== 'linux') return undefined
  // A packaged app ships its own `icon.png` (extraResources); a checkout reads the edition's folder under build/.
  return app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(process.cwd(), 'build', iconFolder, '256x256.png')
}

export interface Shell {
  window(): BrowserWindow | null
  createHost(extra?: Partial<Host>): Host
  registerIpc(api: object, ready: Promise<void>, isMethod: (method: string) => boolean): void
  hardenSession(): void
  createWindow(): Promise<void>
  /** A second launch focuses the existing window instead of opening a competing data directory. */
  singleInstance(): boolean
  /**
   * The start every edition shares: when Electron is ready it hardens the session, builds the services on the host, loads
   * them while the window opens, and keeps the window alive on macOS. A failed start is reported and ends the app.
   */
  start<S extends StartedServices, H extends Host = Host>(options: StartOptions<S, H>): void
}

export interface StartedServices {
  init(): Promise<void>
  shutdown(): unknown
}

export interface StartOptions<S extends StartedServices, H extends Host = Host> {
  /** Runs first, once Electron is ready. */
  setup?(): void
  /** Host members the edition adds to the shared host. */
  extendHost?(host: Host): H
  createServices(host: H): S
  isMethod(method: string): boolean
  menu(): Menu
}

export interface ShellOptions {
  appName: string
  /** The window's file name in `userData` (bounds are remembered per app). */
  backgroundColor?: string
  /** Which bundled script launchers this edition ships. */
  approvalBridge?: boolean
  forgeloopMcp?: boolean
  acpRelay?: boolean
  /** The other Forgeloop app this one can open (ADR-0111). Fixed by each entry point; nothing about it comes from the window. */
  sibling?: SiblingDescriptor
  /** The edition's Linux icons under `build/` (default `icons`). */
  iconFolder?: string
}

export function createShell(options: ShellOptions): Shell {
  let mainWindow: BrowserWindow | null = null
  const focusedWindow = (): BrowserWindow | undefined => BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined

  // Asked here and not by the page (`beforeunload`): Electron asks a page only after `before-quit`, when the services are stopped.
  const guard = createLeaveGuard(async (unsaved) => {
    const win = mainWindow
    const question = {
      type: 'warning' as const,
      title: options.appName,
      message: 'Discard your unsaved changes?',
      detail: `You changed ${describeUnsaved(unsaved)} and have not saved. Closing now loses what you changed.`,
      buttons: ['Discard changes', 'Cancel'],
      defaultId: 1,
      cancelId: 1
    }
    if (win?.isMinimized()) win.restore()
    const { response } = win ? await dialog.showMessageBox(win, question) : await dialog.showMessageBox(question)
    return response === 0
  })

  const isTrustedSender = (contents: WebContents, url: string | undefined): boolean => {
    if (!url) return false
    if (isDev) return url.startsWith(process.env.ELECTRON_RENDERER_URL as string)
    return url.startsWith('file://') && contents === mainWindow?.webContents
  }

  return {
    window: () => mainWindow,

    singleInstance() {
      if (!app.requestSingleInstanceLock()) {
        app.quit()
        return false
      }
      app.on('second-instance', () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore()
          mainWindow.focus()
        }
      })
      return true
    },

    start<S extends StartedServices, H extends Host = Host>(startOptions: StartOptions<S, H>) {
      let services: StartedServices | null = null
      app.whenReady().then(async () => {
        startOptions.setup?.()
        this.hardenSession()
        const base = this.createHost()
        const host = (startOptions.extendHost ? startOptions.extendHost(base) : base) as H
        await mkdir(host.dataDir, { recursive: true })
        services = startOptions.createServices(host)
        // Start recovery and the window together: the renderer loads and paints while the run index is read, and
        // every IPC call waits for `ready`, so first paint no longer depends on how much history there is.
        const ready = services.init()
        void ready.catch(() => undefined) // reported through the IPC handler and the await below, never as an unhandled rejection
        this.registerIpc(services, ready, startOptions.isMethod)
        Menu.setApplicationMenu(startOptions.menu())
        await this.createWindow()
        await ready
        app.on('activate', () => {
          if (BrowserWindow.getAllWindows().length === 0) void this.createWindow()
        })
      }).catch((error: unknown) => {
        console.error('The app could not start:', error)
        app.exit(1)
      })
      app.on('before-quit', (event) => {
        if (guard.holds()) {
          event.preventDefault()
          void guard.mayLeave().then((leave) => {
            if (!leave) return
            guard.release()
            app.quit()
          })
          return
        }
        guard.release() // the services stop now, so the window may no longer refuse to close
        services?.shutdown()
      })
      app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') app.quit()
      })
    },

    createHost(extra = {}) {
      // Streamed tokens arrive many times a second; merge them into ~30 messages/s before they cross the bridge.
      const events = createEventCoalescer((event) => {
        for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IPC.runEvent, event)
      })
      return {
        dataDir: join(app.getPath('userData'), 'data'),
        cipher: keychainCipher,
        appVersion: app.getVersion(),
        backgroundStartDelayMs: 2000,
        platform: process.platform,
        ...(options.approvalBridge === false ? {} : { approvalBridge: scriptLauncher('approval-bridge.mjs') }),
        ...(options.forgeloopMcp === false ? {} : { forgeloopMcp: scriptLauncher('forgeloop-mcp.mjs') }),
        ...(options.acpRelay === false ? {} : { acpRelay: scriptLauncher('forgeloop-acp.mjs') }),
        ...(options.sibling ? { sibling: createSiblingLauncher(options.sibling, nodeSiblingDeps((url) => shell.openExternal(url))) } : {}),
        updater: createHostUpdater(guard),
        publishUpdateStatus(status) {
          for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IPC.update, status)
        },
        publishAppRunStatus(status) {
          for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IPC.appRun, status)
        },
        // Only an address on this computer (the dev server of a "Run the app" step or of a project); anything else is refused here too.
        async openExternal(url) {
          if (!isLoopbackHttpUrl(url)) throw new Error('Only a page on this computer can be opened from here.')
          await shell.openExternal(url)
        },
        capturePage,
        async chooseSavePath(defaultName) {
          const win = focusedWindow()
          const opts = { defaultPath: join(app.getPath('documents'), defaultName), filters: [{ name: 'JSON', extensions: ['json'] }] }
          const result = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
          return result.canceled || !result.filePath ? null : result.filePath
        },
        async chooseOpenFile() {
          const win = focusedWindow()
          const opts = { properties: ['openFile' as const], filters: [{ name: 'Workflow', extensions: ['json'] }] }
          const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
          return result.canceled ? null : (result.filePaths[0] ?? null)
        },
        async chooseDirectory(startIn) {
          const win = focusedWindow()
          // Open where the user worked last, if that folder is still there.
          const defaultPath = startIn && (await stat(startIn).catch(() => null))?.isDirectory() ? startIn : undefined
          const opts = { properties: ['openDirectory' as const, 'createDirectory' as const], ...(defaultPath ? { defaultPath } : {}) }
          const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
          return result.canceled ? null : (result.filePaths[0] ?? null)
        },
        async revealInFileManager(path) {
          if ((await stat(path).catch(() => null)) === null) return
          shell.showItemInFolder(path)
        },
        writeTextFile: (path, text) => writeFile(path, text, 'utf8'),
        async readTextFile(path) {
          const info = await stat(path)
          if (info.size > 5 * 1024 * 1024) throw new Error('That file is too large to be a workflow export.')
          return readFile(path, 'utf8')
        },
        publish: (event: RunEvent) => events.publish(event),
        // After "Erase everything": leave the IPC reply time to arrive, then start again on the empty folder (ADR-0062).
        restart() {
          guard.release() // the data is gone: no unsaved edit may keep the app open
          setImmediate(() => {
            app.relaunch()
            app.quit()
          })
        },
        ...extra
      }
    },

    registerIpc(api, ready, isMethod) {
      ipcMain.on(IPC.unsaved, (event, kinds: unknown) => {
        if (isTrustedSender(event.sender, event.senderFrame?.url)) guard.report(toUnsavedKinds(kinds))
      })
      ipcMain.handle(IPC.invoke, async (event, method: unknown, args: unknown) => {
        try {
          if (!isTrustedSender(event.sender, event.senderFrame?.url)) throw new Error('Untrusted sender.')
          await ready // crash recovery has finished, so the UI never sees an interrupted run as still running
          if (typeof method !== 'string' || !Array.isArray(args)) throw new Error('Malformed request.')
          // Only the methods this edition's bridge lists: the same table its preload is built from.
          if (!isMethod(method)) throw new Error(`Unknown method ${method}`)
          const [namespace, name] = method.split('.')
          const group = namespace && Object.hasOwn(api, namespace) ? (api as Record<string, unknown>)[namespace] : undefined
          if (typeof group !== 'object' || group === null || !name || !Object.hasOwn(group, name)) throw new Error(`Unknown method ${method}`)
          const fn = (group as Record<string, unknown>)[name]
          if (typeof fn !== 'function') throw new Error(`Unknown method ${method}`)
          return { ok: true, value: await fn(...args) }
        } catch (error) {
          return { ok: false, message: errorMessage(error) }
        }
      })
    },

    hardenSession() {
      // No permissions (camera, geolocation, notifications...) are ever needed by the renderer.
      session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
      app.on('web-contents-created', (_event, contents) => {
        contents.on('will-navigate', (e, url) => {
          const allowed = isDev ? url.startsWith(process.env.ELECTRON_RENDERER_URL as string) : url.startsWith('file://')
          if (!allowed) e.preventDefault()
        })
        contents.setWindowOpenHandler(({ url }) => {
          if (/^https:\/\//.test(url)) void shell.openExternal(url)
          return { action: 'deny' }
        })
      })
    },

    async createWindow() {
      const statePath = join(app.getPath('userData'), 'window-state.json')
      const state = await loadWindowState(statePath)
      const win = new BrowserWindow({
        ...state.bounds,
        minWidth: 960,
        minHeight: 640,
        show: false,
        title: options.appName,
        icon: linuxWindowIcon(options.iconFolder ?? 'icons'),
        backgroundColor: options.backgroundColor ?? '#141312',
        webPreferences: {
          preload: join(import.meta.dirname, '../preload/index.cjs'),
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          // On Linux the spellchecker downloads dictionaries from the network; the app makes no calls beyond the
          // hosts the user configured (AGENTS.md), and it costs memory and startup time.
          spellcheck: false,
          webSecurity: true
        }
      })
      mainWindow = win
      trackWindowState(win, statePath, state.maximized)
      win.once('ready-to-show', () => win.show())
      win.on('close', (event) => {
        if (!guard.holds()) return
        event.preventDefault()
        void guard.mayLeave().then((leave) => {
          if (!leave || win.isDestroyed()) return
          guard.release()
          win.close()
        })
      })
      // A page that is gone (reloaded, crashed, closed) took its edits with it; on macOS the app lives on and a new window is guarded again.
      win.webContents.on('did-navigate', () => guard.report([]))
      win.webContents.on('render-process-gone', () => guard.report([]))
      win.on('closed', () => {
        if (mainWindow === win) mainWindow = null
        guard.reset()
      })
      if (isDev) await win.loadURL(process.env.ELECTRON_RENDERER_URL as string)
      else await win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
    }
  }
}
