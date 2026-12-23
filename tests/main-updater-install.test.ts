import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { app, autoUpdater } = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const app = Object.assign(new EventEmitter(), { isPackaged: true, logs: '', getPath: () => app.logs })
  return { app, autoUpdater: Object.assign(new EventEmitter(), { isUpdaterActive: () => true, quitAndInstall: vi.fn() }) }
})
vi.mock('electron', () => ({ app, autoUpdater: {} }))
vi.mock('electron-updater', () => ({ default: { autoUpdater } }))

const platform = process.platform
const resourcesPath = process.resourcesPath
Object.defineProperty(process, 'platform', { value: 'linux' })
Object.defineProperty(process, 'resourcesPath', { value: tmpdir(), configurable: true })
const { createHostUpdater } = await import('../src/main/updater')
const { createLeaveGuard } = await import('../src/main/leave-guard')

/** Restart to update on Linux: the package is replaced first, then the app quits. */
describe('installing an update with unsaved edits', () => {
  const ask = vi.fn(async () => true)
  beforeEach(async () => {
    app.logs = await mkdtemp(join(tmpdir(), 'aif-updater-'))
    app.removeAllListeners()
    ask.mockClear().mockResolvedValue(true)
    autoUpdater.quitAndInstall.mockReset()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterAll(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    Object.defineProperty(process, 'resourcesPath', { value: resourcesPath, configurable: true })
  })

  it('asks before it installs, and nothing holds the quit that follows', async () => {
    const guard = createLeaveGuard(ask)
    const updater = createHostUpdater(guard)
    guard.report(['project'])
    ask.mockResolvedValueOnce(false)
    expect(await updater.mayQuit?.()).toBe(false)
    expect(guard.holds()).toBe(true)
    expect(await updater.mayQuit?.()).toBe(true)
    autoUpdater.quitAndInstall.mockImplementationOnce(() => {
      expect(guard.holds()).toBe(false)
      app.emit('before-quit', { defaultPrevented: false })
    })
    await updater.install()
    expect(guard.holds()).toBe(false)
  })

  it('asks again after an install that failed, even when an earlier quit was cancelled', async () => {
    const guard = createLeaveGuard(ask)
    const updater = createHostUpdater(guard)
    guard.report(['project'])
    app.emit('before-quit', { defaultPrevented: true }) // the person pressed Quit, then Cancel
    autoUpdater.quitAndInstall.mockImplementationOnce(() => void autoUpdater.emit('error', new Error('pkexec was dismissed')))
    await expect(updater.install()).rejects.toThrow('pkexec was dismissed')
    expect(guard.holds()).toBe(true)

    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    try {
      const nothing = expect(updater.install()).rejects.toThrow('the installer did not start')
      await vi.waitFor(() => expect(autoUpdater.quitAndInstall).toHaveBeenCalledTimes(2))
      await vi.advanceTimersByTimeAsync(6000)
      await nothing
    } finally {
      vi.useRealTimers()
    }
    expect(guard.holds()).toBe(true)
  })
})
