import { EventEmitter } from 'node:events'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/shared/api'
import { describeUnsaved, toUnsavedKinds } from '../src/shared/unsaved'

const PAGE = 'file:///app/index.html'

/** Electron as the shell sees it: `app.quit()` asks `before-quit`, then closes the windows, and only then has quit. */
const electron = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const windows: FakeWindow[] = []
  class FakeWindow extends EventEmitter {
    destroyed = false
    webContents = Object.assign(new EventEmitter(), { send: () => undefined })
    constructor() {
      super()
      windows.push(this)
    }
    isDestroyed = () => this.destroyed
    isMinimized = () => false
    show = () => undefined
    loadFile = async () => undefined
    close(): void {
      const event = cancellable()
      this.emit('close', event)
      if (event.defaultPrevented) return
      this.destroyed = true
      windows.splice(windows.indexOf(this), 1)
      this.emit('closed')
    }
    static getAllWindows = () => windows
    static getFocusedWindow = () => null
  }
  const cancellable = () => ({
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true
    }
  })
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false,
    hasQuit: false,
    userData: '',
    getPath: () => app.userData,
    getVersion: () => '1.0.0',
    whenReady: () => Promise.resolve(),
    exit: vi.fn(),
    relaunch: vi.fn(),
    quit() {
      const event = cancellable()
      app.emit('before-quit', event)
      if (event.defaultPrevented) return
      for (const win of [...windows]) win.close()
      if (windows.length === 0) app.hasQuit = true
    }
  })
  return { app, windows, BrowserWindow: FakeWindow, ipcMain: Object.assign(new EventEmitter(), { handle: vi.fn() }), dialog: { showMessageBox: vi.fn() } }
})

vi.mock('electron', () => ({
  app: electron.app,
  BrowserWindow: electron.BrowserWindow,
  ipcMain: electron.ipcMain,
  dialog: electron.dialog,
  Menu: { setApplicationMenu: () => undefined },
  safeStorage: {},
  session: {},
  shell: {},
  autoUpdater: {}
}))
vi.mock('../src/main/window-state', () => ({ loadWindowState: async () => ({ bounds: {}, maximized: false }), trackWindowState: () => undefined }))
vi.mock('../src/main/updater', () => ({ createHostUpdater: () => ({}) }))

const { createShell } = await import('../src/main/shell')

const DISCARD = 0
const CANCEL = 1
const settle = () => new Promise((resolve) => setImmediate(resolve))

async function started() {
  electron.app.userData = await mkdtemp(join(tmpdir(), 'aif-leave-guard-'))
  const shell = createShell({ appName: 'Test' })
  shell.hardenSession = () => undefined
  const shutdown = vi.fn()
  let restart!: () => void
  shell.start({
    createServices: (host) => {
      restart = () => host.restart?.()
      return { init: async () => undefined, shutdown }
    },
    isMethod: () => true,
    menu: () => ({}) as never
  })
  await vi.waitFor(() => expect(electron.app.listenerCount('activate')).toBe(1))
  const report = (kinds: unknown, url = PAGE): void => void electron.ipcMain.emit(IPC.unsaved, { sender: electron.windows[0]?.webContents, senderFrame: { url } }, kinds)
  return { shutdown, report, restart: () => restart(), window: () => electron.windows[0]! }
}

describe('leaving with unsaved edits', () => {
  beforeEach(() => {
    for (const emitter of [electron.app, electron.ipcMain] as EventEmitter[]) emitter.removeAllListeners()
    electron.windows.length = 0
    electron.app.hasQuit = false
    electron.app.relaunch.mockClear()
    electron.dialog.showMessageBox.mockReset().mockResolvedValue({ response: CANCEL })
  })

  it('quits and closes without a question when nothing is unsaved', async () => {
    const { shutdown } = await started()
    electron.app.quit()
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(shutdown).toHaveBeenCalledOnce()
    expect(electron.app.hasQuit).toBe(true)
  })

  it('asks before the services stop: Cancel leaves everything running, Discard quits', async () => {
    const { shutdown, report } = await started()
    report(['project', 'provider'])
    electron.app.quit()
    electron.app.quit() // a second press joins the question that is open
    await settle()
    expect(electron.dialog.showMessageBox).toHaveBeenCalledOnce()
    expect(electron.dialog.showMessageBox.mock.calls[0]?.[1]).toMatchObject({ detail: expect.stringContaining('a project and a provider'), defaultId: CANCEL, cancelId: CANCEL })
    expect(shutdown).not.toHaveBeenCalled()
    expect(electron.windows).toHaveLength(1)

    electron.dialog.showMessageBox.mockResolvedValue({ response: DISCARD })
    electron.app.quit()
    await settle()
    expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(2)
    expect(shutdown).toHaveBeenCalledOnce()
    expect(electron.app.hasQuit).toBe(true)
  })

  it('asks when the window is closed, and guards the next window again (macOS keeps the app open)', async () => {
    const { report, window } = await started()
    report(['memory'])
    window().close()
    await settle()
    expect(electron.windows).toHaveLength(1)
    electron.dialog.showMessageBox.mockResolvedValue({ response: DISCARD })
    window().close()
    await settle()
    expect(electron.windows).toHaveLength(0)

    electron.dialog.showMessageBox.mockClear().mockResolvedValue({ response: CANCEL })
    electron.app.emit('activate')
    await vi.waitFor(() => expect(electron.windows).toHaveLength(1))
    report(['template'])
    window().close()
    await settle()
    expect(electron.dialog.showMessageBox).toHaveBeenCalledOnce()
    expect(electron.windows).toHaveLength(1)
  })

  it('never blocks the restart after everything was erased', async () => {
    const { report, restart, shutdown } = await started()
    report(['project'])
    restart()
    report(['project', 'template'])
    await settle()
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(electron.app.relaunch).toHaveBeenCalledOnce()
    expect(shutdown).toHaveBeenCalledOnce()
    expect(electron.app.hasQuit).toBe(true)
  })

  it('cannot be held by an edit reported once the services are stopped', async () => {
    const { report, shutdown } = await started()
    shutdown.mockImplementation(() => report(['project']))
    electron.app.quit()
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(electron.app.hasQuit).toBe(true)
  })

  it('forgets the edits of a page that crashed or was reloaded, and ignores other senders', async () => {
    const { report, window } = await started()
    report(['project'], 'https://example.test/')
    electron.app.emit('before-quit', { preventDefault: () => expect.unreachable('an untrusted page held the app open') })
    for (const event of ['render-process-gone', 'did-navigate']) {
      report(['project'])
      window().webContents.emit(event)
    }
    window().close()
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled()
    expect(electron.windows).toHaveLength(0)
  })
})

describe('what a page may say is unsaved', () => {
  it('is only the fixed words, once each', () => {
    expect(toUnsavedKinds(['provider', 'project', 'project', '<b>x</b>', 7])).toEqual(['project', 'provider'])
    for (const junk of [undefined, 'project', { 0: 'project' }, true]) expect(toUnsavedKinds(junk)).toEqual([])
    expect(describeUnsaved(['memory'])).toBe('a memory note')
    expect(describeUnsaved(['project', 'template', 'provider'])).toBe('a project, a template and a provider')
  })
})
