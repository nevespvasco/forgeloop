import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserWindow, Menu, app, dialog, ipcMain, safeStorage, session, shell, type WebContents } from 'electron'
import { IPC } from '@shared/api'
import { isBridgeMethod } from '@shared/bridge-methods'
import type { RunEvent } from '@shared/domain'
import { isLoopbackHttpUrl } from '@shared/domain-helpers'
import { createAppServices, type AppServices, type Host } from '@core/app-services'
import { errorMessage } from '@core/errors'
import { createEventCoalescer } from '@core/engine/event-coalescer'
import type { Cipher } from '@core/store/secrets'
import { capturePage } from './capture-page'
import { buildMenu } from './menu'
import { createHostUpdater } from './updater'
import { loadWindowState, trackWindowState } from './window-state'

const isDev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL

/** Linux only: the window's own icon, used by docks when no launcher matches it (dev runs, a loose AppImage).
 * macOS takes the bundle's icon. A missing file just leaves the window without one. */
function linuxWindowIcon(): string | undefined {
  if (process.platform !== 'linux') return undefined
  return app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(app.getAppPath(), 'build/icons/256x256.png')
}
const APP_NAME = 'Forgeloop'

// A second launch focuses the existing window instead of opening a competing data directory.
if (!app.requestSingleInstanceLock()) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null
let services: AppServices | null = null

const cipher: Cipher = {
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

/**
 * The script a CLI provider with command access asks its questions through (ADR-0034), bundled next to this file as
 * `approval-bridge.mjs`. It is run by another process, which cannot read inside the asar archive, so a packaged app
 * runs the copy `asarUnpack` put beside it.
 */
function approvalBridgeLauncher(): { execPath: string; script: string } {
  const script = join(import.meta.dirname, 'approval-bridge.mjs').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
  return { execPath: process.execPath, script }
}

/** The script an ACP agent starts to reach the app's tools (ADR-0056), unpacked from the archive like the approval script. */
function forgeloopMcpLauncher(): { execPath: string; script: string } {
  const script = join(import.meta.dirname, 'forgeloop-mcp.mjs').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
  return { execPath: process.execPath, script }
}

/** The relay an editor starts to use Forgeloop as an ACP agent (ADR-0057), unpacked from the archive like the others. */
function acpRelayLauncher(): { execPath: string; script: string } {
  const script = join(import.meta.dirname, 'forgeloop-acp.mjs').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
  return { execPath: process.execPath, script }
}

function focusedWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined
}

function createHost(): Host {
  // Streamed tokens arrive many times a second; merge them into ~30 messages/s before they cross the bridge.
  const events = createEventCoalescer((event) => {
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IPC.runEvent, event)
  })
  return {
    dataDir: join(app.getPath('userData'), 'data'),
    cipher,
    appVersion: app.getVersion(),
    backgroundStartDelayMs: 2000,
    platform: process.platform,
    approvalBridge: approvalBridgeLauncher(),
    forgeloopMcp: forgeloopMcpLauncher(),
    acpRelay: acpRelayLauncher(),
    updater: createHostUpdater(),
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
      const options = { defaultPath: join(app.getPath('documents'), defaultName), filters: [{ name: 'JSON', extensions: ['json'] }] }
      const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
      return result.canceled || !result.filePath ? null : result.filePath
    },
    async chooseOpenFile() {
      const win = focusedWindow()
      const options = { properties: ['openFile' as const], filters: [{ name: 'Workflow', extensions: ['json'] }] }
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
    async chooseDirectory(startIn) {
      const win = focusedWindow()
      // Open where the user worked last, if that folder is still there.
      const defaultPath = startIn && (await stat(startIn).catch(() => null))?.isDirectory() ? startIn : undefined
      const options = { properties: ['openDirectory' as const, 'createDirectory' as const], ...(defaultPath ? { defaultPath } : {}) }
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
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
      setImmediate(() => {
        app.relaunch()
        app.quit()
      })
    }
  }
}

/** Only our own renderer may call the API. */
function isTrustedSender(contents: WebContents, url: string | undefined): boolean {
  if (!url) return false
  if (isDev) return url.startsWith(process.env.ELECTRON_RENDERER_URL as string)
  return url.startsWith('file://') && contents === mainWindow?.webContents
}

function registerIpc(api: AppServices, ready: Promise<void>): void {
  ipcMain.handle(IPC.invoke, async (event, method: unknown, args: unknown) => {
    try {
      if (!isTrustedSender(event.sender, event.senderFrame?.url)) throw new Error('Untrusted sender.')
      await ready // crash recovery has finished, so the UI never sees an interrupted run as still running
      if (typeof method !== 'string' || !Array.isArray(args)) throw new Error('Malformed request.')
      // Only the methods the bridge lists: the same table the preload is built from.
      if (!isBridgeMethod(method)) throw new Error(`Unknown method ${method}`)
      const [namespace, name] = method.split('.')
      const group = namespace && Object.hasOwn(api, namespace) ? (api as unknown as Record<string, unknown>)[namespace] : undefined
      if (typeof group !== 'object' || group === null || !name || !Object.hasOwn(group, name)) throw new Error(`Unknown method ${method}`)
      const fn = (group as Record<string, unknown>)[name]
      if (typeof fn !== 'function') throw new Error(`Unknown method ${method}`)
      return { ok: true, value: await fn(...args) }
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
  })
}

async function createWindow(): Promise<void> {
  const state = await loadWindowState(join(app.getPath('userData'), 'window-state.json'))
  const win = new BrowserWindow({
    ...state.bounds,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: APP_NAME,
    icon: linuxWindowIcon(),
    backgroundColor: '#141312',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // On Linux the spellchecker downloads dictionaries from the network; the app makes no calls beyond the
      // model, GitHub and Notion hosts the user configured (AGENTS.md), and it costs memory and startup time.
      spellcheck: false,
      webSecurity: true
    }
  })
  mainWindow = win
  trackWindowState(win, join(app.getPath('userData'), 'window-state.json'), state.maximized)
  win.once('ready-to-show', () => win.show())
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  if (isDev) await win.loadURL(process.env.ELECTRON_RENDERER_URL as string)
  else await win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

function hardenSession(): void {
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
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

app.whenReady().then(async () => {
  app.setName(APP_NAME)
  hardenSession()
  const host = createHost()
  await mkdir(host.dataDir, { recursive: true })
  services = createAppServices(host)
  // Start recovery and the window together: the renderer loads and paints while the run index is read, and
  // every IPC call waits for `ready`, so first paint no longer depends on how much history there is.
  const ready = services.init()
  void ready.catch(() => undefined) // reported through the IPC handler and the await below, never as an unhandled rejection
  registerIpc(services, ready)
  Menu.setApplicationMenu(buildMenu(APP_NAME, isDev, (command) => mainWindow?.webContents.send(IPC.menu, command)))
  await createWindow()
  await ready

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow()
  })
})

app.on('before-quit', () => services?.shutdown())
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
