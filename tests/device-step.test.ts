import { execFileSync } from 'node:child_process'
import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DeviceStepConfigSchema, DeviceTargetSchema, StepSchema, type DeviceStepConfig, type DeviceTarget } from '../src/shared/domain'
import { deviceActionsOf, deviceConfigIssues, describeDeviceStep, describeDeviceTest, deviceStepNeedsAppId, deviceStepNeedsProject } from '../src/shared/domain-helpers'
import { createAndroidDriver } from '../src/core/devices/android'
import { checkDeviceStep, deviceTestArgv, runDeviceActions, type RunDeviceActionsInput } from '../src/core/devices/device-step'
import { resolveDevicePaths } from '../src/core/devices/device-paths'
import { createIosDriver } from '../src/core/devices/ios'
import { DeviceManager } from '../src/core/devices/manager'
import { PNG_SIGNATURE, quoteForDeviceShell } from '../src/core/devices/tools'
import type { DeviceActions, DeviceDriver, DeviceHandle, DriverLease } from '../src/core/devices/types'
import { executeRun, type EngineEvent, type EngineHost } from '../src/core/engine/engine'
import { runCommand } from '../src/core/exec'
import { resolveProjectPath } from '../src/core/project-files'
import { RunStore } from '../src/core/store/stores'
import { factory, host, run, scripted, step } from './engine-helpers'
import { tempDir } from './helpers'

const live = () => new AbortController().signal
const target = (extra: Record<string, unknown> = {}): DeviceTarget => DeviceTargetSchema.parse({ kind: 'android', avd: 'Pixel_8', ...extra })
const cfg = (extra: Record<string, unknown> = {}): DeviceStepConfig => DeviceStepConfigSchema.parse({ platform: 'android', target: target(), ...extra })
const PNG = Buffer.concat([PNG_SIGNATURE, Buffer.from('fake image data')])

describe('device step settings', () => {
  it('starts with every action off, and an action is on when its setting is present', () => {
    const empty = cfg()
    expect(deviceActionsOf(empty)).toEqual([])
    expect(deviceStepNeedsProject(empty)).toBe(false)
    expect(describeDeviceStep(empty)).toEqual(['Start Android emulator Pixel_8 (headless) (or use it if it is already running)'])
  })

  it('lists the actions in the fixed order, whatever order the settings were written in', () => {
    const config = cfg({
      screenshot: true,
      test: { android: {} },
      openUrl: { url: 'https://example.com' },
      launch: {},
      appId: 'com.example.app',
      install: { path: 'app/build/app.apk', reinstall: true, clearData: true }
    })
    expect(deviceActionsOf(config)).toEqual(['uninstall', 'install', 'clear-data', 'launch', 'open-url', 'test', 'screenshot'])
    expect(config.test?.android).toEqual({ module: 'app', task: 'connectedDebugAndroidTest' })
    expect(describeDeviceTest(config)).toBe('./gradlew :app:connectedDebugAndroidTest')
  })

  it('treats "start with no saved data" on iOS as one uninstall before the install', () => {
    const ios = DeviceStepConfigSchema.parse({ platform: 'ios', install: { path: 'build/My.app', clearData: true } })
    expect(deviceActionsOf(ios)).toEqual(['uninstall', 'install'])
    expect(deviceStepNeedsAppId(ios)).toBe(true)
  })

  it('only counts the tests of the platform the step is set to', () => {
    const config = cfg({ test: { ios: { container: 'My.xcworkspace', scheme: 'My' } } })
    expect(deviceActionsOf(config)).toEqual([])
    expect(deviceStepNeedsProject(config)).toBe(false)
  })

  it('lets a half-typed draft save, and flags every bad value the moment it is checked', () => {
    const draft = cfg({ appId: 'com. example', install: { path: '../outside.apk' }, openUrl: { url: 'not a link' }, launch: { activity: '-evil' } })
    expect(StepSchema.safeParse({ id: 's', title: 'd', kind: 'device', device: draft }).success).toBe(true)
    expect(Object.keys(deviceConfigIssues(draft)).sort()).toEqual(['activity', 'appId', 'installPath', 'url'])
  })

  it('refuses values no tool should receive', () => {
    expect(deviceConfigIssues(cfg({ appId: '-flag', launch: {} })).appId).toBeDefined()
    expect(deviceConfigIssues(cfg({ install: { path: 'app/build/a;b $c.apk' } })).installPath).toBeUndefined() // a path is not shell text, it is one argument
    expect(deviceConfigIssues(cfg({ install: { path: 'app/build/app.zip' } })).installPath).toMatch(/\.apk/)
    expect(deviceConfigIssues(cfg({ openUrl: { url: "https://x.test/'; reboot; '" } })).url).toBeDefined()
    expect(deviceConfigIssues(cfg({ test: { android: { module: 'app; ls', task: 'x' } } })).module).toBeDefined()
    expect(deviceConfigIssues(cfg({ test: { android: { module: 'feature:login', task: 'connectedCheck' } } }))).toEqual({})
    const ios = DeviceStepConfigSchema.parse({ platform: 'ios', test: { ios: { container: 'App.txt', scheme: '-x' } } })
    expect(Object.keys(deviceConfigIssues(ios)).sort()).toEqual(['container', 'scheme'])
  })

  it('needs a device, one of the right platform, and an app id for the actions that use it', () => {
    expect(checkDeviceStep('d', DeviceStepConfigSchema.parse({}))).toMatch(/Choose an emulator or simulator/)
    expect(checkDeviceStep('d', DeviceStepConfigSchema.parse({ platform: 'ios', target: target() }))).toMatch(/Pick a device again/)
    expect(checkDeviceStep('d', cfg({ launch: {} }))).toMatch(/package name/)
    expect(checkDeviceStep('d', cfg())).toBeUndefined()
  })
})

describe('quoteForDeviceShell', () => {
  const viaShell = (value: string) => execFileSync('/bin/sh', ['-c', `printf %s ${quoteForDeviceShell(value)}`], { encoding: 'utf8' })

  it.each(["plain", 'a b', "it's", "$(touch /tmp/x) `id` ; | & > <", 'https://x.test/a?b=1&c=$HOME', "''", ''])('hands %j to the shell as exactly one word', (value) => {
    expect(viaShell(value)).toBe(value)
  })

  it('refuses a NUL byte', () => {
    expect(() => quoteForDeviceShell('a\0b')).toThrow(/NUL/)
  })
})

describe('resolveProjectPath', () => {
  it('finds a file and a folder inside the project, and refuses everything else', async () => {
    const root = await tempDir('aif-resolve-')
    await mkdir(join(root, 'app', 'build', 'My.app'), { recursive: true })
    await writeFile(join(root, 'app', 'build', 'app.apk'), 'x')
    await writeFile(join(root, 'outside.txt'), 'x')
    await mkdir(join(root, 'inner'))
    await symlink(join(root, 'outside.txt'), join(root, 'inner', 'link.apk'))
    const elsewhere = await tempDir('aif-resolve-other-')
    await writeFile(join(elsewhere, 'outside.txt'), 'x')
    await symlink(elsewhere, join(root, 'dirlink'))

    expect(await resolveProjectPath(root, 'app/build/app.apk', 'file')).toMatch(/app\/build\/app\.apk$/)
    expect(await resolveProjectPath(root, 'app/build/My.app', 'directory')).toMatch(/My\.app$/)
    await expect(resolveProjectPath(root, '../x.apk', 'file')).rejects.toThrow(/unsafe/)
    await expect(resolveProjectPath(root, '/etc/passwd', 'file')).rejects.toThrow(/unsafe/)
    await expect(resolveProjectPath(root, 'missing/app.apk', 'file')).rejects.toThrow(/does not exist.*Build it first/) // a build folder that is not there yet reads the same as a missing file
    await expect(resolveProjectPath(root, 'app/build/nope.apk', 'file')).rejects.toThrow(/Build it first/)
    await expect(resolveProjectPath(root, 'inner/link.apk', 'file')).rejects.toThrow(/symbolic link/)
    await expect(resolveProjectPath(root, 'dirlink/outside.txt', 'file')).rejects.toThrow(/outside the project/)
    await expect(resolveProjectPath(root, 'app/build/My.app', 'file')).rejects.toThrow(/not a file/)
    await expect(resolveProjectPath(root, 'app/build/app.apk', 'directory')).rejects.toThrow(/not a folder/)
  })
})

describe('runCommand with an argument list', () => {
  it('runs the program with its arguments exactly as given, with no shell in between', async () => {
    const dir = await tempDir('aif-argv-')
    const result = await runCommand('echo shown to the user', { cwd: dir, timeoutMs: 10_000, signal: live(), argv: { file: '/bin/echo', args: ['a b', '$HOME', '; touch pwned'] } })
    expect(result).toMatchObject({ exitCode: 0, output: 'a b $HOME ; touch pwned\n' })
    await expect(readFile(join(dir, 'pwned'))).rejects.toThrow()
  })

  it('refuses a program that is empty, starts with a dash or holds a NUL', async () => {
    const dir = await tempDir('aif-argv-')
    const request = { cwd: dir, timeoutMs: 1000, signal: live() }
    await expect(runCommand('x', { ...request, argv: { file: '-rf', args: [] } })).rejects.toThrow(/not valid/)
    await expect(runCommand('x', { ...request, argv: { file: '/bin/echo', args: ['a\0b'] } })).rejects.toThrow(/not valid/)
  })

  it('gives the program the device environment and nothing secret', async () => {
    const dir = await tempDir('aif-argv-')
    process.env.FORGELOOP_TEST_SECRET = 'nope'
    try {
      const result = await runCommand('env', { cwd: dir, timeoutMs: 10_000, signal: live(), argv: { file: '/usr/bin/env', args: [] }, extraEnv: { ANDROID_SERIAL: 'emulator-5554' } })
      expect(result.output).toContain('ANDROID_SERIAL=emulator-5554')
      expect(result.output).not.toContain('FORGELOOP_TEST_SECRET')
    } finally {
      delete process.env.FORGELOOP_TEST_SECRET
    }
  })
})

/** Android tools that log every call and answer the way `adb` does, on an emulator that is already running. */
async function fakeAndroid(avd = 'Pixel_8') {
  const root = await tempDir('aif-devstep-android-')
  const sdk = join(root, 'sdk')
  const calls = join(root, 'calls')
  await mkdir(join(sdk, 'emulator'), { recursive: true })
  await mkdir(join(sdk, 'platform-tools'), { recursive: true })
  await writeFile(calls, '')
  await writeFile(join(sdk, 'emulator', 'emulator'), `#!/bin/sh\n[ "$1" = "-list-avds" ] && echo '${avd}'\nexit 0\n`)
  await writeFile(
    join(sdk, 'platform-tools', 'adb'),
    `#!/bin/sh
CALLS='${calls}'
[ "$1" = "devices" ] && { echo "List of devices attached"; printf 'emulator-5554\\tdevice\\n'; exit 0; }
[ "$1" = "-s" ] && shift 2
case "$*" in
  "emu avd name") echo '${avd}'; echo OK; exit 0;;
  "shell getprop sys.boot_completed") echo 1; exit 0;;
esac
printf '%s\\n' "$*" >> "$CALLS"
case "$1" in
  install|uninstall) echo Success;;
  exec-out) printf '\\211PNG\\r\\n\\032\\nfake image data';;
  shell)
    case "$2" in
      pm) echo Success;;
      am) echo "Starting: Intent { cmp=x }"; case "$*" in *nohandler*) echo "Error: Activity not started, unable to resolve Intent { act=android.intent.action.VIEW }";; esac;;
      monkey) echo "Events injected: 1";;
    esac;;
esac
exit 0
`
  )
  await chmod(join(sdk, 'emulator', 'emulator'), 0o755)
  await chmod(join(sdk, 'platform-tools', 'adb'), 0o755)
  const driver = createAndroidDriver({ env: { ANDROID_HOME: sdk }, platform: 'linux', homeDir: root, findExecutable: () => null, pollMs: 10 })
  return { driver, calls: async () => (await readFile(calls, 'utf8')).split('\n').filter(Boolean) }
}

describe('Android device actions', () => {
  it('runs each action on that emulator only, with every value as its own argument', async () => {
    const { driver, calls } = await fakeAndroid()
    const lease = await driver.acquire(target(), { signal: live() })
    const actions = lease.actions as DeviceActions
    const signal = live()

    expect(await actions.uninstall('com.example.app', signal)).toEqual({ ok: true })
    expect(await actions.install('/proj/app/build/app.apk', signal)).toEqual({ ok: true })
    expect(await actions.clearData('com.example.app', signal)).toEqual({ ok: true })
    expect(await actions.launch('com.example.app', undefined, signal)).toEqual({ ok: true })
    expect(await actions.launch('com.example.app', 'Main', signal)).toEqual({ ok: true })
    expect(await actions.launch('com.example.app', '.ui.Home', signal)).toEqual({ ok: true })
    expect(await actions.openUrl('https://example.com/a?b=1&c=2', signal)).toEqual({ ok: true })
    const shot = await actions.screenshot(signal)
    expect(shot.ok).toBe(true)
    expect(shot.png?.subarray(0, 8)).toEqual(PNG_SIGNATURE)

    expect(await calls()).toEqual([
      'uninstall com.example.app',
      'install -r -t /proj/app/build/app.apk',
      "shell pm clear 'com.example.app'",
      "shell monkey -p 'com.example.app' -c android.intent.category.LAUNCHER 1",
      "shell am start -W -n 'com.example.app/.Main'",
      "shell am start -W -n 'com.example.app/.ui.Home'",
      "shell am start -a android.intent.action.VIEW -d 'https://example.com/a?b=1&c=2'",
      'exec-out screencap -p'
    ])
  })

  it('reports the line where Android says what went wrong, even when adb exits 0', async () => {
    const { driver } = await fakeAndroid()
    const actions = (await driver.acquire(target(), { signal: live() })).actions as DeviceActions
    const result = await actions.openUrl('nohandler://x', live())
    expect(result.ok).toBe(false)
    expect(result.detail).toBe('Error: Activity not started, unable to resolve Intent { act=android.intent.action.VIEW }')
  })

  it('re-checks what it is given before a tool sees it', async () => {
    const { driver, calls } = await fakeAndroid()
    const actions = (await driver.acquire(target(), { signal: live() })).actions as DeviceActions
    await expect(actions.clearData('com.x; reboot', live())).rejects.toThrow(/not a valid app id/)
    await expect(actions.launch('com.x', '-evil', live())).rejects.toThrow(/activity/)
    await expect(actions.openUrl("https://x.test/'; reboot", live())).rejects.toThrow(/not valid/)
    expect(await calls()).toEqual([])
  })

  it('reports a cancel instead of a result', async () => {
    const { driver } = await fakeAndroid()
    const actions = (await driver.acquire(target(), { signal: live() })).actions as DeviceActions
    const controller = new AbortController()
    controller.abort()
    expect((await actions.install('/p/app.apk', controller.signal)).ok).toBe(false)
  })
})

describe('iOS device actions', () => {
  const UDID = '2F7B1C0E-6D1A-4C55-9A57-0D2A7A6E1001'

  async function fakeXcrun() {
    const root = await tempDir('aif-devstep-ios-')
    const calls = join(root, 'calls')
    await writeFile(calls, '')
    const json = JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [{ udid: UDID, name: 'iPhone 16', state: 'Booted', isAvailable: true }] } })
    const xcrun = join(root, 'xcrun')
    await writeFile(
      xcrun,
      `#!/bin/sh
CALLS='${calls}'
if [ "$2" = "list" ]; then echo '${json}'; exit 0; fi
if [ "$2" = "bootstatus" ]; then exit 0; fi
printf '%s\\n' "$*" >> "$CALLS"
if [ "$2" = "io" ]; then for last; do :; done; printf '\\211PNG\\r\\n\\032\\nfake image data' > "$last"; fi
exit 0
`
    )
    await chmod(xcrun, 0o755)
    const driver = createIosDriver({ env: {}, platform: 'darwin', findExecutable: () => xcrun })
    return { driver, calls: async () => (await readFile(calls, 'utf8')).split('\n').filter(Boolean) }
  }

  it('runs each action on that simulator only', async () => {
    const { driver, calls } = await fakeXcrun()
    const lease = await driver.acquire(DeviceTargetSchema.parse({ kind: 'ios', device: 'iPhone 16' }), { signal: live() })
    const actions = lease.actions as DeviceActions
    const signal = live()
    expect(await actions.uninstall('com.example.App', signal)).toEqual({ ok: true })
    expect(await actions.install('/proj/build/My.app', signal)).toEqual({ ok: true })
    expect((await actions.clearData('com.example.App', signal)).ok).toBe(true)
    expect(await actions.launch('com.example.App', '.IgnoredOnIos', signal)).toEqual({ ok: true })
    expect(await actions.openUrl('myapp://home', signal)).toEqual({ ok: true })
    const shot = await actions.screenshot(signal)
    expect(shot.png?.subarray(0, 8)).toEqual(PNG_SIGNATURE)

    const seen = await calls()
    expect(seen.slice(0, 4)).toEqual([
      `simctl uninstall ${UDID} com.example.App`,
      `simctl install ${UDID} /proj/build/My.app`,
      `simctl launch ${UDID} com.example.App`,
      `simctl openurl ${UDID} myapp://home`
    ])
    expect(seen[4]).toMatch(new RegExp(`^simctl io ${UDID} screenshot --type=png .*screen\\.png$`))
  })

  it('refuses a bad app id and a bad link before calling simctl', async () => {
    const { driver, calls } = await fakeXcrun()
    const actions = (await driver.acquire(DeviceTargetSchema.parse({ kind: 'ios', device: 'iPhone 16' }), { signal: live() })).actions as DeviceActions
    await expect(actions.launch('-x', undefined, live())).rejects.toThrow(/bundle id/)
    await expect(actions.openUrl('no scheme here', live())).rejects.toThrow(/not valid/)
    expect(await calls()).toEqual([])
  })
})

/** A device whose actions only record what they were asked to do. `fail` makes one action report a failure. */
function recordingHandle(options: { fail?: string; udid?: string } = {}) {
  const log: string[] = []
  const answer = (name: string, extra: Partial<{ png: Buffer }> = {}) => async () => {
    log.push(name)
    return options.fail === name ? { ok: false, detail: `${name} went wrong\nsecond line` } : { ok: true, ...extra }
  }
  const actions: DeviceActions = {
    uninstall: answer('uninstall'),
    install: async (file) => (log.push(`install ${file}`), options.fail === 'install' ? { ok: false, detail: 'INSTALL_FAILED' } : { ok: true }),
    clearData: answer('clear-data'),
    launch: async (appId, activity) => (log.push(`launch ${appId}${activity ? ` ${activity}` : ''}`), { ok: true }),
    openUrl: async (url) => (log.push(`open ${url}`), { ok: true }),
    screenshot: async () => (log.push('screenshot'), { ok: true, png: PNG })
  }
  const handle: DeviceHandle = {
    device: { kind: 'android', id: 'android:Pixel_8', label: 'Android emulator Pixel_8 (headless)', bootedByForgeloop: true, reused: false, bootMs: 1000 },
    env: { ANDROID_SERIAL: 'emulator-5554', ...(options.udid ? { SIMULATOR_UDID: options.udid } : {}) },
    pathDirs: [],
    actions,
    release: async () => undefined
  }
  return { handle, log }
}

describe('runDeviceActions', () => {
  const baseInput = (config: DeviceStepConfig, handle: DeviceHandle, extra: Partial<RunDeviceActionsInput> = {}) => {
    const written: string[] = []
    const recorded: string[] = []
    const saved: Buffer[] = []
    const input: RunDeviceActionsInput = {
      config,
      device: handle,
      paths: { install: '/abs/app.apk', gradlew: '/abs/gradlew' },
      signal: live(),
      allowFailure: false,
      testTimeoutSec: 60,
      runTests: async () => ({ exitCode: 0, output: 'BUILD SUCCESSFUL\n', timedOut: false }),
      saveScreenshot: async (png) => (saved.push(png), { name: 'shot-1.png', bytes: png.length }),
      record: async (result) => void recorded.push(`${result.action}:${result.ok}`),
      write: (text) => void written.push(text),
      ...extra
    }
    return { input, written, recorded, saved }
  }

  it('does nothing at all when no action is on', async () => {
    const { handle, log } = recordingHandle()
    const { input, written, recorded } = baseInput(cfg(), handle)
    expect(await runDeviceActions(input)).toEqual({})
    expect(log).toEqual([])
    expect(written).toEqual([])
    expect(recorded).toEqual([])
  })

  it('runs only what is switched on, in order, reporting each as it finishes', async () => {
    const { handle, log } = recordingHandle()
    const config = cfg({ appId: 'com.example.app', install: { path: 'app/build/app.apk', reinstall: true }, launch: { activity: '.Main' }, openUrl: { url: 'myapp://home' }, screenshot: true })
    const { input, written, recorded, saved } = baseInput(config, handle)
    expect(await runDeviceActions(input)).toEqual({})
    expect(log).toEqual(['uninstall', 'install /abs/app.apk', 'launch com.example.app .Main', 'open myapp://home', 'screenshot'])
    expect(recorded).toEqual(['uninstall:true', 'install:true', 'launch:true', 'open-url:true', 'screenshot:true'])
    expect(saved).toEqual([PNG])
    expect(written.join('')).toMatch(/✓ Install \(\d+\.\ds\)\n✓ Launch/)
  })

  it('treats an app that was not installed as the state the step wanted', async () => {
    const { handle } = recordingHandle({ fail: 'uninstall' })
    const { input, recorded } = baseInput(cfg({ appId: 'a.b', install: { path: 'x.apk', reinstall: true } }), handle)
    expect(await runDeviceActions(input)).toEqual({})
    expect(recorded.slice(0, 2)).toEqual(['uninstall:true', 'install:true'])
  })

  it('stops at the first failure, except that a screenshot is still taken', async () => {
    const { handle, log } = recordingHandle({ fail: 'install' })
    const config = cfg({ appId: 'a.b', install: { path: 'x.apk' }, launch: {}, screenshot: true })
    const { input, written } = baseInput(config, handle)
    const result = await runDeviceActions(input)
    expect(result.failure).toBe('Install failed: INSTALL_FAILED')
    expect(log).toEqual(['install /abs/app.apk', 'screenshot'])
    expect(written.join('')).toContain('✗ Install')
  })

  it('runs the tests as an argument list, streams their output, and fails on a non-zero exit', async () => {
    const { handle } = recordingHandle()
    const config = cfg({ test: { android: { module: 'feature:login', task: 'connectedCheck' } } })
    let seen: { display: string; argv: { file: string; args: string[] } } | undefined
    const { input, written } = baseInput(config, handle, {
      runTests: async (display, argv, onData) => {
        seen = { display, argv }
        onData('1 test failed\n')
        return { exitCode: 1, output: '1 test failed\n', timedOut: false }
      }
    })
    const result = await runDeviceActions(input)
    expect(seen).toEqual({ display: './gradlew :feature:login:connectedCheck', argv: { file: '/abs/gradlew', args: [':feature:login:connectedCheck'] } })
    expect(result).toEqual({ failure: 'Run tests failed: Exit code 1', exitCode: 1 })
    expect(written.join('')).toContain('▶ ./gradlew :feature:login:connectedCheck\n1 test failed\n✗ Run tests')
  })

  it('records failing tests without failing the step when failures are allowed (a test and fix loop)', async () => {
    const { handle } = recordingHandle()
    const { input, recorded } = baseInput(cfg({ test: { android: {} }, screenshot: true }), handle, {
      allowFailure: true,
      runTests: async () => ({ exitCode: 2, output: '', timedOut: false })
    })
    expect(await runDeviceActions(input)).toEqual({ exitCode: 2 })
    expect(recorded).toEqual(['test:false', 'screenshot:true'])
  })

  it('reports tests that ran out of time', async () => {
    const { handle } = recordingHandle()
    const { input } = baseInput(cfg({ test: { android: {} } }), handle, { runTests: async () => ({ exitCode: null, output: '', timedOut: true }) })
    expect((await runDeviceActions(input)).failure).toBe('Run tests failed: Timed out after 60s')
  })

  it('waits the set time before the screenshot, so the app is past its splash screen', async () => {
    const { handle, log } = recordingHandle()
    const { input } = baseInput(cfg({ appId: 'a.b', launch: {}, screenshot: true, screenshotDelaySec: 1 }), handle)
    const started = Date.now()
    const timeline: string[] = []
    const actions = handle.actions as DeviceActions
    const original = actions.screenshot
    actions.screenshot = async (signal) => (timeline.push(`shot after ${Date.now() - started}ms`), original(signal))
    expect(await runDeviceActions(input)).toEqual({})
    expect(log).toEqual(['launch a.b', 'screenshot'])
    expect(Number(/(\d+)ms/.exec(timeline[0] ?? '')?.[1])).toBeGreaterThanOrEqual(950)
    expect(describeDeviceStep(cfg({ screenshot: true, screenshotDelaySec: 3 })).at(-1)).toBe('Wait 3 seconds, then take a screenshot')
    expect(describeDeviceStep(cfg({ screenshot: true })).at(-1)).toBe('Take a screenshot')
  })

  it('stops waiting for the screenshot at once when the run is cancelled', async () => {
    const { handle, log } = recordingHandle()
    const controller = new AbortController()
    const { input } = baseInput(cfg({ screenshot: true, screenshotDelaySec: 60 }), handle, { signal: controller.signal })
    const started = Date.now()
    setTimeout(() => controller.abort(), 50)
    await expect(runDeviceActions(input)).rejects.toThrow('Cancelled')
    expect(Date.now() - started).toBeLessThan(1000)
    expect(log).toEqual([]) // no screenshot taken after the cancel
  })

  it('keeps the wait within 0 to 120 seconds', () => {
    expect(DeviceStepConfigSchema.safeParse({ screenshot: true, screenshotDelaySec: 121 }).success).toBe(false)
    expect(DeviceStepConfigSchema.safeParse({ screenshot: true, screenshotDelaySec: -1 }).success).toBe(false)
    expect(DeviceStepConfigSchema.safeParse({ screenshot: true, screenshotDelaySec: 2.5 }).success).toBe(false)
  })

  it('throws when it is cancelled, instead of reporting a result', async () => {
    const { handle } = recordingHandle()
    const controller = new AbortController()
    const { input } = baseInput(cfg({ appId: 'a.b', launch: {} }), handle, { signal: controller.signal })
    controller.abort()
    await expect(runDeviceActions(input)).rejects.toThrow('Cancelled')
  })

  it('builds the iOS test command from the project files and the simulator it was given', () => {
    const ios = DeviceStepConfigSchema.parse({ platform: 'ios', test: { ios: { container: 'My App.xcworkspace', scheme: 'My App', testPlan: 'UITests' } } })
    expect(describeDeviceTest(ios)).toBe('xcodebuild test -workspace My App.xcworkspace -scheme My App -testPlan UITests -destination <simulator>')
    expect(deviceTestArgv(ios, { container: '/proj/My App.xcworkspace' }, { SIMULATOR_UDID: 'ABC' })).toEqual({
      file: 'xcrun',
      args: ['xcodebuild', 'test', '-workspace', '/proj/My App.xcworkspace', '-scheme', 'My App', '-testPlan', 'UITests', '-destination', 'id=ABC']
    })
    expect(deviceTestArgv(ios, { container: '/proj/x' }, {})).toBeUndefined() // never without a simulator to point it at
  })
})

describe('resolveDevicePaths', () => {
  it('needs nothing when the step installs and tests nothing', async () => {
    expect(await resolveDevicePaths(cfg({ launch: {}, appId: 'a.b' }), undefined)).toEqual({})
  })

  it('finds the app and the Gradle wrapper, and says what is missing before anything boots', async () => {
    const root = await tempDir('aif-devpaths-')
    await expect(resolveDevicePaths(cfg({ install: { path: 'app.apk' } }), undefined)).rejects.toThrow(/needs a project folder/)
    await expect(resolveDevicePaths(cfg({ install: { path: 'app.apk' } }), root)).rejects.toThrow(/Install: .*Build it first/)
    await writeFile(join(root, 'app.apk'), 'x')
    await expect(resolveDevicePaths(cfg({ install: { path: 'app.apk' }, test: { android: {} } }), root)).rejects.toThrow(/no gradlew/)
    await writeFile(join(root, 'gradlew'), '#!/bin/sh\n')
    await expect(resolveDevicePaths(cfg({ test: { android: {} } }), root)).rejects.toThrow(/not executable/)
    await chmod(join(root, 'gradlew'), 0o755)
    const paths = await resolveDevicePaths(cfg({ install: { path: 'app.apk' }, test: { android: {} } }), root)
    expect(paths.install).toMatch(/app\.apk$/)
    expect(paths.gradlew).toMatch(/gradlew$/)
  })
})

describe('device steps in a run', () => {
  async function project() {
    const root = await tempDir('aif-devrun-')
    await writeFile(join(root, 'app.apk'), 'x')
    await writeFile(join(root, 'gradlew'), '#!/bin/sh\n')
    await chmod(join(root, 'gradlew'), 0o755)
    return { context: { projectPath: root, include: [], exclude: [], maxBytes: 60_000, includeTree: true } }
  }

  function recordingDriver() {
    const log: string[] = []
    const { handle } = recordingHandle()
    const driver: DeviceDriver = {
      kind: 'android',
      list: async () => [],
      async acquire(t): Promise<DriverLease> {
        log.push('acquire')
        return {
          device: { kind: 'android', id: `android:${(t as { avd: string }).avd}`, label: 'Fake android', bootedByForgeloop: true },
          env: { ANDROID_SERIAL: 'emulator-5554' },
          pathDirs: [],
          actions: {
            ...(handle.actions as DeviceActions),
            install: async (file) => (log.push(`install ${file.split('/').pop()}`), { ok: true }),
            launch: async (appId) => (log.push(`launch ${appId}`), { ok: true }),
            screenshot: async () => (log.push('screenshot'), { ok: true, png: PNG })
          },
          release: async () => (log.push('release'), { shutDown: true })
        }
      }
    }
    return { driver, log }
  }

  function setup(driver: DeviceDriver, options: { approve?: 'approve' | 'reject'; screenshots?: boolean } = {}) {
    const manager = new DeviceManager({ android: driver })
    const order: string[] = []
    const stored: { runId: string; name: string; bytes: number }[] = []
    const tests: Parameters<EngineHost['runCommand']>[] = []
    const { h, events } = host(scripted(() => 'x'), {
      requestApproval: async () => (order.push('approval'), { action: options.approve ?? 'approve' }),
      runCommand: async (...args) => {
        order.push('tests')
        tests.push(args)
        return { exitCode: 0, output: 'BUILD SUCCESSFUL\n', timedOut: false }
      },
      devices: { acquire: (t, signal) => (order.push('acquire'), manager.acquire(t, { runId: 'r', signal })) },
      ...(options.screenshots === false ? {} : { screenshots: { save: async (runId, name, png) => void stored.push({ runId, name, bytes: png.length }) } })
    })
    return { h, events, order, stored, tests, manager }
  }

  const deviceStep = (config: Partial<DeviceStepConfig> | Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    step({ id: 'dev', prompt: '', kind: 'device', device: cfg(config as Record<string, unknown>), ...extra } as never)

  const go = (f: ReturnType<typeof factory>, h: EngineHost) => {
    const r = run(f)
    return executeRun({ run: r, host: h, signal: live(), retryDelayMs: 1 }).then(() => r)
  }

  it('asks first, then boots, runs the actions and keeps what it saved with the run', async () => {
    const proj = await project()
    const { driver, log } = recordingDriver()
    const { h, events, order, stored, tests } = setup(driver)
    const config = { appId: 'com.example.app', install: { path: 'app.apk' }, launch: {}, test: { android: {} }, screenshot: true }
    const r = await go(factory([deviceStep(config)], proj), h)

    expect(r.status).toBe('succeeded')
    expect(order).toEqual(['approval', 'acquire', 'tests'])
    expect(log).toEqual(['acquire', 'install app.apk', 'launch com.example.app', 'screenshot']) // keep: run, so still up until the run ends
    const done = r.stepRuns[0]
    expect(done?.deviceActions?.map((a) => `${a.action}:${a.ok}`)).toEqual(['install:true', 'launch:true', 'test:true', 'screenshot:true'])
    expect(done?.screenshots).toEqual([{ name: 'dev-1.png', bytes: PNG.length }])
    expect(stored).toEqual([{ runId: r.id, name: 'dev-1.png', bytes: PNG.length }])
    expect(done?.exitCode).toBe(0)
    expect(done?.output).toMatch(/^device: Fake android \(started in .*s\)\n✓ Install/)
    expect(done?.output).toContain('▶ ./gradlew :app:connectedDebugAndroidTest\nBUILD SUCCESSFUL\n✓ Run tests')
    expect(done?.output.endsWith('exit code: 0\n')).toBe(true)
    expect(done?.prompt).toContain('Install app.apk')

    // The tests ran as an argument list with the device environment, never as shell text.
    expect(tests[0]?.[0]).toBe('./gradlew :app:connectedDebugAndroidTest')
    expect(tests[0]?.[1]).toMatchObject({ argv: { args: [':app:connectedDebugAndroidTest'] }, extraEnv: { ANDROID_SERIAL: 'emulator-5554' } })
    expect(tests[0]?.[1].argv?.file).toMatch(/gradlew$/)

    const actionEvents = events.filter((e): e is Extract<EngineEvent, { type: 'device.action' }> => e.type === 'device.action')
    expect(actionEvents.map((e) => e.action)).toEqual(['install', 'launch', 'test', 'screenshot'])
    expect(events.some((e) => e.type === 'device.ready')).toBe(true)
  })

  it('does not boot anything when the approval is rejected', async () => {
    const { driver, log } = recordingDriver()
    const { h, order } = setup(driver, { approve: 'reject' })
    const r = await go(factory([deviceStep({ launch: {}, appId: 'a.b' })], await project()), h)
    expect(r.status).toBe('cancelled')
    expect(order).toEqual(['approval'])
    expect(log).toEqual([])
  })

  it('with no action on, only gets the device ready', async () => {
    const { driver, log } = recordingDriver()
    const { h, order } = setup(driver)
    const r = await go(factory([deviceStep({})], { ...(await project()), trustCommands: true }), h)
    expect(r.status).toBe('succeeded')
    expect(order).toEqual(['acquire']) // trusted factory: no approval
    expect(log).toEqual(['acquire'])
    expect(r.stepRuns[0]?.deviceActions).toEqual([])
    expect(r.stepRuns[0]?.output).toMatch(/^device: Fake android/)
  })

  it('still asks when the factory is not trusted, even for a step with no action', async () => {
    const { driver } = recordingDriver()
    const { h, order } = setup(driver)
    await go(factory([deviceStep({})], await project()), h)
    expect(order[0]).toBe('approval')
  })

  it('fails a half-filled step before it asks or boots', async () => {
    const proj = await project()
    const { driver, log } = recordingDriver()
    const { h, order } = setup(driver)
    const noDevice = step({ id: 'dev', prompt: '', kind: 'device', device: DeviceStepConfigSchema.parse({}) } as never)
    const r1 = await go(factory([noDevice], proj), h)
    expect(r1.error).toBe('Choose an emulator or simulator for "dev".')
    const r2 = await go(factory([deviceStep({ launch: {} })], proj), h)
    expect(r2.error).toMatch(/package name/)
    const r3 = await go(factory([deviceStep({ install: { path: 'app.apk' } })], { context: { ...proj.context, projectPath: undefined } } as never), h)
    expect(r3.error).toMatch(/needs a project folder/)
    expect(order).toEqual([])
    expect(log).toEqual([])
  })

  it('looks for the app before it boots, so a missing build never costs a boot', async () => {
    const { driver, log } = recordingDriver()
    const { h, order } = setup(driver)
    const r = await go(factory([deviceStep({ install: { path: 'nope.apk' } })], { ...(await project()), trustCommands: true }), h)
    expect(r.status).toBe('failed')
    expect(r.error).toMatch(/Install: nope\.apk does not exist.*Build it first/)
    expect(order).toEqual([])
    expect(log).toEqual([])
  })

  it('fails the step with the reason, takes the screenshot, and releases a keep-step device', async () => {
    const { driver, log } = recordingDriver()
    const failing = setup(driver)
    const h: EngineHost = { ...failing.h, runCommand: async () => ({ exitCode: 1, output: 'FAILED\n', timedOut: false }) }
    const config = { test: { android: {} }, screenshot: true }
    const r = await go(factory([deviceStep({ ...config, target: target({ keep: 'step' }) })], { ...(await project()), trustCommands: true }), h)
    expect(r.status).toBe('failed')
    expect(r.error).toBe('Run tests failed: Exit code 1')
    expect(r.stepRuns[0]?.screenshots).toHaveLength(1)
    expect(log).toEqual(['acquire', 'screenshot', 'release'])
  })

  it('lets a test and fix loop go on past failing tests when failures are allowed', async () => {
    const { driver } = recordingDriver()
    const failing = setup(driver)
    const h: EngineHost = { ...failing.h, runCommand: async () => ({ exitCode: 3, output: '', timedOut: false }) }
    const r = await go(factory([deviceStep({ test: { android: {} } }, { allowFailure: true })], { ...(await project()), trustCommands: true }), h)
    expect(r.status).toBe('succeeded')
    expect(r.stepRuns[0]?.exitCode).toBe(3)
    expect(r.stepRuns[0]?.output).toContain('exit code: 3')
  })

  it('says so when the device does not start, and when this build cannot keep screenshots', async () => {
    const broken: DeviceDriver = { kind: 'android', list: async () => [], acquire: async () => Promise.reject(new Error('No AVD named Pixel_8.')) }
    const r1 = await go(factory([deviceStep({})], { ...(await project()), trustCommands: true }), setup(broken).h)
    expect(r1.error).toBe('Could not prepare Android emulator Pixel_8 (headless): No AVD named Pixel_8.')

    const { driver } = recordingDriver()
    const r2 = await go(factory([deviceStep({ screenshot: true })], { ...(await project()), trustCommands: true }), setup(driver, { screenshots: false }).h)
    expect(r2.error).toBe('Screenshot failed: This build cannot keep screenshots.')
  })

  it('fails clearly when the build has no devices at all', async () => {
    const { h } = host(scripted(() => 'x'))
    const r = await go(factory([deviceStep({})], { ...(await project()), trustCommands: true }), h)
    expect(r.error).toMatch(/cannot run steps on an emulator or simulator/)
  })

  it('does not count as a model call', async () => {
    const { driver } = recordingDriver()
    const provider = scripted(() => 'x')
    const { h } = host(provider, { devices: { acquire: (t, signal) => new DeviceManager({ android: driver }).acquire(t, { runId: 'r', signal }) } })
    const r = await go(factory([deviceStep({})], { ...(await project()), trustCommands: true }), h)
    expect(provider.requests).toHaveLength(0)
    expect(r.stepRuns[0]?.usage).toBeUndefined()
  })
})

describe('screenshots in the run store', () => {
  it('keeps a picture in the run folder and reads it back, and refuses anything that is not a PNG or not a plain name', async () => {
    const store = new RunStore(await tempDir('aif-shots-'))
    await store.saveScreenshot('run_1', 'dev-1.png', PNG)
    expect(await store.readScreenshot('run_1', 'dev-1.png')).toEqual(PNG)
    expect(await store.readScreenshot('run_1', 'other.png')).toBeNull()
    await expect(store.saveScreenshot('run_1', 'x.png', Buffer.from('<html>'))).rejects.toThrow(/not a PNG/)
    await expect(store.saveScreenshot('run_1', '../x.png', PNG)).rejects.toThrow(/Invalid screenshot name/)
    await expect(store.readScreenshot('run_1', 'a/b.png')).rejects.toThrow(/Invalid screenshot name/)
    await expect(store.readScreenshot('../run', 'a.png')).rejects.toThrow(/Invalid run id/)
  })
})
