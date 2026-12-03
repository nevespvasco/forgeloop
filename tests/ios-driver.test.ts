import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DeviceTargetSchema, type DeviceTarget } from '../src/shared/domain'
import { deviceChecks } from '../src/core/devices/checks'
import { createIosDriver, iosCheck, parseSimulators, pickSimulator, type IosDriverOptions } from '../src/core/devices/ios'
import { deviceCommandEnv } from '../src/core/exec'
import { tempDir } from './helpers'

const ios = (device: string, extra: Record<string, unknown> = {}): DeviceTarget => DeviceTargetSchema.parse({ kind: 'ios', device, ...extra })
const live = () => new AbortController().signal

const U1 = '11111111-1111-4111-8111-111111111111' // iPhone 15, iOS 17.5
const U2 = '22222222-2222-4222-8222-222222222222' // iPhone 15, iOS 18.2
const U3 = '33333333-3333-4333-8333-333333333333' // iPhone 16, iOS 18.2, booted
const U4 = '44444444-4444-4444-8444-444444444444' // iPad Air, iOS 18.2, unavailable
const U5 = '55555555-5555-4555-8555-555555555555' // Apple Watch (not iOS)

const devices = () => ({
  'com.apple.CoreSimulator.SimRuntime.iOS-17-5': [{ udid: U1, name: 'iPhone 15', state: 'Shutdown', isAvailable: true }],
  'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
    { udid: U2, name: 'iPhone 15', state: 'Shutdown', isAvailable: true },
    { udid: U3, name: 'iPhone 16', state: 'Booted', isAvailable: true },
    { udid: U4, name: 'iPad Air', state: 'Shutdown', isAvailable: false, availabilityError: 'runtime profile not found' }
  ],
  'com.apple.CoreSimulator.SimRuntime.watchOS-11-0': [{ udid: U5, name: 'Apple Watch', state: 'Shutdown', isAvailable: true }]
})

/**
 * A fake `xcrun simctl`: list, boot, bootstatus and shutdown against a JSON state file, so the driver's real `execFile`
 * code runs. `mode` makes booting fail or never finish; `broken` makes simctl itself fail.
 */
async function fakeXcrun(state: { mode?: 'bootfail' | 'never'; broken?: boolean } = {}) {
  const dir = await tempDir('aif-ios-')
  const stateFile = join(dir, 'state.json')
  await writeFile(stateFile, JSON.stringify({ devices: devices(), log: [], ...state }))
  const xcrun = join(dir, 'xcrun')
  await writeFile(
    xcrun,
    `#!${process.execPath}
const fs = require('node:fs')
const STATE = ${JSON.stringify(stateFile)}
const read = () => JSON.parse(fs.readFileSync(STATE, 'utf8'))
const write = (s) => fs.writeFileSync(STATE, JSON.stringify(s))
const find = (s, udid) => { for (const list of Object.values(s.devices)) for (const d of list) if (d.udid === udid) return d }
const args = process.argv.slice(2)
if (args[0] !== 'simctl') process.exit(2)
const cmd = args[1], udid = args[2]
const s = read()
if (s.broken) { process.stderr.write('xcrun: error: unable to find utility "simctl", not a developer tool or in PATH\\n'); process.exit(72) }
if (cmd === 'list') { process.stdout.write(JSON.stringify({ devices: s.devices })); process.exit(0) }
if (cmd === 'boot') {
  s.log.push('boot ' + udid)
  const d = find(s, udid)
  if (s.mode === 'bootfail') { write(s); process.stderr.write('An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\\nUnable to boot device because it cannot be located on disk.\\n'); process.exit(149) }
  if (d.state === 'Booted') { write(s); process.stderr.write('Unable to boot device in current state: Booted\\n'); process.exit(149) }
  d.state = s.mode === 'never' ? 'Booting' : 'Booted'
  write(s)
  process.exit(0)
}
if (cmd === 'bootstatus') {
  const tick = () => { const d = find(read(), udid); if (d && d.state === 'Booted') process.exit(0); setTimeout(tick, 50) }
  tick()
} else if (cmd === 'shutdown') {
  s.log.push('shutdown ' + udid)
  find(s, udid).state = 'Shutdown'
  write(s)
  process.exit(0)
} else process.exit(1)
`
  )
  await chmod(xcrun, 0o755)
  const log = async (): Promise<string[]> => JSON.parse(await readFile(stateFile, 'utf8')).log
  const driver = (extra: IosDriverOptions = {}) =>
    createIosDriver({ env: { HOME: dir, PATH: process.env.PATH ?? '/usr/bin:/bin' }, platform: 'darwin', findExecutable: (c) => (c === 'xcrun' ? xcrun : null), ...extra })
  return { dir, xcrun, driver, log }
}

describe('reading simctl’s list', () => {
  it('keeps well-formed iOS simulators only, with their runtime', () => {
    const list = parseSimulators(JSON.stringify({ devices: devices() }))
    expect(list.map((s) => [s.name, s.runtimeLabel, s.state, s.available])).toEqual([
      ['iPhone 15', 'iOS 17.5', 'Shutdown', true],
      ['iPhone 15', 'iOS 18.2', 'Shutdown', true],
      ['iPhone 16', 'iOS 18.2', 'Booted', true],
      ['iPad Air', 'iOS 18.2', 'Shutdown', false]
    ])
    expect(list[3]?.availabilityError).toBe('runtime profile not found')
  })

  it('ignores anything malformed: bad JSON, odd shapes, a udid that is not one', () => {
    expect(parseSimulators('not json')).toEqual([])
    expect(parseSimulators('{"devices": []}')).toEqual([])
    expect(
      parseSimulators(
        JSON.stringify({
          devices: {
            'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [{ udid: '--wipe', name: 'x' }, { udid: U2 }, 'nope', { udid: U2, name: 'Fine', state: 'Shutdown' }],
            'com.apple.CoreSimulator.SimRuntime.iOS-17-0': 'not a list'
          }
        })
      ).map((s) => s.name)
    ).toEqual(['Fine'])
  })
})

describe('choosing the simulator a target names', () => {
  const sims = parseSimulators(JSON.stringify({ devices: devices() }))

  it('takes a UDID as it is, in any case', () => {
    expect(pickSimulator({ device: U1.toUpperCase() }, sims)?.udid).toBe(U1)
  })

  it('picks the newest runtime for a name, unless a runtime narrows it', () => {
    expect(pickSimulator({ device: 'iPhone 15' }, sims)?.udid).toBe(U2)
    for (const runtime of ['iOS-17-5', '17-5', '17.5', 'iOS 17.5']) expect(pickSimulator({ device: 'iPhone 15', runtime }, sims)?.udid, runtime).toBe(U1)
    expect(pickSimulator({ device: 'iPhone 15', runtime: '16.0' }, sims)).toBeUndefined()
  })

  it('prefers the one that is already booted', () => {
    const booted = sims.map((s) => (s.udid === U1 ? { ...s, state: 'Booted' } : s))
    expect(pickSimulator({ device: 'iPhone 15' }, booted)?.udid).toBe(U1)
  })
})

describe('iOS driver: listing', () => {
  it('lists the iOS simulators, newest runtime first, marks the booted ones and explains the unavailable ones', async () => {
    const { driver } = await fakeXcrun()
    const list = await driver().list()
    expect(list.map((d) => [d.id, d.label, d.state, d.available])).toEqual([
      [`ios:${U4}`, 'iPad Air (iOS 18.2)', 'stopped', false],
      [`ios:${U2}`, 'iPhone 15 (iOS 18.2)', 'stopped', true],
      [`ios:${U3}`, 'iPhone 16 (iOS 18.2)', 'running', true],
      [`ios:${U1}`, 'iPhone 15 (iOS 17.5)', 'stopped', true]
    ])
    expect(list[0]?.reason).toBe('runtime profile not found')
  })

  it('says what is missing instead of failing: not a Mac, no xcrun, simctl broken', async () => {
    const linux = createIosDriver({ platform: 'linux', findExecutable: () => null })
    expect((await linux.list())[0]).toMatchObject({ available: false, reason: 'iOS simulators need macOS.' })
    await expect(linux.acquire(ios('iPhone 16'), { signal: live() })).rejects.toMatchObject({ code: 'config', message: 'iOS simulators need macOS.' })

    const noXcode = createIosDriver({ platform: 'darwin', findExecutable: () => null })
    expect((await noXcode.list())[0]).toMatchObject({ available: false, reason: expect.stringMatching(/Install Xcode/) })

    const broken = await fakeXcrun({ broken: true })
    expect((await broken.driver().list())[0]).toMatchObject({ available: false, reason: expect.stringMatching(/Could not list iOS simulators/) })
    await expect(broken.driver().acquire(ios('iPhone 16'), { signal: live() })).rejects.toMatchObject({ code: 'config' })
  })
})

describe('iOS driver: booting and letting go', () => {
  it('boots a shut-down simulator without opening the Simulator app, waits for it, and shuts it down on release', async () => {
    const fake = await fakeXcrun()
    const lease = await fake.driver({ env: { HOME: fake.dir, PATH: process.env.PATH ?? '', DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer' } }).acquire(ios('iPhone 15'), { signal: live() })
    expect(lease.device).toEqual({ kind: 'ios', id: `ios:${U2}`, label: 'iOS simulator iPhone 15 (iOS 18.2)', bootedByForgeloop: true })
    expect(lease.env).toEqual({ SIMULATOR_UDID: U2, DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer' })
    expect(lease.pathDirs).toEqual([])
    expect(() => deviceCommandEnv({ extraEnv: lease.env, extraPath: lease.pathDirs }, {})).not.toThrow()
    expect(await fake.log()).toEqual([`boot ${U2}`])

    expect(await lease.release()).toEqual({ shutDown: true })
    expect(await fake.log()).toEqual([`boot ${U2}`, `shutdown ${U2}`])
  })

  it('uses a simulator that is already booted as it is, and leaves it running', async () => {
    const fake = await fakeXcrun()
    const lease = await fake.driver().acquire(ios('iPhone 16'), { signal: live() })
    expect(lease.device.bootedByForgeloop).toBe(false)
    expect(lease.env).toEqual({ SIMULATOR_UDID: U3 })
    expect(await lease.release()).toEqual({ shutDown: false })
    expect(await fake.log()).toEqual([])
  })

  it('boots the runtime it was asked for', async () => {
    const fake = await fakeXcrun()
    const lease = await fake.driver().acquire(ios('iPhone 15', { runtime: '17.5' }), { signal: live() })
    expect(lease.env.SIMULATOR_UDID).toBe(U1)
    expect(lease.device.label).toBe('iOS simulator iPhone 15 (iOS 17.5)')
    await lease.release()
  })

  it('names the simulators it has when asked for one it does not', async () => {
    const fake = await fakeXcrun()
    await expect(fake.driver().acquire(ios('iPhone 99'), { signal: live() })).rejects.toMatchObject({
      code: 'not-found',
      message: expect.stringContaining('This Mac has: iPhone 15, iPhone 16.')
    })
    await expect(fake.driver().acquire(ios('iPhone 16', { runtime: '17.5' }), { signal: live() })).rejects.toMatchObject({
      message: expect.stringContaining('"iPhone 16" on iOS 17.5')
    })
    expect(await fake.log()).toEqual([])
  })

  it('refuses a simulator Xcode marks unavailable, with Xcode’s reason', async () => {
    const fake = await fakeXcrun()
    await expect(fake.driver().acquire(ios('iPad Air'), { signal: live() })).rejects.toMatchObject({ code: 'config', message: expect.stringContaining('runtime profile not found') })
  })

  it('checks the name again before any tool sees it', async () => {
    const fake = await fakeXcrun()
    const sneaky = { kind: 'ios', device: '-erase', bootTimeoutSec: 60, keep: 'run' } as DeviceTarget
    await expect(fake.driver().acquire(sneaky, { signal: live() })).rejects.toMatchObject({ code: 'invalid' })
    expect(await fake.log()).toEqual([])
  })
})

describe('iOS driver: when booting goes wrong', () => {
  it('reports what simctl said when it cannot boot', async () => {
    const fake = await fakeXcrun({ mode: 'bootfail' })
    await expect(fake.driver().acquire(ios('iPhone 15'), { signal: live() })).rejects.toMatchObject({
      code: 'config',
      message: expect.stringMatching(/Could not boot iPhone 15 \(iOS 18\.2\)[\s\S]*cannot be located on disk/)
    })
  })

  it('gives up at the boot time limit and shuts down the simulator it booted', async () => {
    const fake = await fakeXcrun({ mode: 'never' })
    await expect(fake.driver({ bootTimeoutCapMs: 500 }).acquire(ios('iPhone 15'), { signal: live() })).rejects.toMatchObject({
      code: 'timeout',
      message: expect.stringMatching(/did not finish booting/)
    })
    expect(await fake.log()).toEqual([`boot ${U2}`, `shutdown ${U2}`])
  })

  it('stops waiting when the run is cancelled, and shuts down the simulator it booted', async () => {
    const fake = await fakeXcrun({ mode: 'never' })
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 300)
    await expect(fake.driver().acquire(ios('iPhone 15'), { signal: controller.signal })).rejects.toMatchObject({ code: 'cancelled' })
    expect(await fake.log()).toEqual([`boot ${U2}`, `shutdown ${U2}`])
  })
})

describe('iOS row in the setup checklist', () => {
  /** A home folder where Xcode keeps `count` simulators, plus a folder that is not one. */
  async function homeWithSimulators(count: number): Promise<string> {
    const home = await tempDir('aif-ios-home-')
    const folder = join(home, 'Library', 'Developer', 'CoreSimulator', 'Devices')
    for (const udid of [U1, U2, U3].slice(0, count)) {
      await mkdir(join(folder, udid), { recursive: true })
      await writeFile(join(folder, udid, 'device.plist'), '<plist/>')
    }
    await mkdir(join(folder, 'device_set.plist.d'), { recursive: true })
    return home
  }

  it('shows on macOS only, as ready or as not set up with what to do, never as a failure', async () => {
    const fake = await fakeXcrun()
    const lookup = (c: string) => (c === 'xcrun' ? fake.xcrun : null)
    const mac = deviceChecks({ env: {}, platform: 'darwin', homeDir: await homeWithSimulators(3), findExecutable: lookup })
    expect(mac.map((c) => c.id)).toEqual(['devices-browser', 'devices-android', 'devices-ios'])
    expect(mac[2]).toMatchObject({ status: 'ok', detail: 'Xcode has 3 simulators on this Mac: steps can run on an iOS simulator.' })
    expect(mac[2]?.fix).toBeUndefined()

    expect(iosCheck({ findExecutable: () => null, homeDir: await homeWithSimulators(3) })).toMatchObject({ status: 'ok', detail: expect.stringMatching(/Not set up/), fix: expect.stringMatching(/Install Xcode/) })
    expect(iosCheck({ findExecutable: lookup, homeDir: await homeWithSimulators(0) })).toMatchObject({ status: 'ok', fix: expect.stringMatching(/Devices and Simulators/) })

    const linux = deviceChecks({ env: {}, platform: 'linux', homeDir: fake.dir, findExecutable: () => null })
    expect(linux.map((c) => c.id)).toEqual(['devices-browser', 'devices-android'])
  })

  it('never starts simctl: the checklist must stay instant even when the simulator service is slow to start', async () => {
    const fake = await fakeXcrun({ broken: true })
    const started = Date.now()
    iosCheck({ findExecutable: (c) => (c === 'xcrun' ? fake.xcrun : null), homeDir: await homeWithSimulators(1) })
    expect(Date.now() - started).toBeLessThan(200)
    expect(await fake.log()).toEqual([])
  })
})
