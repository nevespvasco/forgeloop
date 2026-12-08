import { randomUUID } from 'node:crypto'
import { BrowserWindow, session } from 'electron'
import { isLoopbackHttpUrl } from '@shared/domain-helpers'

const LOAD_TIMEOUT_MS = 20_000
const MAX_DELAY_MS = 120_000

/** Resolves after `ms`, or as soon as the signal aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

/** A request the capture window may make: a page of the app itself (this computer), or a `data:` / `blob:` resource. Nothing else leaves it. */
function allowedRequest(raw: string): boolean {
  if (raw.startsWith('data:') || raw.startsWith('blob:')) return true
  try {
    const url = new URL(raw)
    if (url.protocol === 'ws:' || url.protocol === 'wss:') return isLoopbackHttpUrl(`http://${url.host}`)
    return isLoopbackHttpUrl(raw)
  } catch {
    return false
  }
}

/**
 * A PNG of the page at a local address, for a "Run the app" step's screenshot. The page loads in a hidden window that has
 * nothing to do with the app's own: no preload, sandboxed, its own throwaway storage, every permission denied, no pop-ups,
 * and no request to anything but this computer. The window is gone when the picture is taken.
 */
export async function capturePage(url: string, delayMs: number, signal: AbortSignal): Promise<Buffer | undefined> {
  if (!isLoopbackHttpUrl(url)) throw new Error('Only a page on this computer can be captured.')
  const origin = new URL(url).origin
  // No `persist:` prefix: the storage lives in memory and is gone with the window.
  const ses = session.fromPartition(`capture-${randomUUID()}`)
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !allowedRequest(details.url) }))
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const stayHere = (event: Electron.Event, target: string) => {
    try {
      if (new URL(target).origin !== origin) event.preventDefault()
    } catch {
      event.preventDefault()
    }
  }
  win.webContents.on('will-navigate', stayHere)
  win.webContents.on('will-redirect', stayHere)
  const onAbort = () => {
    if (!win.isDestroyed()) win.destroy()
  }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('The page did not load in time.')), LOAD_TIMEOUT_MS).unref())
    await Promise.race([win.loadURL(url), timeout])
    await pause(Math.min(Math.max(delayMs, 0), MAX_DELAY_MS), signal)
    if (signal.aborted || win.isDestroyed()) return undefined
    const png = (await win.webContents.capturePage()).toPNG()
    return png.length > 0 ? png : undefined
  } finally {
    signal.removeEventListener('abort', onAbort)
    if (!win.isDestroyed()) win.destroy()
    await ses.clearStorageData().catch(() => undefined)
  }
}
