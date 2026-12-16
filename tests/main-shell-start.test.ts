import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Host } from '../src/core/app-services'

const electron = vi.hoisted(() => {
  const handlers = new Map<string, () => void>()
  return {
    handlers,
    ready: Promise.resolve(),
    windows: [] as unknown[],
    app: {
      isPackaged: false,
      whenReady: vi.fn(),
      on: vi.fn((event: string, handler: () => void) => void handlers.set(event, handler)),
      exit: vi.fn(),
      quit: vi.fn(),
      setName: vi.fn()
    },
    setApplicationMenu: vi.fn()
  }
})

vi.mock('electron', () => ({
  app: electron.app,
  BrowserWindow: { getAllWindows: () => electron.windows },
  Menu: { setApplicationMenu: electron.setApplicationMenu },
  dialog: {},
  ipcMain: {},
  safeStorage: {},
  session: {},
  shell: {}
}))

const { createShell } = await import('../src/main/shell')

/** A shell whose window, IPC and session parts are stubs, so only the start sequence itself is exercised. */
async function stubbedShell() {
  const dataDir = await mkdtemp(join(tmpdir(), 'aif-shell-start-'))
  const shell = createShell({ appName: 'Test' })
  const calls: string[] = []
  shell.hardenSession = () => void calls.push('harden')
  shell.createHost = (() => ({ dataDir })) as never
  shell.registerIpc = () => void calls.push('ipc')
  shell.createWindow = async () => void calls.push('window')
  return { shell, calls, dataDir }
}

describe('Shell.start', () => {
  beforeEach(() => {
    electron.handlers.clear()
    electron.windows = []
    vi.clearAllMocks()
    electron.app.whenReady.mockImplementation(() => electron.ready)
  })

  it('hardens, builds the services on the extended host, opens the window once they load, and reopens it on activate', async () => {
    const { shell, calls, dataDir } = await stubbedShell()
    type TestHost = Host & { extra: boolean }
    const created = vi.fn((host: TestHost) => ({ init: async () => void calls.push('init'), shutdown: vi.fn(), host }))
    shell.start<ReturnType<typeof created>, TestHost>({
      setup: () => calls.push('setup'),
      extendHost: (base) => ({ ...base, extra: true }),
      createServices: created,
      isMethod: () => true,
      menu: () => ({}) as never
    })
    await electron.ready
    await vi.waitFor(() => expect(electron.setApplicationMenu).toHaveBeenCalled())
    await vi.waitFor(() => expect(calls).toContain('window'))
    expect(calls.slice(0, 2)).toEqual(['setup', 'harden'])
    expect(created).toHaveBeenCalledWith({ dataDir, extra: true })
    expect(calls).toEqual(expect.arrayContaining(['init', 'ipc', 'window']))

    calls.length = 0
    electron.handlers.get('activate')?.()
    expect(calls).toEqual(['window'])
    electron.windows = [{}]
    electron.handlers.get('activate')?.()
    expect(calls).toEqual(['window'])
  })

  it('shuts the services down on quit, and quits when the windows close except on macOS', async () => {
    const { shell } = await stubbedShell()
    const shutdown = vi.fn()
    shell.start({ createServices: () => ({ init: async () => undefined, shutdown }), isMethod: () => true, menu: () => ({}) as never })
    await vi.waitFor(() => expect(electron.handlers.has('before-quit')).toBe(true))
    await vi.waitFor(() => expect(electron.handlers.has('activate')).toBe(true))
    electron.handlers.get('before-quit')?.()
    expect(shutdown).toHaveBeenCalledOnce()
    const platform = process.platform
    Object.defineProperty(process, 'platform', { value: 'linux' })
    electron.handlers.get('window-all-closed')?.()
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    electron.handlers.get('window-all-closed')?.()
    Object.defineProperty(process, 'platform', { value: platform })
    expect(electron.app.quit).toHaveBeenCalledOnce()
  })

  it('reports a start that fails and exits instead of leaving an unhandled rejection', async () => {
    const { shell } = await stubbedShell()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    shell.start({ createServices: () => { throw new Error('no data folder') }, isMethod: () => true, menu: () => ({}) as never })
    await vi.waitFor(() => expect(electron.app.exit).toHaveBeenCalledWith(1))
    expect(error).toHaveBeenCalledWith('The app could not start:', expect.objectContaining({ message: 'no data folder' }))
    error.mockRestore()
  })
})
