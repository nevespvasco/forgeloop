import { spawn, type ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { DeviceInfo, DeviceTarget } from '@shared/domain'
import { describeTarget } from '@shared/domain-helpers'
import { AppError } from '../errors'
import { commandEnv } from '../exec'
import { findExecutable } from '../providers/executable'
import { ACTIVITY_PATTERN, APP_ID_PATTERN, DEVICE_URL_PATTERN } from '@shared/domain-helpers'
import { isExecutable, isPng, quoteForDeviceShell, runTool, runToolBuffer, tail } from './tools'
import type { ActionOutcome, DeviceActions, DeviceDriver, DriverContext, DriverLease } from './types'

type AndroidTarget = Extract<DeviceTarget, { kind: 'android' }>

export interface AndroidDriverOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  homeDir?: string
  /** `adb` / `emulator` lookup on PATH when the SDK folder does not have them; tests pass a fake. */
  findExecutable?: (command: string) => string | null
  /** How often to ask whether a booting emulator is ready. */
  pollMs?: number
  /** How long a stopping emulator gets before it is killed. */
  stopTimeoutMs?: number
  /** Caps the step's boot time limit (tests pass a short one; the schema's minimum is 10 s). */
  bootTimeoutCapMs?: number
}

export interface AndroidTools {
  /** The SDK folder, when the tools were found in one. */
  sdk?: string
  adb?: string
  emulator?: string
}

/** Same rule as the schema: a plain name that cannot be read as an option. Checked again here, before any process sees it. */
const AVD_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
/** The emulator console ports adb scans: even numbers from 5554 (`emulator-5554` is the first emulator's serial). */
const FIRST_PORT = 5554
const LAST_PORT = 5682
const STDERR_TAIL = 4096
/** Settings the emulator reads to find AVDs kept somewhere other than `~/.android`. Locations, not secrets. */
const AVD_LOCATION_KEYS = ['ANDROID_AVD_HOME', 'ANDROID_USER_HOME', 'ANDROID_EMULATOR_HOME', 'ANDROID_PREFS_ROOT'] as const

/**
 * Where the Android tools are: `ANDROID_HOME`, `ANDROID_SDK_ROOT`, the folder Android Studio installs into, then PATH.
 * An SDK counts only if it has the emulator; `adb` may come from PATH.
 */
export function findAndroidTools(options: AndroidDriverOptions = {}): AndroidTools {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const home = options.homeDir ?? homedir()
  const lookup = options.findExecutable ?? ((command: string) => findExecutable(command))
  const defaultSdk = platform === 'darwin' ? join(home, 'Library', 'Android', 'sdk') : join(home, 'Android', 'Sdk')
  for (const sdk of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, defaultSdk]) {
    if (!sdk) continue
    const emulator = join(sdk, 'emulator', 'emulator')
    if (!isExecutable(emulator)) continue
    const bundled = join(sdk, 'platform-tools', 'adb')
    const adb = isExecutable(bundled) ? bundled : (lookup('adb') ?? undefined)
    return { sdk, emulator, ...(adb ? { adb } : {}) }
  }
  const emulator = lookup('emulator')
  const adb = lookup('adb')
  return { ...(emulator ? { emulator } : {}), ...(adb ? { adb } : {}) }
}

const MISSING_EMULATOR =
  'The Android emulator was not found. Install Android Studio (or the SDK command-line tools with the emulator package), and set ANDROID_HOME if the SDK is not in the default folder.'
const MISSING_ADB = 'adb (Android SDK platform-tools) was not found. Install platform-tools from Android Studio’s SDK Manager.'

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })

/**
 * Android Virtual Devices on an emulator (ADR-0035). A device that is already running is used as it is and left
 * running; one that is not is booted on a free console port, waited for until Android says it finished booting, and
 * shut down again when Forgeloop lets go of it. The command gets `ANDROID_SERIAL`, so `adb`, Gradle and test runners
 * talk to that emulator and no other.
 */
export function createAndroidDriver(options: AndroidDriverOptions = {}): DeviceDriver {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const pollMs = options.pollMs ?? 1000
  const stopTimeoutMs = options.stopTimeoutMs ?? 20_000
  const supported = platform === 'linux' || platform === 'darwin'

  /** What the SDK tools themselves get: the allow-listed base plus where the SDK and the AVDs are. */
  const toolEnv = (tools: AndroidTools, extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
    const out: NodeJS.ProcessEnv = { ...commandEnv(env), ...extra }
    if (tools.sdk) {
      out.ANDROID_HOME = tools.sdk
      out.ANDROID_SDK_ROOT = tools.sdk
    }
    for (const key of AVD_LOCATION_KEYS) if (env[key]) out[key] = env[key]
    if (env.JAVA_HOME) out.JAVA_HOME = env.JAVA_HOME
    // The tools are not commands a model wrote: they must not say they run under CI or be told to drop colour.
    delete out.CI
    return out
  }

  const listAvds = async (tools: AndroidTools): Promise<string[]> => {
    const { stdout } = await runTool(tools.emulator as string, ['-list-avds'], toolEnv(tools))
    // The emulator prints notices ("INFO | …") on the same stream; only plain names are AVDs.
    return [...new Set(stdout.split('\n').map((line) => line.trim()).filter((line) => AVD_NAME.test(line)))]
  }

  /** The emulators adb can see: which AVD each one runs, and every console port in use (booting or not). */
  const scan = async (tools: AndroidTools, signal?: AbortSignal): Promise<{ byAvd: Map<string, string>; usedPorts: Set<number> }> => {
    const byAvd = new Map<string, string>()
    const usedPorts = new Set<number>()
    if (!tools.adb) return { byAvd, usedPorts }
    const devices = await runTool(tools.adb, ['devices'], toolEnv(tools), signal)
    for (const line of devices.stdout.split('\n')) {
      const match = /^emulator-(\d+)\s+(\S+)/.exec(line.trim())
      if (!match) continue
      const port = Number(match[1])
      usedPorts.add(port)
      if (match[2] !== 'device') continue
      const serial = `emulator-${port}`
      const name = await runTool(tools.adb, ['-s', serial, 'emu', 'avd', 'name'], toolEnv(tools), signal)
      const avd = name.stdout.split('\n').map((l) => l.trim()).find((l) => l && l !== 'OK')
      if (avd && AVD_NAME.test(avd) && !byAvd.has(avd)) byAvd.set(avd, serial)
    }
    return { byAvd, usedPorts }
  }

  const booted = async (tools: AndroidTools, serial: string, signal: AbortSignal, timeoutMs: number): Promise<boolean> => {
    const result = await runTool(tools.adb as string, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], toolEnv(tools), signal, timeoutMs)
    return result.ok && result.stdout.trim() === '1'
  }

  /** Stops an emulator Forgeloop started: politely through its console, then by killing its process group. */
  const stop = async (tools: AndroidTools, serial: string, child: ChildProcess, exited: Promise<void>): Promise<void> => {
    if (child.pid === undefined) return // it never started
    if (child.exitCode === null && child.signalCode === null) await runTool(tools.adb as string, ['-s', serial, 'emu', 'kill'], toolEnv(tools))
    const gone = await Promise.race([exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), stopTimeoutMs).unref())])
    if (!gone && child.pid !== undefined) {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
    }
  }

  /** The Device step's actions on one emulator: every call is `adb -s <serial> …`, so no other device is ever touched. */
  const actionsFor = (tools: AndroidTools, serial: string): DeviceActions => {
    const adb = tools.adb as string
    const run = (args: string[], signal: AbortSignal, timeoutMs: number) => runTool(adb, ['-s', serial, ...args], toolEnv(tools), signal, timeoutMs)
    /** `adb` often exits 0 and says "Failure" or "Error:" in its output, so the words decide as much as the exit code. */
    const judge = (result: { ok: boolean; stdout: string; stderr: string }, signal: AbortSignal, success?: RegExp): ActionOutcome => {
      // The line that says what went wrong first ("Error: Activity not started, unable to resolve Intent"), not the
      // "Starting: Intent { … }" that adb prints before it.
      const all = `${result.stdout}\n${result.stderr}`
      const problem = all.split('\n').map((l) => l.trim()).filter((l) => /\b(Failure|Error|Exception)\b/.test(l))
      const said = problem.length > 0 ? problem.slice(0, 4).join('\n') : tail(all, 4)
      if (signal.aborted) return { ok: false, detail: 'Cancelled' }
      const failedWords = /\b(Failure|Exception)\b|\bError:/.test(result.stdout) || /\bFailure\b|\bError:/.test(result.stderr)
      const ok = result.ok && !failedWords && (!success || success.test(result.stdout))
      return ok ? { ok: true } : { ok: false, ...(said ? { detail: said } : {}) }
    }
    const checkApp = (appId: string) => {
      if (!APP_ID_PATTERN.test(appId)) throw new AppError(`"${appId}" is not a valid app id.`, 'invalid')
    }
    return {
      async uninstall(appId, signal) {
        checkApp(appId)
        return judge(await run(['uninstall', appId], signal, 60_000), signal, /Success/)
      },
      async install(file, signal) {
        // `-r` replaces an installed copy and keeps its data; `-t` also allows test-only builds.
        return judge(await run(['install', '-r', '-t', file], signal, 300_000), signal, /Success/)
      },
      async clearData(appId, signal) {
        checkApp(appId)
        return judge(await run(['shell', 'pm', 'clear', quoteForDeviceShell(appId)], signal, 30_000), signal, /Success/)
      },
      async launch(appId, activity, signal) {
        checkApp(appId)
        if (activity !== undefined) {
          if (!ACTIVITY_PATTERN.test(activity)) throw new AppError(`"${activity}" is not a valid activity name.`, 'invalid')
          // `Main` means `.Main` in the app's own package; a dotted name is taken as written.
          const name = activity.includes('.') ? activity : `.${activity}`
          return judge(await run(['shell', 'am', 'start', '-W', '-n', quoteForDeviceShell(`${appId}/${name}`)], signal, 60_000), signal)
        }
        const result = await run(['shell', 'monkey', '-p', quoteForDeviceShell(appId), '-c', 'android.intent.category.LAUNCHER', '1'], signal, 60_000)
        if (/No activities found|monkey aborted/i.test(result.stdout + result.stderr)) return { ok: false, detail: `${appId} has no launcher activity. Name one to launch.` }
        return judge(result, signal)
      },
      async openUrl(url, signal) {
        if (!DEVICE_URL_PATTERN.test(url)) throw new AppError('That link is not valid.', 'invalid')
        return judge(await run(['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', quoteForDeviceShell(url)], signal, 30_000), signal)
      },
      async screenshot(signal) {
        const shot = await runToolBuffer(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], toolEnv(tools), signal, 30_000)
        if (!shot.ok || !isPng(shot.stdout)) return { ok: false, detail: signal.aborted ? 'Cancelled' : (tail(shot.stderr, 3) || 'The emulator did not return a picture.') }
        return { ok: true, png: shot.stdout }
      }
    }
  }

  return {
    kind: 'android',

    async list(): Promise<DeviceInfo[]> {
      const row = (reason: string): DeviceInfo[] => [{ kind: 'android', id: 'android:*', label: 'Android emulator', state: 'stopped', available: false, reason }]
      if (!supported) return row('Device targets are available on Linux and macOS.')
      const tools = findAndroidTools(options)
      if (!tools.emulator) return row(MISSING_EMULATOR)
      if (!tools.adb) return row(MISSING_ADB)
      const avds = await listAvds(tools)
      if (avds.length === 0) return row('There are no Android Virtual Devices yet. Create one in Android Studio’s Device Manager.')
      const { byAvd } = await scan(tools)
      return avds.map((avd) => ({ kind: 'android' as const, id: `android:${avd}`, label: avd, name: avd, state: byAvd.has(avd) ? ('running' as const) : ('stopped' as const), available: true }))
    },

    async acquire(target: DeviceTarget, context: DriverContext): Promise<DriverLease> {
      const android = target as AndroidTarget
      const { avd } = android
      if (!supported) throw new AppError('Android emulators are available on Linux and macOS.', 'config')
      if (!AVD_NAME.test(avd)) throw new AppError(`"${avd}" is not a valid Android Virtual Device name.`, 'invalid')
      const tools = findAndroidTools(options)
      if (!tools.emulator) throw new AppError(MISSING_EMULATOR, 'config')
      if (!tools.adb) throw new AppError(MISSING_ADB, 'config')

      const avds = await listAvds(tools)
      if (!avds.includes(avd)) {
        throw new AppError(
          `There is no Android Virtual Device named "${avd}". ${avds.length > 0 ? `This computer has: ${avds.join(', ')}.` : 'Create one in Android Studio’s Device Manager.'}`,
          'not-found'
        )
      }
      if (!android.headless && platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
        throw new AppError('A windowed emulator needs a screen, and this session has none (no DISPLAY or WAYLAND_DISPLAY). Use a headless emulator instead.', 'config')
      }

      const { byAvd, usedPorts } = await scan(tools, context.signal)
      let serial = byAvd.get(avd)
      let child: ChildProcess | undefined
      let exited: Promise<void> = Promise.resolve()
      let spawnError: Error | undefined
      let stderr = ''

      if (!serial) {
        let port = FIRST_PORT
        while (port <= LAST_PORT && usedPorts.has(port)) port += 2
        if (port > LAST_PORT) throw new AppError('Every emulator port adb knows is in use. Close an emulator and try again.', 'config')
        serial = `emulator-${port}`
        const args = ['-avd', avd, '-port', String(port), '-no-boot-anim', '-no-audio']
        if (android.headless) args.push('-no-window')
        if (android.coldBoot) args.push('-no-snapshot-load')
        const display: Record<string, string> = {}
        if (!android.headless) for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY'] as const) { const value = env[key]; if (value) display[key] = value }
        const started = spawn(tools.emulator, args, { env: toolEnv(tools, display), stdio: ['ignore', 'ignore', 'pipe'], detached: true })
        child = started
        exited = new Promise<void>((resolve) => {
          started.once('exit', () => resolve())
          // A binary that cannot be started emits `error` and possibly never `exit`.
          started.once('error', (error) => {
            spawnError = error
            resolve()
          })
        })
        started.stderr?.setEncoding('utf8')
        started.stderr?.on('data', (chunk: string) => (stderr = (stderr + chunk).slice(-STDERR_TAIL)))
        // Forgeloop keeps track of the emulator through adb and `release`; it must not keep the app's event loop alive.
        started.unref()
        ;(started.stderr as unknown as { unref?: () => void } | null)?.unref?.()
      }

      const deadlineMs = Math.min(android.bootTimeoutSec * 1000, options.bootTimeoutCapMs ?? Number.POSITIVE_INFINITY)
      const deadline = Date.now() + deadlineMs
      try {
        for (;;) {
          if (context.signal.aborted) throw new AppError('Cancelled', 'cancelled')
          if (spawnError) throw new AppError(`Could not start the Android emulator: ${spawnError.message}`, 'config')
          if (child && (child.exitCode !== null || child.signalCode !== null)) {
            const said = tail(stderr)
            throw new AppError(`The emulator for "${avd}" stopped while starting${said ? `:\n${said}` : '.'}`, 'config')
          }
          const left = deadline - Date.now()
          if (left <= 0) throw new AppError(`"${avd}" did not finish booting within ${Math.round(deadlineMs / 1000)}s. Raise the boot time limit on the step, or try a cold boot.`, 'timeout')
          if (await booted(tools, serial, context.signal, Math.min(left, 10_000))) break
          await sleep(Math.min(pollMs, Math.max(deadline - Date.now(), 0)), context.signal)
        }
      } catch (error) {
        if (child) await stop(tools, serial, child, exited)
        throw error
      }

      const leaseEnv: Record<string, string> = { ANDROID_SERIAL: serial }
      if (tools.sdk) {
        leaseEnv.ANDROID_HOME = tools.sdk
        leaseEnv.ANDROID_SDK_ROOT = tools.sdk
      }
      if (env.JAVA_HOME) leaseEnv.JAVA_HOME = env.JAVA_HOME
      const pathDirs = [...new Set([dirname(tools.adb), dirname(tools.emulator)])]
      const owned = child
      const ownedExit = exited
      const ownedSerial = serial

      return {
        device: { kind: 'android', id: `android:${avd}`, label: describeTarget(android), bootedByForgeloop: owned !== undefined },
        env: leaseEnv,
        pathDirs,
        actions: actionsFor(tools, ownedSerial),
        release: async () => {
          if (!owned) return { shutDown: false } // it was running before Forgeloop came; leave it as it was
          await stop(tools, ownedSerial, owned, ownedExit)
          return { shutDown: true }
        }
      }
    }
  }
}
