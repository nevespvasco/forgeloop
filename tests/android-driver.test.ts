import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DeviceTargetSchema, type DeviceTarget } from '../src/shared/domain'
import { createAndroidDriver, findAndroidTools, type AndroidDriverOptions } from '../src/core/devices/android'
import { deviceChecks } from '../src/core/devices/checks'
import { deviceCommandEnv } from '../src/core/exec'
import { tempDir } from './helpers'

const android = (avd: string, extra: Record<string, unknown> = {}): DeviceTarget => DeviceTargetSchema.parse({ kind: 'android', avd, ...extra })
const live = () => new AbortController().signal
const exists = (path: string) => stat(path).then(() => true, () => false)

/**
 * A fake Android SDK: `emulator` and `adb` scripts that share a state folder, so the driver's real `execFile` / `spawn`
 * code runs. `running-<port>` holds the AVD an emulator runs, `booted-<port>` says Android finished booting,
 * `killed-<port>` records an `emu kill`. `mode` makes the emulator crash or never finish booting.
 */
async function fakeSdk(avds: string[], options: { mode?: 'crash' | 'never'; adb?: boolean } = {}) {
  const root = await tempDir('aif-android-')
  const sdk = join(root, 'sdk')
  const state = join(root, 'state')
  await mkdir(join(sdk, 'emulator'), { recursive: true })
  await mkdir(join(sdk, 'platform-tools'), { recursive: true })
  await mkdir(state, { recursive: true })
  await writeFile(join(state, 'avds'), avds.map((a) => `${a}\n`).join(''))
  if (options.mode) await writeFile(join(state, 'mode'), options.mode)

  const emulator = join(sdk, 'emulator', 'emulator')
  await writeFile(
    emulator,
    `#!/bin/sh
STATE='${state}'
if [ "$1" = "-list-avds" ]; then
  echo "INFO    | Android emulator version 35.1.20 (build_id 12345)"
  cat "$STATE/avds"
  exit 0
fi
echo "$@" > "$STATE/launch-args"
AVD=""; PORT=""
while [ $# -gt 0 ]; do
  case "$1" in
    -avd) AVD="$2"; shift 2;;
    -port) PORT="$2"; shift 2;;
    *) shift;;
  esac
done
MODE=$(cat "$STATE/mode" 2>/dev/null)
if [ "$MODE" = "crash" ]; then echo "PANIC: Broken AVD system path. Check your ANDROID_SDK_ROOT value" >&2; exit 1; fi
echo "$AVD" > "$STATE/running-$PORT"
if [ "$MODE" != "never" ]; then (sleep 0.3; [ -f "$STATE/running-$PORT" ] && touch "$STATE/booted-$PORT") & fi
while [ -f "$STATE/running-$PORT" ]; do sleep 0.1; done
exit 0
`
  )
  await chmod(emulator, 0o755)

  if (options.adb !== false) {
    const adb = join(sdk, 'platform-tools', 'adb')
    await writeFile(
      adb,
      `#!/bin/sh
STATE='${state}'
if [ "$1" = "devices" ]; then
  echo "List of devices attached"
  for f in "$STATE"/running-*; do [ -f "$f" ] || continue; p=\${f##*-}; printf 'emulator-%s\\tdevice\\n' "$p"; done
  exit 0
fi
if [ "$1" = "-s" ]; then
  p=\${2#emulator-}; shift 2
  case "$*" in
    "emu avd name") cat "$STATE/running-$p" 2>/dev/null || exit 1; echo OK;;
    "shell getprop sys.boot_completed") if [ -f "$STATE/booted-$p" ]; then echo 1; else echo; fi;;
    "emu kill") touch "$STATE/killed-$p"; rm -f "$STATE/running-$p" "$STATE/booted-$p"; echo OK;;
    *) exit 1;;
  esac
  exit 0
fi
exit 1
`
    )
    await chmod(adb, 0o755)
  }

  /** An emulator that was already running before Forgeloop came (no process: adb only sees its state). */
  const alreadyRunning = async (port: number, avd: string) => {
    await writeFile(join(state, `running-${port}`), `${avd}\n`)
    await writeFile(join(state, `booted-${port}`), '')
  }
  const driver = (extra: AndroidDriverOptions = {}) =>
    createAndroidDriver({
      env: { ANDROID_HOME: sdk, HOME: root, PATH: process.env.PATH ?? '/usr/bin:/bin' },
      platform: 'linux',
      homeDir: root,
      findExecutable: () => null,
      pollMs: 50,
      stopTimeoutMs: 3000,
      ...extra
    })
  return { root, sdk, state, driver, alreadyRunning }
}

describe('finding the Android SDK', () => {
  it('looks in ANDROID_HOME, then ANDROID_SDK_ROOT, then where Android Studio installs it', async () => {
    const { sdk, root } = await fakeSdk(['Pixel_8'])
    const none = () => null
    expect(findAndroidTools({ env: { ANDROID_HOME: sdk }, homeDir: '/nowhere', findExecutable: none })).toEqual({
      sdk,
      emulator: join(sdk, 'emulator', 'emulator'),
      adb: join(sdk, 'platform-tools', 'adb')
    })
    expect(findAndroidTools({ env: { ANDROID_HOME: '/missing', ANDROID_SDK_ROOT: sdk }, homeDir: '/nowhere', findExecutable: none }).sdk).toBe(sdk)

    const home = await tempDir('aif-home-')
    await mkdir(join(home, 'Android'), { recursive: true })
    await (await import('node:fs/promises')).symlink(sdk, join(home, 'Android', 'Sdk'))
    expect(findAndroidTools({ env: {}, platform: 'linux', homeDir: home, findExecutable: none }).sdk).toBe(join(home, 'Android', 'Sdk'))
    expect(findAndroidTools({ env: {}, platform: 'darwin', homeDir: home, findExecutable: none }).sdk).toBeUndefined()
    expect(findAndroidTools({ env: {}, homeDir: root, findExecutable: (c) => `/usr/bin/${c}` })).toEqual({ emulator: '/usr/bin/emulator', adb: '/usr/bin/adb' })
  })
})

describe('Android driver: listing', () => {
  it('lists the virtual devices, ignores the emulator’s notices and marks the running ones', async () => {
    const sdk = await fakeSdk(['Pixel_8', 'Tablet_API_35'])
    await sdk.alreadyRunning(5554, 'Tablet_API_35')
    expect(await sdk.driver().list()).toEqual([
      { kind: 'android', id: 'android:Pixel_8', label: 'Pixel_8', name: 'Pixel_8', state: 'stopped', available: true },
      { kind: 'android', id: 'android:Tablet_API_35', label: 'Tablet_API_35', name: 'Tablet_API_35', state: 'running', available: true }
    ])
  })

  it('says what is missing instead of failing: no SDK, no adb, no virtual device, unsupported system', async () => {
    const empty = await tempDir('aif-home-')
    const noSdk = createAndroidDriver({ env: {}, platform: 'linux', homeDir: empty, findExecutable: () => null })
    expect(await noSdk.list()).toEqual([expect.objectContaining({ available: false, reason: expect.stringMatching(/emulator was not found.*ANDROID_HOME/) })])
    await expect(noSdk.acquire(android('Pixel_8'), { signal: live() })).rejects.toMatchObject({ code: 'config', message: expect.stringMatching(/ANDROID_HOME/) })

    const noAdb = await fakeSdk(['Pixel_8'], { adb: false })
    expect((await noAdb.driver().list())[0]).toMatchObject({ available: false, reason: expect.stringMatching(/adb/) })

    const noAvds = await fakeSdk([])
    expect((await noAvds.driver().list())[0]).toMatchObject({ available: false, reason: expect.stringMatching(/Device Manager/) })

    const windows = createAndroidDriver({ env: {}, platform: 'win32', homeDir: empty, findExecutable: () => null })
    expect((await windows.list())[0]).toMatchObject({ available: false, reason: expect.stringMatching(/Linux and macOS/) })
    await expect(windows.acquire(android('Pixel_8'), { signal: live() })).rejects.toMatchObject({ code: 'config' })
  })
})

describe('Android driver: booting and letting go', () => {
  it('boots a stopped virtual device headless on the first free port, waits for Android, and shuts it down on release', async () => {
    const sdk = await fakeSdk(['Pixel_8', 'Other'])
    await sdk.alreadyRunning(5554, 'Other')
    const lease = await sdk.driver().acquire(android('Pixel_8', { coldBoot: true }), { signal: live() })

    expect((await readFile(join(sdk.state, 'launch-args'), 'utf8')).trim()).toBe('-avd Pixel_8 -port 5556 -no-boot-anim -no-audio -no-window -no-snapshot-load')
    expect(await exists(join(sdk.state, 'booted-5556'))).toBe(true)
    expect(lease.device).toEqual({ kind: 'android', id: 'android:Pixel_8', label: 'Android emulator Pixel_8 (headless)', bootedByForgeloop: true })
    expect(lease.env).toEqual({ ANDROID_SERIAL: 'emulator-5556', ANDROID_HOME: sdk.sdk, ANDROID_SDK_ROOT: sdk.sdk })
    expect(lease.pathDirs).toEqual([join(sdk.sdk, 'platform-tools'), join(sdk.sdk, 'emulator')])
    // What a command step gets from the lease passes the environment rules for device targets.
    expect(() => deviceCommandEnv({ extraEnv: lease.env, extraPath: lease.pathDirs }, {})).not.toThrow()

    expect(await lease.release()).toEqual({ shutDown: true })
    expect(await exists(join(sdk.state, 'killed-5556'))).toBe(true)
    expect(await exists(join(sdk.state, 'running-5556'))).toBe(false)
    // The emulator that was already running is not touched.
    expect(await exists(join(sdk.state, 'killed-5554'))).toBe(false)
    expect(await exists(join(sdk.state, 'running-5554'))).toBe(true)
  })

  it('uses an emulator that is already running as it is, and leaves it running', async () => {
    const sdk = await fakeSdk(['Pixel_8'])
    await sdk.alreadyRunning(5554, 'Pixel_8')
    const lease = await sdk.driver().acquire(android('Pixel_8'), { signal: live() })
    expect(lease.device.bootedByForgeloop).toBe(false)
    expect(lease.env.ANDROID_SERIAL).toBe('emulator-5554')
    expect(await exists(join(sdk.state, 'launch-args'))).toBe(false)
    expect(await lease.release()).toEqual({ shutDown: false })
    expect(await exists(join(sdk.state, 'killed-5554'))).toBe(false)
  })

  it('opens a window only when asked, and only where there is a screen', async () => {
    const sdk = await fakeSdk(['Pixel_8'])
    await expect(sdk.driver().acquire(android('Pixel_8', { headless: false }), { signal: live() })).rejects.toMatchObject({ code: 'config', message: expect.stringMatching(/screen/) })
    const lease = await sdk
      .driver({ env: { ANDROID_HOME: sdk.sdk, HOME: sdk.root, PATH: process.env.PATH ?? '/usr/bin:/bin', DISPLAY: ':1' } })
      .acquire(android('Pixel_8', { headless: false }), { signal: live() })
    expect(await readFile(join(sdk.state, 'launch-args'), 'utf8')).not.toContain('-no-window')
    expect(lease.device.label).toBe('Android emulator Pixel_8')
    await lease.release()
  })

  it('names the virtual devices it has when asked for one it does not', async () => {
    const sdk = await fakeSdk(['Pixel_8', 'Tablet_API_35'])
    await expect(sdk.driver().acquire(android('Pixel_9'), { signal: live() })).rejects.toMatchObject({
      code: 'not-found',
      message: expect.stringContaining('Pixel_8, Tablet_API_35')
    })
    expect(await exists(join(sdk.state, 'launch-args'))).toBe(false)
  })

  it('checks the name again before any process sees it', async () => {
    const sdk = await fakeSdk(['Pixel_8'])
    const sneaky = { kind: 'android', avd: '-wipe-data', headless: true, coldBoot: false, bootTimeoutSec: 60, keep: 'run' } as DeviceTarget
    await expect(sdk.driver().acquire(sneaky, { signal: live() })).rejects.toMatchObject({ code: 'invalid' })
    expect(await exists(join(sdk.state, 'launch-args'))).toBe(false)
  })
})

describe('Android driver: when booting goes wrong', () => {
  it('reports what the emulator said when it stops while starting', async () => {
    const sdk = await fakeSdk(['Pixel_8'], { mode: 'crash' })
    await expect(sdk.driver().acquire(android('Pixel_8'), { signal: live() })).rejects.toMatchObject({
      code: 'config',
      message: expect.stringMatching(/stopped while starting[\s\S]*PANIC: Broken AVD system path/)
    })
  })

  it('gives up at the boot time limit and shuts down the emulator it started', async () => {
    const sdk = await fakeSdk(['Pixel_8'], { mode: 'never' })
    await expect(sdk.driver({ bootTimeoutCapMs: 600 }).acquire(android('Pixel_8'), { signal: live() })).rejects.toMatchObject({
      code: 'timeout',
      message: expect.stringMatching(/did not finish booting/)
    })
    expect(await exists(join(sdk.state, 'killed-5554'))).toBe(true)
    expect(await exists(join(sdk.state, 'running-5554'))).toBe(false)
  })

  it('stops booting when the run is cancelled, and shuts down the emulator it started', async () => {
    const sdk = await fakeSdk(['Pixel_8'], { mode: 'never' })
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 300)
    await expect(sdk.driver().acquire(android('Pixel_8'), { signal: controller.signal })).rejects.toMatchObject({ code: 'cancelled' })
    expect(await exists(join(sdk.state, 'killed-5554'))).toBe(true)
  })
})

describe('Android row in the setup checklist', () => {
  it('reports the emulator as ready, or as not set up with what to install, without failing the check', async () => {
    const sdk = await fakeSdk(['Pixel_8'])
    const ready = await deviceChecks({ env: { ANDROID_HOME: sdk.sdk }, platform: 'linux', homeDir: sdk.root, findExecutable: () => null })
    expect(ready.map((c) => c.id)).toEqual(['devices-browser', 'devices-android'])
    expect(ready[1]).toMatchObject({ status: 'ok', detail: expect.stringMatching(/emulator and adb were found/) })

    const empty = await tempDir('aif-home-')
    const missing = (await deviceChecks({ env: {}, platform: 'linux', homeDir: empty, findExecutable: () => null }))[1]
    expect(missing).toMatchObject({ status: 'ok', detail: expect.stringMatching(/Not set up/), fix: expect.stringMatching(/Android Studio/) })

    const noAdb = await fakeSdk(['Pixel_8'], { adb: false })
    expect((await deviceChecks({ env: { ANDROID_HOME: noAdb.sdk }, platform: 'linux', homeDir: noAdb.root, findExecutable: () => null }))[1]).toMatchObject({
      fix: expect.stringMatching(/platform-tools/)
    })
  })
})
