import { describe, expect, it } from 'vitest'
import { DeviceTargetSchema, FactorySchema, StepSchema, type DeviceTarget, type RunEvent } from '../src/shared/domain'
import { describeTarget, targetAvailableOn } from '../src/shared/domain-helpers'
import { createBrowserDriver, headedSupport } from '../src/core/devices/browser'
import { deviceChecks } from '../src/core/devices/checks'
import { DeviceManager } from '../src/core/devices/manager'
import { KeyedMutex } from '../src/core/devices/mutex'
import { deviceKey } from '../src/core/devices/target'
import type { DeviceDriver, DriverContext, DriverLease } from '../src/core/devices/types'
import { executeRun, type EngineEvent, type EngineHost } from '../src/core/engine/engine'
import { RunManager, type RunManagerDeps } from '../src/core/engine/run-manager'
import { AppError } from '../src/core/errors'
import { deviceCommandEnv, runCommand } from '../src/core/exec'
import { RunStore } from '../src/core/store/stores'
import { factory, host, run, scripted, step } from './engine-helpers'
import { tempDir } from './helpers'
import { harness } from './service-harness'

const parse = (input: unknown): DeviceTarget => DeviceTargetSchema.parse(input)
const android = (avd = 'Pixel_8', extra: Record<string, unknown> = {}) => parse({ kind: 'android', avd, ...extra })
const live = () => new AbortController().signal

/** A driver that records what happened, boots slowly on request and can fail. */
function fakeDriver(kind: DeviceTarget['kind'] = 'android', options: { bootMs?: number; fail?: string } = {}) {
  const log: string[] = []
  let running = 0
  let peak = 0
  const driver: DeviceDriver = {
    kind,
    list: async () => [{ kind, id: `${kind}:fake`, label: 'Fake', state: 'ready', available: true }],
    async acquire(target: DeviceTarget, context: DriverContext): Promise<DriverLease> {
      log.push(`acquire ${deviceKey(target) ?? target.kind}`)
      running++
      peak = Math.max(peak, running)
      try {
        if (options.bootMs) await new Promise((r) => setTimeout(r, options.bootMs))
        if (context.signal.aborted) throw new AppError('Cancelled', 'cancelled')
        if (options.fail) throw new AppError(options.fail, 'config')
      } catch (error) {
        running--
        throw error
      }
      return {
        device: { kind, id: deviceKey(target) ?? target.kind, label: `Fake ${kind}`, bootedByForgeloop: true },
        env: { FORGELOOP_DEVICE_KIND: kind, FORGELOOP_DEVICE_ID: deviceKey(target) ?? target.kind },
        pathDirs: [],
        release: async () => {
          running--
          log.push(`release ${deviceKey(target) ?? target.kind}`)
          return { shutDown: true }
        }
      }
    }
  }
  return { driver, log, peak: () => peak }
}

describe('device target schema', () => {
  it('fills defaults and leaves old steps and factories untouched', () => {
    expect(parse({ kind: 'browser' })).toEqual({ kind: 'browser', browser: 'chromium', headless: true, bootTimeoutSec: 240, keep: 'run' })
    const old = StepSchema.parse({ id: 'a', title: 'a', kind: 'command', command: 'npm test' })
    expect(old.target).toBeUndefined()
    expect(FactorySchema.parse({ id: 'f', name: 'n', createdAt: 1, updatedAt: 1 }).steps).toEqual([])
  })

  it('rejects names that could be mistaken for options and out-of-range timeouts', () => {
    expect(() => parse({ kind: 'android', avd: '-wipe-data' })).toThrow() // never mistaken for an option
    expect(() => parse({ kind: 'ios', device: '--help' })).toThrow()
    expect(() => parse({ kind: 'ios', device: 'iPhone 16', runtime: '-x' })).toThrow()
    expect(() => parse({ kind: 'android', avd: 'bad name; rm -rf /' })).toThrow()
    expect(() => parse({ kind: 'android', avd: '' })).toThrow()
    expect(() => parse({ kind: 'ios', device: 'iPhone 16\nPro' })).toThrow()
    expect(() => parse({ kind: 'browser', bootTimeoutSec: 5 })).toThrow()
    expect(() => parse({ kind: 'desktop' })).toThrow()
  })

  it('describes targets for the UI and knows iOS needs macOS', () => {
    expect(describeTarget(parse({ kind: 'browser', browser: 'webkit', headless: false }))).toBe('WebKit (headed)')
    expect(describeTarget(android())).toBe('Android emulator Pixel_8 (headless)')
    expect(describeTarget(parse({ kind: 'ios', device: 'iPhone 16', runtime: 'iOS-18-2' }))).toBe('iOS simulator iPhone 16 (iOS 18.2)')
    expect(describeTarget(parse({ kind: 'ios', device: 'iPhone 16', runtime: '17.5' }))).toBe('iOS simulator iPhone 16 (iOS 17.5)')
    expect(targetAvailableOn('ios', 'linux')).toBe(false)
    expect(targetAvailableOn('ios', 'darwin')).toBe(true)
    expect(targetAvailableOn('android', 'linux')).toBe(true)
  })

  it('keys exclusive devices and leaves browsers alone', () => {
    expect(deviceKey(parse({ kind: 'browser' }))).toBeNull()
    expect(deviceKey(android('Pixel_8'))).toBe('android:Pixel_8')
    expect(deviceKey(parse({ kind: 'ios', device: 'iPhone 16', runtime: 'iOS-18-2' }))).toBe('ios:iPhone 16@iOS-18-2')
  })
})

describe('KeyedMutex', () => {
  it('serves holders of one key in arrival order and lets other keys through', async () => {
    const mutex = new KeyedMutex()
    const order: string[] = []
    const first = await mutex.lock('a', live())
    const second = mutex.lock('a', live()).then((unlock) => (order.push('second'), unlock))
    const other = await mutex.lock('b', live())
    order.push('other')
    other()
    await new Promise((r) => setTimeout(r, 10))
    expect(order).toEqual(['other'])
    first()
    ;(await second)()
    expect(order).toEqual(['other', 'second'])
  })

  it('stops waiting when cancelled, without blocking the holder behind it', async () => {
    const mutex = new KeyedMutex()
    const first = await mutex.lock('a', live())
    const controller = new AbortController()
    const waiting = mutex.lock('a', controller.signal)
    const behind = mutex.lock('a', live())
    controller.abort()
    await expect(waiting).rejects.toMatchObject({ code: 'cancelled' })
    first()
    ;(await behind)()
  })

  it('refuses to start when already cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(new KeyedMutex().lock('a', controller.signal)).rejects.toMatchObject({ code: 'cancelled' })
  })
})

describe('browser driver', () => {
  const noExe = () => null

  it('hands a headless browser its name and nothing else', async () => {
    const lease = await createBrowserDriver({ env: {}, platform: 'linux', findExecutable: noExe }).acquire(parse({ kind: 'browser', browser: 'firefox' }), { signal: live() })
    expect(lease.env).toEqual({ FORGELOOP_BROWSER: 'firefox', FORGELOOP_HEADLESS: '1' })
    expect(lease.wrap).toBeUndefined()
    expect(lease.device).toMatchObject({ id: 'browser:firefox', label: 'Firefox (headless)', bootedByForgeloop: false })
    expect(await lease.release()).toEqual({ shutDown: false })
  })

  it('passes the user screen to a headed browser when there is one', async () => {
    const env = { DISPLAY: ':1', XAUTHORITY: '/home/u/.Xauthority', SECRET: 'no' }
    const lease = await createBrowserDriver({ env, platform: 'linux', findExecutable: noExe }).acquire(parse({ kind: 'browser', headless: false }), { signal: live() })
    expect(lease.env).toEqual({ FORGELOOP_BROWSER: 'chromium', FORGELOOP_HEADLESS: '0', DISPLAY: ':1', XAUTHORITY: '/home/u/.Xauthority' })
    expect(lease.wrap).toBeUndefined()
  })

  it('starts a headed browser on a virtual display when the session has no screen', async () => {
    const lease = await createBrowserDriver({ env: {}, platform: 'linux', findExecutable: (c) => (c === 'xvfb-run' ? '/usr/bin/xvfb-run' : null) }).acquire(parse({ kind: 'browser', headless: false }), { signal: live() })
    expect(lease.wrap).toEqual({ file: '/usr/bin/xvfb-run', args: ['-a'] })
  })

  it('explains what is missing for a headed browser without a screen or xvfb', async () => {
    const driver = createBrowserDriver({ env: {}, platform: 'linux', findExecutable: noExe })
    await expect(driver.acquire(parse({ kind: 'browser', headless: false }), { signal: live() })).rejects.toThrow(/xvfb/)
    expect(headedSupport({ env: {}, platform: 'linux', findExecutable: noExe }).how).toBe('none')
    expect(headedSupport({ env: {}, platform: 'darwin', findExecutable: noExe }).how).toBe('native')
  })

  it('lists the three browsers and notes the ones missing from the Playwright folder', async () => {
    const home = await tempDir('aif-home-')
    const cache = `${home}/.cache/ms-playwright`
    await (await import('node:fs/promises')).mkdir(`${cache}/chromium-1234`, { recursive: true })
    const list = await createBrowserDriver({ env: {}, platform: 'linux', homeDir: home, findExecutable: noExe }).list()
    expect(list.map((d) => d.id)).toEqual(['browser:chromium', 'browser:firefox', 'browser:webkit'])
    expect(list.every((d) => d.available)).toBe(true)
    expect(list[0]?.note).toBeUndefined()
    expect(list[1]?.note).toMatch(/Playwright browser folder/)
  })

  it('reports setup rows without failing when headed is not possible', async () => {
    expect((await deviceChecks({ env: {}, platform: 'linux', findExecutable: noExe }))[0]).toMatchObject({ status: 'ok', fix: expect.stringContaining('xvfb') })
    expect((await deviceChecks({ env: { DISPLAY: ':0' }, platform: 'linux', findExecutable: noExe }))[0]).toMatchObject({ status: 'ok', detail: expect.stringContaining('current display') })
    expect((await deviceChecks({ env: {}, platform: 'win32' }))[0]).toMatchObject({ status: 'warn' })
  })
})

describe('DeviceManager', () => {
  const ctx = (runId: string) => ({ runId, signal: live() })

  it('reuses a keep-run device across steps of one run and releases it at the end of the run', async () => {
    const { driver, log } = fakeDriver()
    const manager = new DeviceManager({ android: driver })
    const first = await manager.acquire(android(), ctx('r1'))
    expect(first.device).toMatchObject({ reused: false, bootedByForgeloop: true })
    await first.release()
    const second = await manager.acquire(android(), ctx('r1'))
    expect(second.device.reused).toBe(true)
    expect(second.device.bootMs).toBe(0)
    expect(log).toEqual(['acquire android:Pixel_8'])
    expect(await manager.releaseRun('r1')).toEqual([{ id: 'android:Pixel_8', label: 'Fake android', shutDown: true }])
    expect(log).toEqual(['acquire android:Pixel_8', 'release android:Pixel_8'])
    expect(await manager.releaseRun('r1')).toEqual([])
  })

  it('releases a keep-step device when the step lets go, and boots again next time', async () => {
    const { driver, log } = fakeDriver()
    const manager = new DeviceManager({ android: driver })
    const target = android('Pixel_8', { keep: 'step' })
    await (await manager.acquire(target, ctx('r1'))).release()
    await (await manager.acquire(target, ctx('r1'))).release()
    expect(log).toEqual(['acquire android:Pixel_8', 'release android:Pixel_8', 'acquire android:Pixel_8', 'release android:Pixel_8'])
  })

  it('makes a second run wait for the device and honours cancel while waiting', async () => {
    const { driver, log, peak } = fakeDriver('android', { bootMs: 20 })
    const manager = new DeviceManager({ android: driver })
    await manager.acquire(android(), ctx('r1'))
    const second = manager.acquire(android(), ctx('r2'))
    const controller = new AbortController()
    const third = manager.acquire(android(), { runId: 'r3', signal: controller.signal })
    await new Promise((r) => setTimeout(r, 60))
    expect(log).toEqual(['acquire android:Pixel_8']) // r2 and r3 are waiting
    controller.abort()
    await expect(third).rejects.toMatchObject({ code: 'cancelled' })
    await manager.releaseRun('r1')
    expect((await second).device.reused).toBe(false)
    await manager.releaseRun('r2')
    expect(peak()).toBe(1)
  })

  it('does not hold the device when booting fails or the kind has no driver', async () => {
    const { driver, log } = fakeDriver('android', { fail: 'emulator not found' })
    const manager = new DeviceManager({ android: driver })
    await expect(manager.acquire(android(), ctx('r1'))).rejects.toThrow('emulator not found')
    await expect(manager.acquire(android(), ctx('r2'))).rejects.toThrow('emulator not found') // not stuck behind the failed holder
    expect(log).toEqual(['acquire android:Pixel_8', 'acquire android:Pixel_8'])
    await expect(manager.acquire(parse({ kind: 'ios', device: 'iPhone 16' }), ctx('r1'))).rejects.toThrow(/not available in this build/)
  })

  it('does not serialise browsers and never caches them', async () => {
    const manager = new DeviceManager({ browser: createBrowserDriver({ env: {}, platform: 'linux' }) })
    const [a, b] = await Promise.all([manager.acquire(parse({ kind: 'browser' }), ctx('r1')), manager.acquire(parse({ kind: 'browser' }), ctx('r1'))])
    expect(a.device.reused).toBe(false)
    expect(b.device.reused).toBe(false)
    expect(await manager.releaseRun('r1')).toEqual([])
  })

  it('releaseAll lets go of everything still held and lists devices even when a driver breaks', async () => {
    const { driver, log } = fakeDriver()
    const broken: DeviceDriver = { kind: 'ios', list: async () => Promise.reject(new Error('no xcrun')), acquire: async () => Promise.reject(new Error('no')) }
    const manager = new DeviceManager({ android: driver, ios: broken })
    await manager.acquire(android(), ctx('r1'))
    await manager.releaseAll()
    expect(log).toContain('release android:Pixel_8')
    const list = await manager.list()
    expect(list.find((d) => d.kind === 'ios')).toMatchObject({ available: false, reason: 'no xcrun' })
  })
})

describe.skipIf(process.platform === 'win32')('commands on a device', () => {
  it('accepts only device environment names and absolute tool folders', () => {
    expect(deviceCommandEnv({ extraEnv: { ANDROID_SERIAL: 'emulator-5554', FORGELOOP_DEVICE_KIND: 'android' }, extraPath: ['/sdk/platform-tools'] }, { PATH: '/usr/bin' })).toMatchObject({
      ANDROID_SERIAL: 'emulator-5554',
      FORGELOOP_DEVICE_KIND: 'android',
      PATH: '/sdk/platform-tools:/usr/bin'
    })
    for (const key of ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'PATH', 'HOME', 'LD_PRELOAD', 'forgeloop_x'])
      expect(() => deviceCommandEnv({ extraEnv: { [key]: 'x' } })).toThrow(/may not set/)
    expect(() => deviceCommandEnv({ extraEnv: { DISPLAY: 'a\0b' } })).toThrow(/not valid/)
    expect(() => deviceCommandEnv({ extraPath: ['relative/bin'] })).toThrow(/absolute/)
  })

  it('runs the literal command with the device environment, through a wrapper when asked', async () => {
    const cwd = await tempDir()
    const result = await runCommand('echo "$FORGELOOP_DEVICE_KIND|$WRAPPED|$(printf %s \'a b\')"', {
      cwd,
      signal: live(),
      timeoutMs: 10_000,
      extraEnv: { FORGELOOP_DEVICE_KIND: 'browser' },
      wrap: { file: '/usr/bin/env', args: ['WRAPPED=yes'] }
    })
    expect(result).toMatchObject({ exitCode: 0, output: 'browser|yes|a b\n' })
  })

  it('does not leak the app environment through a device lease', async () => {
    const cwd = await tempDir()
    process.env.AIF_DEVICE_SECRET = 'hunter2'
    try {
      const result = await runCommand('env', { cwd, signal: live(), timeoutMs: 10_000, extraEnv: { FORGELOOP_DEVICE_KIND: 'browser' } })
      expect(result.output).not.toContain('hunter2')
      expect(result.output).toContain('FORGELOOP_DEVICE_KIND=browser')
    } finally {
      delete process.env.AIF_DEVICE_SECRET
    }
  })

  it('rejects a wrapper that is not an absolute program path', async () => {
    const cwd = await tempDir()
    await expect(runCommand('true', { cwd, signal: live(), timeoutMs: 1000, wrap: { file: 'xvfb-run', args: [] } })).rejects.toThrow(/wrapper/)
  })
})

describe('command steps with a device target', () => {
  const project = { context: { projectPath: '/proj', include: [], exclude: [], maxBytes: 60_000, includeTree: true } }
  const deviceStep = (target: unknown = { kind: 'android', avd: 'Pixel_8' }, extra: Record<string, unknown> = {}) =>
    step({ id: 'cmd', prompt: '', kind: 'command', command: 'adb devices', target: parse(target), ...extra } as never)

  function setup(driver: DeviceDriver, options: { approve?: 'approve' | 'reject'; trust?: boolean } = {}) {
    const manager = new DeviceManager({ android: driver })
    const order: string[] = []
    const calls: Parameters<EngineHost['runCommand']>[1][] = []
    const { h, events } = host(scripted(() => 'x'), {
      requestApproval: async () => (order.push('approval'), { action: options.approve ?? 'approve' }),
      runCommand: async (_command, request) => {
        order.push('command')
        calls.push(request)
        return { exitCode: 0, output: 'ok\n', timedOut: false }
      },
      devices: { acquire: (target, signal) => (order.push('acquire'), manager.acquire(target, { runId: 'r', signal })) }
    })
    return { h, events, order, calls, manager }
  }

  const go = (f: ReturnType<typeof factory>, h: EngineHost) => {
    const r = run(f)
    return executeRun({ run: r, host: h, signal: live(), retryDelayMs: 1 }).then(() => r)
  }

  it('boots only after the approval, gives the command the device environment and records the device', async () => {
    const { driver, log } = fakeDriver()
    const { h, events, order, calls } = setup(driver)
    const r = await go(factory([deviceStep()], project), h)
    expect(order).toEqual(['approval', 'acquire', 'command'])
    expect(calls[0]).toMatchObject({ extraEnv: { FORGELOOP_DEVICE_KIND: 'android', FORGELOOP_DEVICE_ID: 'android:Pixel_8' }, extraPath: [] })
    const done = r.stepRuns[0]
    expect(done?.status).toBe('succeeded')
    expect(done?.device).toMatchObject({ id: 'android:Pixel_8', label: 'Fake android', bootedByForgeloop: true, reused: false })
    expect(done?.output).toBe('ok\ndevice: Fake android\nexit code: 0')
    expect(events.find((e): e is Extract<EngineEvent, { type: 'device.ready' }> => e.type === 'device.ready')?.path).toBe('cmd')
    expect(log).toEqual(['acquire android:Pixel_8']) // keep: run, so still booted until the run ends
  })

  it('does not boot anything when the approval is rejected', async () => {
    const { driver, log } = fakeDriver()
    const { h, order } = setup(driver, { approve: 'reject' })
    const r = await go(factory([deviceStep()], project), h)
    expect(r.status).toBe('cancelled')
    expect(order).toEqual(['approval'])
    expect(log).toEqual([])
  })

  it('releases a keep-step device even when the command fails', async () => {
    const { driver, log } = fakeDriver()
    const { h } = setup(driver)
    const failing: EngineHost = { ...h, runCommand: async () => ({ exitCode: 1, output: '', timedOut: false }) }
    const r = await go(factory([deviceStep({ kind: 'android', avd: 'Pixel_8', keep: 'step' })], { ...project, trustCommands: true }), failing)
    expect(r.status).toBe('failed')
    expect(log).toEqual(['acquire android:Pixel_8', 'release android:Pixel_8'])
  })

  it('fails the step when the device does not start, even with allowFailure', async () => {
    const { driver } = fakeDriver('android', { fail: 'No AVD named Pixel_8.' })
    const { h, calls } = setup(driver)
    const r = await go(factory([deviceStep(undefined, { allowFailure: true })], { ...project, trustCommands: true }), h)
    expect(r.status).toBe('failed')
    expect(r.error).toBe('Could not prepare Android emulator Pixel_8 (headless): No AVD named Pixel_8.')
    expect(calls).toHaveLength(0)
  })

  it('fails clearly when the build has no devices, or when a model step has a target', async () => {
    const { h } = host(scripted(() => 'x'), { runCommand: async () => ({ exitCode: 0, output: '', timedOut: false }) })
    const r = await go(factory([deviceStep()], { ...project, trustCommands: true }), h)
    expect(r.error).toMatch(/cannot run steps on Android emulator Pixel_8/)

    const { driver } = fakeDriver()
    const model = step({ id: 'm', prompt: 'x', kind: 'custom', target: parse({ kind: 'browser' }) } as never)
    const r2 = await go(factory([model], project), setup(driver).h)
    expect(r2.error).toMatch(/only command steps/)
  })
})

describe('RunManager and devices', () => {
  it('releases what the run kept before run.finished and records it', async () => {
    const { driver, log } = fakeDriver()
    const devices = new DeviceManager({ android: driver })
    const f = factory([step({ id: 'cmd', prompt: '', kind: 'command', command: 'adb devices', target: android() } as never)], {
      trustCommands: true,
      context: { projectPath: '/proj', include: [], exclude: [], maxBytes: 60_000, includeTree: true }
    })
    const published: RunEvent[] = []
    const runs = new RunStore(await tempDir('aif-rm-'))
    const deps: RunManagerDeps = {
      runs,
      getFactory: async () => f,
      resolveProvider: async () => {
        throw new Error('not used')
      },
      buildFiles: async () => '',
      buildMemory: async () => '',
      buildDiff: async () => '',
      buildItem: async () => '',
      resolveOrigin: async () => {
        throw new Error('not used')
      },
      runCommand: async () => ({ exitCode: 0, output: '', timedOut: false }),
      devices,
      remember: async () => 'mem',
      maxRunsKept: async () => 0,
      publish: (event) => void published.push(event)
    }
    const manager = new RunManager(deps)
    const { runId } = await manager.start({ factoryId: f.id, input: 'x' })
    await manager.wait(runId)
    const types = published.map((e) => e.type)
    expect(types.indexOf('device.ready')).toBeGreaterThan(-1)
    expect(types.indexOf('device.released')).toBeGreaterThan(types.indexOf('device.ready'))
    expect(types.indexOf('device.released')).toBeLessThan(types.indexOf('run.finished'))
    expect(published.find((e) => e.type === 'device.released')).toMatchObject({ id: 'android:Pixel_8', shutDown: true })
    expect(log).toEqual(['acquire android:Pixel_8', 'release android:Pixel_8'])
    // gap-free sequence, with the new events persisted like any other
    const stored = await runs.events(runId)
    expect(stored.map((e) => e.seq)).toEqual(stored.map((_, i) => i + 1))
  })

  it('services expose the device list and a browser row in the setup checklist', async () => {
    const { driver } = fakeDriver('android')
    // A fake iOS driver too: on a Mac the real one asks `xcrun simctl`, whose first call can take longer than a test may.
    const { driver: ios } = fakeDriver('ios')
    const h = await harness({ deviceDrivers: [driver, ios] })
    const list = await h.api.devices.list()
    expect(list.map((d) => d.id)).toEqual(expect.arrayContaining(['browser:chromium', 'android:fake', 'ios:fake']))
    expect((await h.api.app.doctor()).some((c) => c.id === 'devices-browser')).toBe(true)
    h.api.shutdown()
  })
})
