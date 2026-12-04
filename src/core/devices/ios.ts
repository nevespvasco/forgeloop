import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DeviceInfo, DeviceTarget, DoctorCheck } from '@shared/domain'
import { APP_ID_PATTERN, DEVICE_URL_PATTERN } from '@shared/domain-helpers'
import { AppError } from '../errors'
import { commandEnv } from '../exec'
import { findExecutable } from '../providers/executable'
import { isPng, runTool, tail } from './tools'
import type { ActionOutcome, DeviceActions, DeviceDriver, DriverContext, DriverLease } from './types'

type IosTarget = Extract<DeviceTarget, { kind: 'ios' }>

export interface IosDriverOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** Where `~/Library/Developer/CoreSimulator` is looked for (the setup row); tests pass a temp folder. */
  homeDir?: string
  /** `xcrun` lookup; tests pass a fake. */
  findExecutable?: (command: string) => string | null
  /** Caps the step's boot time limit (tests pass a short one; the schema's minimum is 10 s). */
  bootTimeoutCapMs?: number
}

/** One iOS simulator as `xcrun simctl list devices --json` describes it, checked field by field. */
export interface Simulator {
  udid: string
  name: string
  state: string
  available: boolean
  availabilityError?: string
  /** `iOS-18-2`, the last part of the runtime identifier. */
  runtime: string
  /** `iOS 18.2`. */
  runtimeLabel: string
  version: number[]
}

const UDID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/
const IOS_RUNTIME = /\.SimRuntime\.(iOS-(\d+(?:-\d+)*))$/
/** Same rule as the schema for the name; checked again before anything uses it. */
const DEVICE_NAME = /^\w[\w .()-]{0,99}$/
const LIST_TIMEOUT_MS = 30_000

const MISSING_XCRUN = 'xcrun was not found. Install Xcode from the App Store and open it once so it can finish setting up.'
const LIST_FAILED = 'Could not list iOS simulators with `xcrun simctl`. Install Xcode, open it once, and add an iOS simulator runtime in Xcode → Settings → Components.'
const NO_SIMULATORS = 'There are no iOS simulators yet. Add an iOS runtime in Xcode → Settings → Components, then create a simulator in Window → Devices and Simulators.'

/** `iOS-18-2`, `18-2`, `18.2` and `iOS 18.2` all name the same runtime. */
function normalizeRuntime(value: string): string {
  const digits = value.replace(/^iOS[-\s]?/i, '').replace(/\./g, '-')
  return `iOS-${digits}`
}

/** Reads `xcrun simctl list devices --json`. The tool's output is treated as untrusted input: only well-formed entries are kept. */
export function parseSimulators(json: string): Simulator[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return []
  }
  const devices = parsed && typeof parsed === 'object' ? (parsed as { devices?: unknown }).devices : undefined
  if (!devices || typeof devices !== 'object') return []
  const out: Simulator[] = []
  for (const [runtimeId, list] of Object.entries(devices as Record<string, unknown>)) {
    const match = IOS_RUNTIME.exec(runtimeId)
    if (!match || !Array.isArray(list)) continue
    const runtime = match[1] as string
    const version = (match[2] as string).split('-').map(Number)
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue
      const e = entry as Record<string, unknown>
      if (typeof e.udid !== 'string' || !UDID.test(e.udid) || typeof e.name !== 'string' || !e.name || e.name.length > 200) continue
      out.push({
        udid: e.udid,
        name: e.name,
        state: typeof e.state === 'string' ? e.state : 'Unknown',
        available: e.isAvailable !== false,
        ...(typeof e.availabilityError === 'string' && e.availabilityError ? { availabilityError: e.availabilityError.slice(0, 300) } : {}),
        runtime,
        runtimeLabel: `iOS ${version.join('.')}`,
        version
      })
    }
  }
  return out
}

const newerFirst = (a: Simulator, b: Simulator): number => {
  for (let i = 0; i < Math.max(a.version.length, b.version.length); i++) {
    const d = (b.version[i] ?? 0) - (a.version[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/**
 * The simulator a target names: by UDID, or by name (narrowed by `runtime` when given). A name that exists under several
 * runtimes gets the one already booted, else the newest runtime, so the label always says which one it was.
 */
export function pickSimulator(target: Pick<IosTarget, 'device' | 'runtime'>, simulators: readonly Simulator[]): Simulator | undefined {
  const byUdid = simulators.find((s) => s.udid.toLowerCase() === target.device.toLowerCase())
  if (byUdid) return byUdid
  const runtime = target.runtime ? normalizeRuntime(target.runtime) : undefined
  const named = simulators.filter((s) => s.name === target.device && (!runtime || s.runtime === runtime))
  return named.find((s) => s.state === 'Booted') ?? [...named].sort(newerFirst)[0]
}

/**
 * iOS simulators through Xcode's `xcrun simctl` (ADR-0035), on macOS only. A simulator that is already booted is used as it
 * is and left running; one that is not is booted (without opening the Simulator app), waited for with `simctl bootstatus`
 * within the step's boot time limit, and shut down again when Forgeloop lets go of it. The command gets `SIMULATOR_UDID`,
 * so `xcodebuild -destination id=$SIMULATOR_UDID`, `simctl` and test runners use that simulator and no other.
 */
export function createIosDriver(options: IosDriverOptions = {}): DeviceDriver {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const lookup = options.findExecutable ?? ((command: string) => findExecutable(command))

  const toolEnv = (): NodeJS.ProcessEnv => {
    const out: NodeJS.ProcessEnv = commandEnv(env)
    if (env.DEVELOPER_DIR) out.DEVELOPER_DIR = env.DEVELOPER_DIR
    // `simctl` is not a command a model wrote: it must not be told it runs under CI.
    delete out.CI
    return out
  }

  const list = async (xcrun: string, signal?: AbortSignal): Promise<Simulator[] | undefined> => {
    const result = await runTool(xcrun, ['simctl', 'list', 'devices', '--json'], toolEnv(), signal, LIST_TIMEOUT_MS)
    return result.ok ? parseSimulators(result.stdout) : undefined
  }

  const shutdown = (xcrun: string, udid: string) => runTool(xcrun, ['simctl', 'shutdown', udid], toolEnv())

  /** The Device step's actions on one simulator: every call is `xcrun simctl <verb> <udid> …`, so no other simulator is touched. */
  const actionsFor = (xcrun: string, udid: string): DeviceActions => {
    const simctl = (args: string[], signal: AbortSignal, timeoutMs: number) => runTool(xcrun, ['simctl', ...args], toolEnv(), signal, timeoutMs)
    const judge = (result: { ok: boolean; stdout: string; stderr: string }, signal: AbortSignal): ActionOutcome => {
      if (signal.aborted) return { ok: false, detail: 'Cancelled' }
      if (result.ok) return { ok: true }
      const said = tail(`${result.stderr}\n${result.stdout}`, 4)
      return { ok: false, ...(said ? { detail: said } : {}) }
    }
    const checkApp = (appId: string) => {
      if (!APP_ID_PATTERN.test(appId)) throw new AppError(`"${appId}" is not a valid bundle id.`, 'invalid')
    }
    return {
      async uninstall(appId, signal) {
        checkApp(appId)
        return judge(await simctl(['uninstall', udid, appId], signal, 60_000), signal)
      },
      async install(file, signal) {
        return judge(await simctl(['install', udid, file], signal, 300_000), signal)
      },
      // A simulator has no "clear data" of its own; the step uninstalls before the install instead.
      async clearData() {
        return { ok: true, detail: 'Not needed: iOS clears an app’s data when it is uninstalled.' }
      },
      async launch(appId, _activity, signal) {
        checkApp(appId)
        return judge(await simctl(['launch', udid, appId], signal, 60_000), signal)
      },
      async openUrl(url, signal) {
        if (!DEVICE_URL_PATTERN.test(url)) throw new AppError('That link is not valid.', 'invalid')
        return judge(await simctl(['openurl', udid, url], signal, 30_000), signal)
      },
      async screenshot(signal) {
        const dir = await mkdtemp(join(tmpdir(), 'forgeloop-shot-'))
        const file = join(dir, 'screen.png')
        try {
          const result = await simctl(['io', udid, 'screenshot', '--type=png', file], signal, 30_000)
          if (!result.ok) return judge(result, signal)
          const png = await readFile(file).catch(() => undefined)
          if (!png || !isPng(png)) return { ok: false, detail: 'The simulator did not return a picture.' }
          return { ok: true, png }
        } finally {
          await rm(dir, { recursive: true, force: true })
        }
      }
    }
  }

  return {
    kind: 'ios',

    async list(): Promise<DeviceInfo[]> {
      const row = (reason: string): DeviceInfo[] => [{ kind: 'ios', id: 'ios:*', label: 'iOS simulator', state: 'stopped', available: false, reason }]
      if (platform !== 'darwin') return row('iOS simulators need macOS.')
      const xcrun = lookup('xcrun')
      if (!xcrun) return row(MISSING_XCRUN)
      const simulators = await list(xcrun)
      if (!simulators) return row(LIST_FAILED)
      if (simulators.length === 0) return row(NO_SIMULATORS)
      return [...simulators]
        .sort((a, b) => newerFirst(a, b) || a.name.localeCompare(b.name))
        .map((s) => ({
          kind: 'ios' as const,
          id: `ios:${s.udid}`,
          label: `${s.name} (${s.runtimeLabel})`,
          name: s.name,
          runtime: s.runtime,
          state: s.state === 'Booted' ? ('running' as const) : ('stopped' as const),
          available: s.available,
          ...(!s.available ? { reason: s.availabilityError ?? 'Xcode says this simulator is not available.' } : {})
        }))
    },

    async acquire(target: DeviceTarget, context: DriverContext): Promise<DriverLease> {
      const ios = target as IosTarget
      if (platform !== 'darwin') throw new AppError('iOS simulators need macOS.', 'config')
      if (!DEVICE_NAME.test(ios.device)) throw new AppError(`"${ios.device}" is not a valid simulator name or UDID.`, 'invalid')
      const xcrun = lookup('xcrun')
      if (!xcrun) throw new AppError(MISSING_XCRUN, 'config')
      const simulators = await list(xcrun, context.signal)
      if (context.signal.aborted) throw new AppError('Cancelled', 'cancelled')
      if (!simulators) throw new AppError(LIST_FAILED, 'config')

      const sim = pickSimulator(ios, simulators)
      if (!sim) {
        const names = [...new Set(simulators.filter((s) => s.available).map((s) => s.name))].slice(0, 12)
        const which = ios.runtime ? `"${ios.device}" on ${normalizeRuntime(ios.runtime).replace('-', ' ').replace(/-/g, '.')}` : `"${ios.device}"`
        throw new AppError(
          `There is no iOS simulator named ${which}. ${names.length > 0 ? `This Mac has: ${names.join(', ')}.` : NO_SIMULATORS}`,
          'not-found'
        )
      }
      if (!sim.available) throw new AppError(`${sim.name} (${sim.runtimeLabel}) is not available: ${sim.availabilityError ?? 'Xcode says it cannot be used.'}`, 'config')

      // A simulator that is booted (or booting) already belongs to whoever started it: wait for it, never shut it down.
      const owned = sim.state === 'Shutdown'
      if (owned) {
        const boot = await runTool(xcrun, ['simctl', 'boot', sim.udid], toolEnv(), context.signal)
        if (!boot.ok && !/current state: Booted/i.test(boot.stderr)) {
          if (context.signal.aborted) throw new AppError('Cancelled', 'cancelled')
          const said = tail(boot.stderr)
          throw new AppError(`Could not boot ${sim.name} (${sim.runtimeLabel})${said ? `:\n${said}` : '.'}`, 'config')
        }
      }

      const limitMs = Math.min(ios.bootTimeoutSec * 1000, options.bootTimeoutCapMs ?? Number.POSITIVE_INFINITY)
      const started = Date.now()
      const ready = await runTool(xcrun, ['simctl', 'bootstatus', sim.udid], toolEnv(), context.signal, limitMs)
      if (!ready.ok) {
        if (owned) await shutdown(xcrun, sim.udid)
        if (context.signal.aborted) throw new AppError('Cancelled', 'cancelled')
        if (Date.now() - started >= limitMs - 50) {
          throw new AppError(`${sim.name} (${sim.runtimeLabel}) did not finish booting within ${Math.round(limitMs / 1000)}s. Raise the boot time limit on the step.`, 'timeout')
        }
        const said = tail(ready.stderr)
        throw new AppError(`${sim.name} (${sim.runtimeLabel}) did not boot${said ? `:\n${said}` : '.'}`, 'config')
      }

      const leaseEnv: Record<string, string> = { SIMULATOR_UDID: sim.udid }
      if (env.DEVELOPER_DIR) leaseEnv.DEVELOPER_DIR = env.DEVELOPER_DIR
      return {
        device: { kind: 'ios', id: `ios:${sim.udid}`, label: `iOS simulator ${sim.name} (${sim.runtimeLabel})`, bootedByForgeloop: owned },
        env: leaseEnv,
        pathDirs: [],
        actions: actionsFor(xcrun, sim.udid),
        release: async () => {
          if (!owned) return { shutDown: false } // it was booted before Forgeloop came; leave it as it was
          await shutdown(xcrun, sim.udid)
          return { shutDown: true }
        }
      }
    }
  }
}

/** The setup row for iOS simulators, on macOS only. Optional: a Mac without Xcode is not broken, it just cannot run iOS steps. */
export function iosCheck(options: IosDriverOptions = {}): DoctorCheck {
  const base = { id: 'devices-ios', label: 'iOS simulator', status: 'ok' as const }
  const notSetUp = (fix: string): DoctorCheck => ({ ...base, detail: 'Not set up. Only needed for steps that run on an iOS simulator.', fix })
  const lookup = options.findExecutable ?? ((command: string) => findExecutable(command))
  if (!lookup('xcrun')) return notSetUp(MISSING_XCRUN)
  // The checklist runs on every launch and from Settings, so it looks at files only. The first `simctl` call on a Mac starts
  // the simulator service and can take many seconds; the device list (`devices.list()`) is where simctl is asked.
  const count = simulatorFolders(join(options.homeDir ?? homedir(), 'Library', 'Developer', 'CoreSimulator', 'Devices'))
  if (count === 0) return notSetUp(NO_SIMULATORS)
  return { ...base, detail: `Xcode has ${count} simulator${count === 1 ? '' : 's'} on this Mac: steps can run on an iOS simulator.` }
}

/** How many simulators Xcode keeps in `folder`: one subfolder with a `device.plist` per simulator. */
function simulatorFolders(folder: string): number {
  try {
    return readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory() && UDID.test(entry.name) && existsSync(join(folder, entry.name, 'device.plist'))).length
  } catch {
    return 0
  }
}
