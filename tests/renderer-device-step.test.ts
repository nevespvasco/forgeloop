import { describe, expect, it, vi } from 'vitest'
import type { DeviceInfo, DeviceStepConfig, Factory, MobileTarget, Run, RunEvent, StepRun } from '../src/shared/domain'
import { describeEvent, eventTone } from '../src/renderer/src/features/history/auditDetails'
import { deviceForTarget, deviceOptionLabel, pickableDevices, targetChoice, targetForChoice, targetForDevice, withApp, withPlatform, withPlatformOn, withTests, withoutSetting, withoutTests } from '../src/renderer/src/lib/deviceStep'
import { describeMissingFolder, folderBlocksRun, missingFolderUses, stepFolderNeeds } from '../src/renderer/src/lib/projectFolder'
import { gatesFromEvents, reduceRunEvent, type LiveRun } from '../src/renderer/src/lib/runReducer'
import { LEAF_KINDS, changeLeafKind, countDeviceSteps, countLeafSteps, createStep } from '../src/renderer/src/lib/steps'

// The mock uses `window.setTimeout` for latency; the node test environment has no window.
vi.stubGlobal('window', { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis), location: { search: '' } })
const { createMockApi } = await import('../src/renderer/src/api/mock')

const pixel: DeviceInfo = { kind: 'android', id: 'android:Pixel_8', label: 'Pixel_8', name: 'Pixel_8', state: 'stopped', available: true }
const iphone: DeviceInfo = { kind: 'ios', id: 'ios:AAA', label: 'iPhone 16 (iOS 18.2)', name: 'iPhone 16', runtime: 'iOS-18-2', state: 'running', available: true }
const noSdk: DeviceInfo = { kind: 'android', id: 'android:*', label: 'Android emulator', state: 'stopped', available: false, reason: 'The Android emulator was not found.' }

describe('the device step in the editor helpers', () => {
  it('is a leaf kind that starts with nothing chosen and no action on', () => {
    expect(LEAF_KINDS).toContain('device')
    const step = createStep('device')
    expect(step).toMatchObject({ kind: 'device', title: 'Run the app', gate: 'none', app: { web: { command: '', keep: 'until-stopped', open: true, screenshot: false } } })
    expect(step.device).toBeUndefined() // new steps use `app`; `device` is only read from steps saved before
    expect(step.app?.android).toBeUndefined()
    expect(countLeafSteps([step])).toBe(0) // not a model call
    expect(countDeviceSteps([step, createStep('command')])).toBe(1)
  })

  it('drops the device settings and the command target when the kind changes, so nothing lingers in the file', () => {
    const device = { ...createStep('device'), device: { platform: 'android' as const, screenshot: true } }
    const away = changeLeafKind(device, 'review')
    expect('device' in away).toBe(false)
    expect('app' in away).toBe(false)
    expect(away.prompt).not.toBe('') // a model step gets its starting prompt back

    const command = { ...createStep('command'), command: 'adb devices', target: { kind: 'browser' as const, browser: 'chromium' as const, headless: true, bootTimeoutSec: 240, keep: 'run' as const } }
    const model = changeLeafKind(command, 'generate')
    expect('target' in model).toBe(false) // the engine would fail a model step that kept one
    expect('command' in model).toBe(false)

    const configured = { ...device, device: { platform: 'ios' as const, screenshot: false } }
    expect(changeLeafKind(configured, 'device')).toBe(configured)
    expect(changeLeafKind(createStep('custom'), 'device').app?.web?.command).toBe('')
  })

  it('needs the project folder only for the actions that use project files', () => {
    const { app: _app, ...base } = createStep('device')
    const step = { ...base, app: { android: { platform: 'android' as const, screenshot: false } } }
    expect(stepFolderNeeds(step)).toEqual([])
    // The web part starts the dev server in the folder, so it always needs one.
    expect(stepFolderNeeds(createStep('device'))).toEqual(['device'])
    const installs = { ...step, app: { android: { ...step.app.android, install: { path: 'app.apk', reinstall: false, clearData: false } } } }
    expect(stepFolderNeeds(installs)).toEqual(['device'])
    expect(stepFolderNeeds({ ...installs, disabled: true })).toEqual([])
    const uses = missingFolderUses({ context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true }, steps: [installs] })
    expect(folderBlocksRun(uses)).toBe(true)
    expect(describeMissingFolder(uses)).toBe('Device steps that install an app or run tests fail.')
    expect(missingFolderUses({ context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true }, steps: [step] })).toEqual([])
  })
})

describe('picking a device', () => {
  it('lists only real, named devices of the platform, and says which are running or unavailable', () => {
    expect(pickableDevices([pixel, iphone, noSdk], 'android')).toEqual([pixel])
    expect(pickableDevices([pixel, iphone, noSdk], 'ios')).toEqual([iphone])
    expect(deviceOptionLabel(pixel)).toBe('Pixel_8 — stopped')
    expect(deviceOptionLabel(iphone)).toBe('iPhone 16 (iOS 18.2) — running')
    expect(deviceOptionLabel({ ...pixel, available: false })).toBe('Pixel_8 — not available')
  })

  it('stores the name (portable between computers), keeps the boot options and finds the device again', () => {
    const android = targetForDevice(pixel) as Extract<MobileTarget, { kind: 'android' }>
    expect(android).toEqual({ kind: 'android', avd: 'Pixel_8', headless: true, coldBoot: false, bootTimeoutSec: 240, keep: 'run' })
    const tuned = { ...android, headless: false, coldBoot: true, bootTimeoutSec: 120, keep: 'step' as const }
    expect(targetForDevice({ ...pixel, name: 'Tablet', id: 'android:Tablet', label: 'Tablet' }, tuned)).toEqual({ kind: 'android', avd: 'Tablet', headless: false, coldBoot: true, bootTimeoutSec: 120, keep: 'step' })
    expect(targetForDevice(iphone, tuned)).toEqual({ kind: 'ios', device: 'iPhone 16', runtime: 'iOS-18-2', bootTimeoutSec: 120, keep: 'step' })
    expect(targetForDevice(noSdk)).toBeUndefined()

    expect(deviceForTarget(android, [pixel, iphone])).toBe(pixel)
    expect(deviceForTarget(targetForDevice(iphone), [pixel, iphone])).toBe(iphone)
    expect(deviceForTarget({ kind: 'ios', device: 'iPhone 16', runtime: '18.2', bootTimeoutSec: 240, keep: 'run' }, [iphone])).toBe(iphone) // `18.2` and `iOS-18-2` are one runtime
    expect(deviceForTarget({ kind: 'ios', device: 'iPhone 16', runtime: 'iOS-17-5', bootTimeoutSec: 240, keep: 'run' }, [iphone])).toBeUndefined()
    expect(deviceForTarget({ ...android, avd: 'From_a_teammate' }, [pixel])).toBeUndefined()
  })

  it('drops a device of the other platform when the platform changes, and keeps every other setting', () => {
    const config: DeviceStepConfig = { platform: 'android', screenshot: true, appId: 'com.example.app', target: targetForDevice(pixel) as MobileTarget }
    const ios = withPlatform(config, 'ios')
    expect(ios).toMatchObject({ platform: 'ios', screenshot: true, appId: 'com.example.app' })
    expect('target' in ios).toBe(false)
    expect(withPlatform(config, 'android')).toBe(config)
    expect(withPlatform({ ...config, platform: 'ios', target: targetForDevice(iphone) as MobileTarget }, 'ios').target?.kind).toBe('ios')
  })

  it('switches tests on and off for the current platform only', () => {
    const base: DeviceStepConfig = { platform: 'android', screenshot: false }
    const on = withTests(base)
    expect(on.test).toEqual({ android: { module: 'app', task: 'connectedDebugAndroidTest' } })
    expect(withoutSetting(withoutTests(on), 'test')).toEqual(base)
    expect('test' in withoutTests(on)).toBe(false)

    const both = withTests({ ...withPlatform(on, 'ios') })
    expect(both.test).toEqual({ android: { module: 'app', task: 'connectedDebugAndroidTest' }, ios: { container: '', scheme: '' } })
    expect(withoutTests(both).test).toEqual({ android: { module: 'app', task: 'connectedDebugAndroidTest' } }) // the Android setup survives
  })
})

describe('the command step\'s "Run on" list', () => {
  const devices = [pixel, iphone, noSdk]

  it('means this computer until something is picked, and finds the choice again from the stored target', () => {
    expect(targetChoice(undefined, devices)).toEqual({ value: '', missing: false })
    expect(targetChoice({ kind: 'browser', browser: 'webkit', headless: true, bootTimeoutSec: 240, keep: 'run' }, devices)).toEqual({ value: 'browser:webkit', missing: false })
    expect(targetChoice(targetForDevice(pixel), devices)).toEqual({ value: 'android:Pixel_8', missing: false })
    expect(targetChoice({ kind: 'android', avd: 'From_a_teammate', headless: true, coldBoot: false, bootTimeoutSec: 240, keep: 'run' }, devices)).toEqual({ value: '__missing__', missing: true })
  })

  it('builds the target for a browser or a listed device, keeping the options that still apply', () => {
    expect(targetForChoice('', devices)).toBeUndefined()
    expect(targetForChoice('browser:firefox', devices)).toEqual({ kind: 'browser', browser: 'firefox', headless: true, bootTimeoutSec: 240, keep: 'run' })
    expect(targetForChoice('browser:netscape', devices)).toBeUndefined()
    expect(targetForChoice('android:*', devices)).toBeUndefined() // a row that only explains why there is nothing to pick
    const headed = targetForChoice('browser:chromium', devices, { kind: 'browser', browser: 'webkit', headless: false, bootTimeoutSec: 60, keep: 'step' })
    expect(headed).toEqual({ kind: 'browser', browser: 'chromium', headless: false, bootTimeoutSec: 60, keep: 'step' })
    expect(targetForChoice('android:Pixel_8', devices, headed)).toEqual({ kind: 'android', avd: 'Pixel_8', headless: true, coldBoot: false, bootTimeoutSec: 240, keep: 'run' }) // a browser's options mean nothing to an emulator
    const emulator = targetForChoice('android:Pixel_8', devices) as MobileTarget
    expect(targetForChoice('ios:AAA', devices, emulator)).toMatchObject({ kind: 'ios', bootTimeoutSec: 240, keep: 'run' })
    expect(targetForChoice('ios:AAA', devices)).toEqual({ kind: 'ios', device: 'iPhone 16', runtime: 'iOS-18-2', bootTimeoutSec: 240, keep: 'run' })
  })
})

describe('the audit trail and the live run of a device step', () => {
  const base = { seq: 1, ts: 1, runId: 'r1' }
  const event = (body: Record<string, unknown>) => ({ ...base, ...body }) as RunEvent

  it('says what each action did', () => {
    const ok = event({ type: 'device.action', path: 'dev', action: 'install', ok: true, ms: 3400 })
    expect(describeEvent(ok)).toBe('Install · ok · 3.4s · dev')
    expect(eventTone(ok)).toBe('success')
    const bad = event({ type: 'device.action', path: 'dev', action: 'test', ok: false, ms: 18200, detail: 'Exit code 1\nmore' })
    expect(describeEvent(bad)).toBe('Run tests · failed · 18.2s · Exit code 1 · dev')
    expect(eventTone(bad)).toBe('warning')
  })

  const factory = { id: 'f1', name: 'Demo', description: '', context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true }, inputHint: '', steps: [], createdAt: 0, updatedAt: 0, pinned: false } as unknown as Factory
  const run = { id: 'r1', factoryId: 'f1', factoryName: 'Demo', input: 'x', status: 'running', startedAt: 1, stepRuns: [], usage: { inputTokens: 0, outputTokens: 0 }, factory } as Run
  const stepRun = (patch: Partial<StepRun> = {}): StepRun => ({ path: 'dev', stepId: 'dev', title: 'Device', kind: 'device', status: 'running', output: '', ...patch })
  const fold = (events: RunEvent[]) => events.reduce<LiveRun | undefined>((live, e) => reduceRunEvent(live, e), undefined)

  it('adds each action to its step as it happens, and ignores one for a step it does not know', () => {
    const live = fold([
      event({ seq: 1, type: 'run.started', run }),
      event({ seq: 2, type: 'step.started', step: stepRun() }),
      event({ seq: 3, type: 'device.action', path: 'dev', action: 'install', ok: true, ms: 100 }),
      event({ seq: 4, type: 'device.action', path: 'nope', action: 'launch', ok: true, ms: 1 }),
      event({ seq: 5, type: 'device.action', path: 'dev', action: 'launch', ok: false, ms: 200, detail: 'no launcher' })
    ])
    expect(live?.run.stepRuns).toHaveLength(1)
    expect(live?.run.stepRuns[0]?.deviceActions).toEqual([
      { action: 'install', ok: true, ms: 100 },
      { action: 'launch', ok: false, ms: 200, detail: 'no launcher' }
    ])
  })

  it('asks for approval like a command does', () => {
    const waiting = stepRun({ status: 'awaiting-approval' })
    expect(gatesFromEvents([event({ seq: 1, type: 'approval.requested', path: 'dev', gate: 'before', step: waiting })])).toEqual({ dev: 'before' })
  })
})

describe('the mock API (dev:ui) runs a device step like the real one', () => {
  const waitFor = async (check: () => Promise<boolean>, ms = 8000): Promise<void> => {
    const start = Date.now()
    while (!(await check())) {
      if (Date.now() - start > ms) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 10))
    }
  }

  it('lists emulators and simulators to pick from, with the names a step stores', async () => {
    const devices = await createMockApi().devices.list()
    expect(devices.filter((d) => d.kind === 'android').map((d) => d.name)).toEqual(['Pixel_8_API_35', 'Pixel_Tablet_API_34'])
    expect(devices.find((d) => d.kind === 'ios' && d.runtime === 'iOS-18-2')?.name).toBe('iPhone 16')
  })

  it('asks first, runs the switched-on actions in order and keeps a screenshot', async () => {
    const api = createMockApi()
    const seeded = (await api.factories.list())[0] as Factory
    const { app: _app, ...base } = createStep('device')
    const device = {
      ...base,
      id: 'dev',
      // A step saved before `app` existed (only `device`) still runs.
      device: {
        platform: 'android' as const,
        target: targetForDevice((await api.devices.list()).find((d) => d.name === 'Pixel_8_API_35') as DeviceInfo) as MobileTarget,
        appId: 'com.example.app',
        install: { path: 'app/build/outputs/apk/debug/app-debug.apk', reinstall: false, clearData: false },
        launch: {},
        screenshot: true
      }
    }
    const factory = await api.factories.save({ ...seeded, id: 'fac_device', name: 'Device check', steps: [device] })
    const { runId } = await api.runs.start({ factoryId: factory.id, input: 'check the app' })
    await waitFor(async () => (await api.runs.get(runId))!.stepRuns.some((s) => s.status === 'awaiting-approval'))
    expect((await api.runs.get(runId))!.stepRuns[0]).toMatchObject({ kind: 'device', gate: 'before' })
    expect((await api.runs.get(runId))!.stepRuns[0]?.prompt).toContain('Install app/build/outputs/apk/debug/app-debug.apk')

    await api.runs.resolveApproval(runId, 'dev', { action: 'approve' })
    await waitFor(async () => (await api.runs.get(runId))!.status === 'succeeded')
    const done = (await api.runs.get(runId))!.stepRuns[0]!
    expect(done.deviceActions?.map((a) => a.action)).toEqual(['install', 'launch', 'screenshot'])
    expect(done.screenshots).toHaveLength(1)
    expect(done.usage).toBeUndefined()
    expect(await api.runs.screenshot(runId, done.screenshots![0]!.name)).toMatch(/^data:image\//)
    const types = (await api.runs.events(runId)).map((e) => e.type)
    expect(types.filter((t) => t === 'device.action')).toHaveLength(3)
  })

  it('fails a step with no device chosen before asking anything', async () => {
    const api = createMockApi()
    const seeded = (await api.factories.list())[0] as Factory
    const { app: _app, ...base } = createStep('device')
    const factory = await api.factories.save({ ...seeded, id: 'fac_device_empty', name: 'Device empty', steps: [{ ...base, id: 'dev', app: { android: { platform: 'android', screenshot: false } } }] })
    const { runId } = await api.runs.start({ factoryId: factory.id, input: 'x' })
    await waitFor(async () => (await api.runs.get(runId))!.status === 'failed')
    expect((await api.runs.get(runId))!.error).toBe('Choose an emulator or simulator for "Run the app".')
  })
})

describe('Run the app in the editor, the live run and the mock', () => {
  const base = { seq: 1, ts: 1, runId: 'r1' }
  const event = (body: Record<string, unknown>) => ({ ...base, ...body }) as RunEvent
  const factory = { id: 'f1', name: 'Demo', description: '', context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true }, inputHint: '', steps: [], createdAt: 0, updatedAt: 0, pinned: false } as unknown as Factory
  const run = { id: 'r1', factoryId: 'f1', factoryName: 'Demo', input: 'x', status: 'running', startedAt: 1, stepRuns: [], usage: { inputTokens: 0, outputTokens: 0 }, factory } as Run
  const stepRun = (patch: Partial<StepRun> = {}): StepRun => ({ path: 'dev', stepId: 'dev', title: 'Run the app', kind: 'device', status: 'running', output: '', ...patch })
  const fold = (events: RunEvent[]) => events.reduce<LiveRun | undefined>((live, e) => reduceRunEvent(live, e), undefined)
  const waitFor = async (check: () => Promise<boolean>, ms = 8000): Promise<void> => {
    const start = Date.now()
    while (!(await check())) {
      if (Date.now() - start > ms) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 10))
    }
  }

  it('turns a platform on with a starting point and off without a trace, and folds an older step into `app` on the first edit', () => {
    const on = withPlatformOn({}, 'web', true)
    expect(on.web).toMatchObject({ command: '', keep: 'until-stopped', open: true })
    expect(withPlatformOn(on, 'web', true)).toBe(on) // already on: nothing changes
    expect(withPlatformOn(on, 'android', true).android).toEqual({ platform: 'android', screenshot: false })
    expect('web' in withPlatformOn(on, 'web', false)).toBe(false)
    expect(withPlatformOn({ android: { platform: 'android', screenshot: true } }, 'android', false)).toEqual({})

    const legacy = { ...createStep('device'), app: undefined, device: { platform: 'ios' as const, screenshot: true } }
    const edited = withApp(legacy, { ios: { platform: 'ios', screenshot: true }, web: on.web as NonNullable<typeof on.web> })
    expect('device' in edited).toBe(false)
    expect(Object.keys(edited.app ?? {})).toEqual(['ios', 'web'])
  })

  it('counts a web-only step as needing the folder, and names every platform on the flow', () => {
    expect(stepFolderNeeds({ ...createStep('device'), app: { web: { command: 'npm run dev', url: 'http://localhost:3000', readyTimeoutSec: 60, keep: 'run', open: true, screenshot: false } } })).toEqual(['device'])
  })

  it('shows the web address and each platform\'s actions in the live run and the audit trail', () => {
    const live = fold([
      event({ seq: 0, type: 'run.started', run }),
      event({ seq: 1, type: 'step.started', step: stepRun() }),
      event({ seq: 2, type: 'device.action', path: 'dev', action: 'start-server', platform: 'web', ok: true, ms: 400 }),
      event({ seq: 3, type: 'web.ready', path: 'dev', web: { url: 'http://localhost:5173/', reused: false, keep: 'until-stopped', readyMs: 2100 } }),
      event({ seq: 4, type: 'device.ready', path: 'dev', device: { kind: 'android', id: 'android:Pixel_8', label: 'Pixel_8', bootedByForgeloop: true, reused: false, bootMs: 5000 } }),
      event({ seq: 5, type: 'device.ready', path: 'dev', device: { kind: 'ios', id: 'ios:AAA', label: 'iPhone 16', bootedByForgeloop: false, reused: false, bootMs: 0 } })
    ])
    const done = live?.run.stepRuns[0]
    expect(done?.web).toMatchObject({ url: 'http://localhost:5173/', readyMs: 2100 })
    expect(done?.deviceActions).toEqual([{ action: 'start-server', platform: 'web', ok: true, ms: 400 }])
    expect(done?.device?.id).toBe('android:Pixel_8') // the first device stays the step's device
    expect(describeEvent(event({ type: 'web.ready', path: 'dev', web: { url: 'http://localhost:5173/', reused: false, keep: 'run', readyMs: 2100 } }))).toBe('http://localhost:5173/ · answered after 2.1s · dev')
    expect(describeEvent(event({ type: 'web.ready', path: 'dev', web: { url: 'http://localhost:5173/', reused: true, keep: 'run', readyMs: 0 } }))).toContain('already running')
    expect(describeEvent(event({ type: 'device.action', path: 'dev', action: 'wait-ready', ok: false, ms: 60000, detail: 'Nothing answered\nEADDRINUSE' }))).toBe('Wait for the server · failed · 60.0s · Nothing answered · dev')
    expect(eventTone(event({ type: 'web.ready', path: 'dev', web: { url: 'x', reused: false, keep: 'run', readyMs: 1 } }))).toBe('info')
  })

  it('runs a web and Android step in the mock, and leaves the server up for the project\'s Run app button', async () => {
    const api = createMockApi()
    const seeded = (await api.factories.list())[0] as Factory
    const projectId = seeded.projectId as string
    const { app: _app, ...base } = createStep('device')
    const device = {
      ...base,
      id: 'dev',
      app: {
        web: { command: 'npm run dev', url: 'http://localhost:5173', readyTimeoutSec: 60, keep: 'until-stopped' as const, open: true, screenshot: true },
        android: { platform: 'android' as const, target: targetForDevice((await api.devices.list()).find((d) => d.name === 'Pixel_8_API_35') as DeviceInfo) as MobileTarget, screenshot: false }
      }
    }
    const factory = await api.factories.save({ ...seeded, id: 'fac_app', name: 'App check', steps: [device], trustCommands: true })
    const { runId } = await api.runs.start({ factoryId: factory.id, input: 'check' })
    await waitFor(async () => (await api.runs.get(runId))!.status === 'succeeded')
    const done = (await api.runs.get(runId))!.stepRuns[0]!
    expect(done.deviceActions?.map((a) => `${a.platform}:${a.action}`)).toEqual(['web:start-server', 'web:wait-ready', 'web:open-browser', 'web:screenshot'])
    expect(done.web?.url).toBe('http://localhost:5173')
    expect(done.devices).toHaveLength(1)
    expect((await api.appRun.status()).find((s) => s.projectId === projectId && s.platform === 'web')).toMatchObject({ state: 'ready', url: 'http://localhost:5173' })
    await api.appRun.stop(projectId)
    expect((await api.appRun.status()).find((s) => s.projectId === projectId && s.platform === 'web')?.state).toBe('stopped')
  })

  it('starts and stops a project\'s app from its saved settings in the mock', async () => {
    const api = createMockApi()
    const [project] = await api.projects.list()
    await expect(api.appRun.start(project!.id)).rejects.toThrow(/Choose where to run the app/)
    const suggested = await api.appRun.suggest(project!.id)
    await api.projects.save({ ...project!, runApp: suggested })
    const pushed: string[] = []
    const off = api.onAppRunStatus((s) => void pushed.push(`${s.platform}:${s.state}`))
    const started = await api.appRun.start(project!.id)
    expect(started.map((s) => `${s.platform}:${s.state}`)).toEqual(['web:ready'])
    await api.appRun.open(project!.id)
    expect(await api.appRun.output(project!.id)).toContain('Local:')
    await api.appRun.stop(project!.id)
    expect(pushed).toEqual(['web:starting', 'web:ready', 'web:stopped'])
    off()
  })
})
