import type { AppPlatform, AppRunConfig, AppRunStatus, DeviceStepConfig } from '@shared/domain'
import { appPlatformsOf, appRunIssues, splitCommandLine, webConfigIssues } from '@shared/domain-helpers'
import { AppError, isAbort } from '../errors'
import { checkDeviceStep, runDeviceActions } from '../devices/device-step'
import { resolveDevicePaths } from '../devices/device-paths'
import type { DeviceProvider } from '../devices/types'
import { startProcess, type StartedProcess } from '../exec'
import { missingDependencies, notFoundHint } from './dependencies'
import { isAnswering, requireLoopbackUrl, waitForReady } from './web'
import { WebStartError, type AppOwner, type AppRunProvider, type WebHandle, type WebStartInput } from './types'

export interface AppRunManagerOptions {
  /** Where emulators and simulators come from. Without it Android and iOS cannot be started on demand. */
  devices?: DeviceProvider
  /** Called at every change of state, so the UI can show it without asking. */
  publish?: (status: AppRunStatus) => void
  /** Pause between the tries that wait for a server to answer (tests shorten it). */
  readyIntervalMs?: number
}

interface WebEntry {
  projectId: string
  cwd: string
  command: string
  url: string
  keep: WebStartInput['config']['keep']
  owner: AppOwner
  process: StartedProcess
  startedAt: number
  ready: Promise<void>
  /** Set before an intentional stop, so the exit watcher does not report it as a crash. */
  stopping: boolean
}

interface MobileEntry {
  projectId: string
  platform: 'android' | 'ios'
  runKey: string
  label: string
}

const MAX_LOG_CHARS = 100 * 1024
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`
const statusKey = (projectId: string, platform: AppPlatform) => `${projectId}:${platform}`

/**
 * Keeps track of the apps Forgeloop started and still has running (ADR-0065): one dev server per project, and the
 * emulators and simulators a project's "Run app" started. A "Run the app" step starts the web part through here too, so a
 * server a step left running can be opened and stopped from the project, and the next step does not start a second one.
 *
 * Everything started here is ended by `stop`, `releaseRun` (a run's own servers) or `stopAll` (the app quitting).
 */
export class AppRunManager implements AppRunProvider {
  private readonly webs = new Map<string, WebEntry>()
  private readonly mobiles = new Map<string, MobileEntry>()
  private readonly statuses = new Map<string, AppRunStatus>()
  private readonly logs = new Map<string, string>()
  private readonly starting = new Map<string, AbortController>()

  constructor(private readonly options: AppRunManagerOptions = {}) {}

  /** Where each app stands now (including the ones that stopped or failed since they were last started). */
  status(): AppRunStatus[] {
    return [...this.statuses.values()]
  }

  /** What the app printed, per platform, newest last. Empty when nothing was started. */
  output(projectId: string): string {
    const parts: string[] = []
    for (const platform of ['web', 'android', 'ios'] as const) {
      const key = statusKey(projectId, platform)
      const text = platform === 'web' ? (this.webs.get(projectId)?.process.output() ?? this.logs.get(key) ?? '') : (this.logs.get(key) ?? '')
      if (text.trim()) parts.push(`# ${platform}\n${text.trimEnd()}`)
    }
    return parts.join('\n\n')
  }

  /** The address a project's server answers on, if one is running. Used to open it; the UI never supplies an address. */
  runningUrl(projectId: string): string | undefined {
    const entry = this.webs.get(projectId)
    return entry?.process.running && this.statuses.get(statusKey(projectId, 'web'))?.state === 'ready' ? entry.url : undefined
  }

  private setStatus(status: Omit<AppRunStatus, 'startedAt'> & { startedAt?: number }): AppRunStatus {
    const previous = this.statuses.get(statusKey(status.projectId, status.platform))
    const full: AppRunStatus = { ...status, startedAt: status.startedAt ?? previous?.startedAt ?? Date.now() }
    this.statuses.set(statusKey(status.projectId, status.platform), full)
    try {
      this.options.publish?.(full)
    } catch {
      /* a failing listener must not break a start or a stop */
    }
    return full
  }

  private keepLog(key: string, text: string): void {
    this.logs.set(key, text.length > MAX_LOG_CHARS ? text.slice(-MAX_LOG_CHARS) : text)
  }

  /* ----------------------------------- web ----------------------------------- */

  /**
   * Starts a project's dev server and waits until it answers, or finds it already answering. One server per project: the
   * same command and address is reused, a different one replaces it. An address that already answers when nothing of ours
   * is running there belongs to the user (their own server): it is reused and never stopped.
   */
  async startWeb(input: WebStartInput): Promise<WebHandle> {
    const { projectId, cwd, config, owner, signal } = input
    const first = Object.values(webConfigIssues(config))[0]
    if (first) throw new AppError(first, 'invalid')
    const url = requireLoopbackUrl(config.url)
    const command = config.command.trim()
    const keep = config.keep

    const refuseReuse = config.refuseReuse === true
    const existing = this.webs.get(projectId)
    // A check that must see this run's own code (`refuseReuse`, ADR-0118) takes a server only if this run started it, from this folder.
    // Another run's server, or one the user kept, is neither used nor replaced: stopping it would break whoever is using it.
    const ours = owner.kind === 'run' && existing?.owner.kind === 'run' && existing.owner.runId === owner.runId && existing.cwd === cwd
    if (refuseReuse && existing?.process.running && !ours) throw this.addressInUse(existing.url, 'a server Forgeloop started for another run or for the user is still running there')
    if (existing && existing.process.running && existing.command === command && existing.url === url) {
      // The same server is already up (or coming up): take it, and make it outlive the run if this step asks for that.
      if (keep === 'until-stopped') {
        existing.keep = keep
        existing.owner = { kind: 'user' }
      }
      await existing.ready
      return { url, reused: true, startMs: 0, readyMs: 0, keep: existing.keep, release: async () => undefined }
    }
    if (existing) await this.stopWeb(projectId)

    if (await isAnswering(url, signal)) {
      if (refuseReuse) throw this.addressInUse(url, 'something Forgeloop did not start answers there')
      return { url, reused: true, startMs: 0, readyMs: 0, keep, release: async () => undefined }
    }

    const words = splitCommandLine(command)
    if (!words) throw new WebStartError('The command could not be read. Close the quotes in it.', 'start-server', 'invalid')
    const [file = '', ...args] = words
    const notInstalled = await missingDependencies(cwd, file)
    if (notInstalled) {
      this.setStatus({ projectId, platform: 'web', url, state: 'failed', startedBy: owner.kind, ...(owner.kind === 'run' ? { runId: owner.runId } : {}), startedAt: Date.now(), detail: notInstalled })
      throw new WebStartError(notInstalled, 'start-server')
    }
    const started = Date.now()
    let process: StartedProcess
    try {
      process = await startProcess({ file, args }, { cwd })
    } catch (error) {
      throw new WebStartError(`Could not start "${file}": ${error instanceof Error ? error.message : String(error)}`, 'start-server')
    }
    const startMs = Date.now() - started
    const entryOwner: AppOwner = keep === 'until-stopped' ? { kind: 'user' } : owner
    const entry: WebEntry = {
      projectId,
      cwd,
      command,
      url,
      keep,
      owner: entryOwner,
      process,
      startedAt: started,
      stopping: false,
      ready: Promise.resolve()
    }
    this.webs.set(projectId, entry)
    const base = { projectId, platform: 'web' as const, url, startedBy: entryOwner.kind, ...(entryOwner.kind === 'run' ? { runId: entryOwner.runId } : {}), startedAt: started }
    this.setStatus({ ...base, state: 'starting' })
    entry.ready = waitForReady(url, {
      timeoutMs: config.readyTimeoutSec * 1000,
      signal,
      process,
      ...(this.options.readyIntervalMs ? { intervalMs: this.options.readyIntervalMs } : {})
    })
    entry.ready.catch(() => undefined) // awaited below; a second waiter must not trigger an unhandled rejection

    try {
      await entry.ready
    } catch (error) {
      let detail = error instanceof Error ? error.message : String(error)
      entry.stopping = true
      await process.stop()
      if (!isAbort(error)) {
        const hint = await notFoundHint(cwd, (await process.exited).code, process.output())
        if (hint) detail = `${hint}\n${detail}`
      }
      this.keepLog(statusKey(projectId, 'web'), process.output())
      if (this.webs.get(projectId) === entry) this.webs.delete(projectId)
      this.setStatus({ ...base, state: isAbort(error) ? 'stopped' : 'failed', detail })
      if (isAbort(error) || signal.aborted) throw new AppError('Cancelled', 'cancelled')
      throw new WebStartError(detail, 'wait-ready', error instanceof AppError ? error.code : 'config')
    }
    const readyMs = Date.now() - started - startMs
    this.setStatus({ ...base, state: 'ready' })
    void process.exited.then((result) => {
      if (entry.stopping || this.webs.get(projectId) !== entry) return
      this.webs.delete(projectId)
      this.keepLog(statusKey(projectId, 'web'), process.output())
      this.setStatus({
        projectId,
        platform: 'web',
        url,
        state: 'failed',
        startedBy: entry.owner.kind,
        ...(entry.owner.kind === 'run' ? { runId: entry.owner.runId } : {}),
        detail: `The dev server stopped${result.code === null ? '' : ` (exit code ${result.code})`}.`
      })
    })
    return {
      url,
      reused: false,
      startMs,
      readyMs,
      keep,
      release: async () => {
        if (keep === 'step') await this.stopEntry(entry)
      }
    }
  }

  /** A start that was refused because the address is taken. Nothing was started, and what answers there is left running. */
  private addressInUse(url: string, why: string): WebStartError {
    return new WebStartError(`Port in use: ${why} at ${url}, and this check needs the app from this task's own folder. Forgeloop did not stop it. Stop it or give the project another port.`, 'start-server', 'config')
  }

  private async stopEntry(entry: WebEntry): Promise<void> {
    if (entry.stopping && !entry.process.running) return
    entry.stopping = true
    await entry.process.stop()
    this.keepLog(statusKey(entry.projectId, 'web'), entry.process.output())
    if (this.webs.get(entry.projectId) === entry) this.webs.delete(entry.projectId)
    this.setStatus({ projectId: entry.projectId, platform: 'web', url: entry.url, state: 'stopped', startedBy: entry.owner.kind, ...(entry.owner.kind === 'run' ? { runId: entry.owner.runId } : {}) })
  }

  private async stopWeb(projectId: string): Promise<void> {
    const entry = this.webs.get(projectId)
    if (entry) await this.stopEntry(entry)
  }

  /** The end of a run: stops the servers it owned. Servers the user keeps (`until-stopped`) stay. */
  async releaseRun(runId: string): Promise<void> {
    const mine = [...this.webs.values()].filter((entry) => entry.owner.kind === 'run' && entry.owner.runId === runId)
    await Promise.all(mine.map((entry) => this.stopEntry(entry)))
  }

  /* ---------------------------------- mobile ---------------------------------- */

  private async startMobile(projectId: string, platform: 'android' | 'ios', config: DeviceStepConfig, cwd: string, signal: AbortSignal): Promise<void> {
    const devices = this.options.devices
    const key = statusKey(projectId, platform)
    const base = { projectId, platform, startedBy: 'user' as const }
    if (this.mobiles.has(key)) return
    if (!devices) throw new AppError('This build cannot run emulators or simulators.', 'config')
    const problem = checkDeviceStep('Run app', { ...config, platform })
    if (problem) throw new AppError(problem, 'config')
    // On demand there is no step to end, so the device is held until the user stops it, whatever `keep` says.
    const run: DeviceStepConfig = { ...config, platform, target: { ...(config.target as NonNullable<DeviceStepConfig['target']>), keep: 'run' }, test: undefined, screenshot: false }
    const runKey = `app:${projectId}:${platform}`
    this.setStatus({ ...base, state: 'starting' })
    let log = ''
    const write = (text: string) => {
      log += text
      this.keepLog(key, log)
    }
    try {
      const paths = await resolveDevicePaths(run, cwd)
      const device = await devices.acquire(run.target as NonNullable<DeviceStepConfig['target']>, { runId: runKey, signal })
      write(`device: ${device.device.label} (${device.device.reused ? 'already prepared' : device.device.bootedByForgeloop ? `started in ${seconds(device.device.bootMs)}` : 'was already running'})\n`)
      const outcome = await runDeviceActions({
        config: run,
        device,
        paths,
        signal,
        allowFailure: false,
        testTimeoutSec: 0,
        runTests: async () => {
          throw new AppError('Tests do not run from Run app.', 'invalid')
        },
        saveScreenshot: async () => undefined,
        record: async () => undefined,
        write
      })
      if (outcome.failure) throw new AppError(outcome.failure, 'config')
      this.mobiles.set(key, { projectId, platform, runKey, label: device.device.label })
      this.setStatus({ ...base, state: 'ready', detail: device.device.label })
    } catch (error) {
      await devices.releaseRun(runKey).catch(() => undefined)
      const detail = error instanceof Error ? error.message : String(error)
      this.setStatus({ ...base, state: isAbort(error) || signal.aborted ? 'stopped' : 'failed', detail })
      write(`${detail}\n`)
    }
  }

  private async stopMobile(projectId: string, platform: 'android' | 'ios'): Promise<void> {
    const key = statusKey(projectId, platform)
    const entry = this.mobiles.get(key)
    if (!entry) return
    this.mobiles.delete(key)
    await this.options.devices?.releaseRun(entry.runKey).catch(() => undefined)
    this.setStatus({ projectId, platform, state: 'stopped', startedBy: 'user' })
  }

  /* ------------------------------ on demand (a project) ------------------------------ */

  /**
   * Runs every platform a project's configuration has on, until the user stops them. One platform failing does not stop
   * the others; each one's state is in the statuses. Cancelled by `stop` while it is still starting.
   */
  async start(projectId: string, cwd: string, config: AppRunConfig): Promise<AppRunStatus[]> {
    const first = Object.values(appRunIssues(config))[0]
    if (first) throw new AppError(first, 'invalid')
    this.starting.get(projectId)?.abort()
    const controller = new AbortController()
    this.starting.set(projectId, controller)
    const { signal } = controller
    try {
      await Promise.all(
        appPlatformsOf(config).map(async (platform) => {
          try {
            if (platform === 'web') {
              const web = config.web as NonNullable<AppRunConfig['web']>
              await this.startWeb({ projectId, cwd, config: { ...web, keep: 'until-stopped' }, owner: { kind: 'user' }, signal })
            } else await this.startMobile(projectId, platform, config[platform] as DeviceStepConfig, cwd, signal)
          } catch (error) {
            // A start that got as far as running something has published its own failure; saying it again costs nothing
            // and covers the ones that failed before (an address outside this computer, no device support in this build).
            if (!isAbort(error)) this.setStatus({ projectId, platform, state: 'failed', startedBy: 'user', detail: error instanceof Error ? error.message : String(error) })
          }
        })
      )
    } finally {
      if (this.starting.get(projectId) === controller) this.starting.delete(projectId)
    }
    return this.status().filter((status) => status.projectId === projectId)
  }

  /** Stops everything a project has running or starting. */
  async stop(projectId: string): Promise<void> {
    this.starting.get(projectId)?.abort()
    await this.stopWeb(projectId)
    await Promise.all((['android', 'ios'] as const).map((platform) => this.stopMobile(projectId, platform)))
  }

  /** Stops a project's apps and forgets what was recorded about them (the project was deleted or archived). */
  async forget(projectId: string): Promise<void> {
    await this.stop(projectId)
    for (const platform of ['web', 'android', 'ios'] as const) {
      this.statuses.delete(statusKey(projectId, platform))
      this.logs.delete(statusKey(projectId, platform))
    }
  }

  /** The app is quitting (or starting over): everything goes. */
  async stopAll(): Promise<void> {
    const ids = new Set([...this.webs.keys(), ...[...this.mobiles.values()].map((entry) => entry.projectId), ...this.starting.keys()])
    await Promise.all([...ids].map((id) => this.stop(id)))
  }
}
