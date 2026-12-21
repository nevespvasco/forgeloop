import type { AppPlatform, AppRunConfig, DeviceActionName, DeviceStepConfig, MobileTarget, Run, Step, StepRun, WebActionName, WebRunConfig, WebUse } from '@shared/domain'
import { appPlatformsOf, appRunOf, describeTarget } from '@shared/domain-helpers'
import { AppError, errorMessage, isAbort } from '../errors'
import { WebStartError, type WebHandle } from '../app-run/types'
import { runDeviceActions } from '../devices/device-step'
import type { DeviceHandle } from '../devices/types'
import type { EngineHost } from './engine'
import { DEFAULT_DEVICE_TEST_TIMEOUT_SEC, Stop } from './common'
import type { Ctx } from './common'
import type { Fns, RunContext } from './context'
import { parseBuildPlan } from '@shared/build-plan'

export function makeDevice(c: RunContext): Pick<Fns, 'produceDevice'> {
  const { run, host, factory, attended } = c
  const emit: Fns['emit'] = (...args: Parameters<Fns['emit']>) => c.fns.emit(...args)
  const cancelStop: Fns['cancelStop'] = (...args: Parameters<Fns['cancelStop']>) => c.fns.cancelStop(...args)

  /**
   * A "Run the app" step (a device step, ADR-0036 and ADR-0065): for each platform it has on (web, then Android, then iOS)
   * it gets the app running and does what the user switched on. Like a command it runs only after the approval; the project
   * files it needs are found before anything starts. One platform failing does not stop the others: the step fails at the
   * end with every reason.
   */
  const produceDevice = async (step: Step, stepRun: StepRun, ctx: Ctx): Promise<void> => {
    try {
      await runApp(step, stepRun, ctx)
    } catch (error) {
      // The app did not start or a check failed: inside a verified loop that is the round's failing verdict, not the end of the run (ADR-0121).
      if (error instanceof Stop && error.status === 'failed' && !error.asVerdict) throw new Stop('failed', error.message, true)
      throw error
    }
  }

  const runApp = async (step: Step, stepRun: StepRun, ctx: Ctx): Promise<void> => {
    const app = appRunOf(step) as AppRunConfig
    const platforms = appPlatformsOf(app)
    // A step with one platform reports exactly what it always did; with several, each action says which platform it ran on.
    const several = platforms.length > 1
    const timeoutSec = step.timeoutSec ?? DEFAULT_DEVICE_TEST_TIMEOUT_SEC
    stepRun.output = ''
    stepRun.exitCode = undefined
    stepRun.deviceActions = []
    stepRun.screenshots = []
    if (several) stepRun.devices = []

    let deltas: Promise<void> = Promise.resolve()
    const write = (text: string) => {
      stepRun.output += text
      deltas = deltas.then(() => emit({ type: 'step.delta', path: stepRun.path, text }))
      deltas.catch(() => undefined) // surfaced when awaited below
    }
    const saveShot = async (png: Uint8Array) => {
      if (!host.screenshots) return undefined
      const taken = (stepRun.screenshots ?? []).length + 1
      const name = `${stepRun.path.replace(/[^\w-]+/g, '_').replace(/^_+/, '') || 'step'}-${taken}.png`
      await host.screenshots.save(run.id, name, png)
      const ref = { name, bytes: png.length }
      stepRun.screenshots = [...(stepRun.screenshots ?? []), ref]
      return ref
    }
    const record = async (platform: AppPlatform, result: { action: DeviceActionName | WebActionName; ok: boolean; ms: number; detail?: string }) => {
      const full = { ...result, ...(several ? { platform } : {}) }
      stepRun.deviceActions = [...(stepRun.deviceActions ?? []), full]
      await emit({ type: 'device.action', path: stepRun.path, ...full })
    }
    const failures: string[] = []
    const heading = (title: string) => {
      if (several) write(`── ${title} ──\n`)
    }

    // Web: the dev server, then the address in the browser, then a picture of the page.
    const runWeb = async (config: WebRunConfig): Promise<void> => {
      heading('Web')
      const web = host.web as NonNullable<EngineHost['web']>
      const cwd = factory.context.projectPath as string
      // Nobody is there to stop a server a scheduled or CI run started, so it goes with the run.
      const keep = !attended && config.keep === 'until-stopped' ? 'run' : config.keep
      const line = async (action: DeviceActionName | WebActionName, label: string, ok: boolean, ms: number, detail?: string) => {
        const first = detail?.split('\n')[0]
        write(`${ok ? '✓' : '✗'} ${label} (${(ms / 1000).toFixed(1)}s)${first ? ` — ${first}` : ''}\n`)
        const rest = ok ? [] : (detail ?? '').split('\n').slice(1).filter(Boolean)
        if (rest.length > 0) write(rest.map((text) => `    ${text}\n`).join(''))
        await record('web', { action, ok, ms, ...(detail ? { detail } : {}) })
      }
      let handle: WebHandle
      try {
        handle = await web.start({ key: factory.projectId ?? cwd, cwd, config: { ...config, keep }, signal: ctx.signal })
      } catch (error) {
        if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
        const message = errorMessage(error)
        await line(error instanceof WebStartError ? error.phase : 'start-server', error instanceof WebStartError && error.phase === 'wait-ready' ? 'Wait for the server' : 'Start the server', false, 0, message)
        failures.push(`Web: ${message.split('\n')[0]}`)
        return
      }
      try {
        const info: WebUse = { url: handle.url, reused: handle.reused, keep: handle.keep, readyMs: handle.readyMs }
        stepRun.web = info
        await emit({ type: 'web.ready', path: stepRun.path, web: info })
        write(`web: ${handle.url} (${handle.reused ? 'already running' : `started in ${((handle.startMs + handle.readyMs) / 1000).toFixed(1)}s`}${handle.keep === 'until-stopped' ? ', stays up until you stop it' : ''})\n`)
        await line('start-server', 'Start the server', true, handle.startMs, handle.reused ? 'It was already running.' : undefined)
        await line('wait-ready', 'Wait for the server', true, handle.readyMs)
        if (config.open) {
          if (!attended || !web.open) await line('open-browser', 'Open in the browser', true, 0, 'Skipped: nobody is watching this run.')
          else {
            const started = Date.now()
            try {
              await web.open(handle.url)
              await line('open-browser', 'Open in the browser', true, Date.now() - started)
            } catch (error) {
              // Not being able to open a window does not make the app any less up.
              await line('open-browser', 'Open in the browser', false, Date.now() - started, errorMessage(error))
            }
          }
        }
        if (config.screenshot) {
          const started = Date.now()
          try {
            if (!web.capture) throw new Error('This build cannot take a screenshot of a page.')
            const png = await web.capture(handle.url, (config.screenshotDelaySec ?? 0) * 1000, ctx.signal)
            if (ctx.signal.aborted) throw cancelStop(ctx)
            const saved = png ? await saveShot(png) : undefined
            if (!saved) throw new Error(png ? 'This build cannot keep screenshots.' : 'This build cannot take a screenshot of a page.')
            await line('screenshot', 'Screenshot', true, Date.now() - started, `Saved ${saved.name}`)
            // The pages the plan says the change touches (ADR-0168): paths on this same address, checked when the plan was read.
            for (const route of parseBuildPlan(c.outputs.get('plan') ?? '').routes) {
              const at = Date.now()
              const page = new URL(route, handle.url)
              if (page.origin !== new URL(handle.url).origin) continue
              const more = await web.capture(page.toString(), (config.screenshotDelaySec ?? 0) * 1000, ctx.signal).catch(() => undefined)
              if (ctx.signal.aborted) throw cancelStop(ctx)
              const kept = more ? await saveShot(more) : undefined
              await line('screenshot', `Screenshot of ${route}`, !!kept, Date.now() - at, kept ? `Saved ${kept.name}` : 'The page could not be captured.')
            }
          } catch (error) {
            if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
            await line('screenshot', 'Screenshot', false, Date.now() - started, errorMessage(error))
            failures.push(`Web: screenshot failed: ${errorMessage(error).split('\n')[0]}`)
          }
        }
      } finally {
        await handle.release().catch(() => undefined)
      }
    }

    // Android and iOS: the emulator or simulator, then the actions switched on (ADR-0036).
    const runMobile = async (platform: 'android' | 'ios', mobileConfig: DeviceStepConfig): Promise<void> => {
      const config: DeviceStepConfig = { ...mobileConfig, platform }
      const target = config.target as MobileTarget
      heading(platform === 'ios' ? 'iOS' : 'Android')
      let paths
      try {
        if (!host.workspace) throw new AppError('This host cannot find project files for a device step.', 'invalid')
        paths = await host.workspace.resolveDevicePaths(config, factory.context.projectPath)
      } catch (error) {
        if (several) {
          failures.push(errorMessage(error))
          return
        }
        throw new Stop('failed', errorMessage(error))
      }

      let device: DeviceHandle
      try {
        device = await (host.devices as NonNullable<EngineHost['devices']>).acquire(target, ctx.signal)
      } catch (error) {
        if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
        const message = `Could not prepare ${describeTarget(target)}: ${errorMessage(error)}`
        if (several) {
          failures.push(message)
          return
        }
        throw new Stop('failed', message)
      }
      stepRun.device ??= device.device
      if (several) stepRun.devices = [...(stepRun.devices ?? []), device.device]
      await emit({ type: 'device.ready', path: stepRun.path, device: device.device })
      write(`device: ${device.device.label} (${device.device.reused ? 'already prepared by an earlier step' : device.device.bootedByForgeloop ? `started in ${(device.device.bootMs / 1000).toFixed(1)}s` : 'was already running'})\n`)

      const cwd = factory.context.projectPath
      let outcome
      try {
        outcome = await runDeviceActions({
          config,
          device,
          paths,
          signal: ctx.signal,
          allowFailure: step.allowFailure === true,
          testTimeoutSec: timeoutSec,
          runTests: (display, argv, onData) =>
            host.runCommand(display, { cwd: cwd as string, timeoutMs: timeoutSec * 1000, signal: ctx.signal, onData, argv, extraEnv: device.env, extraPath: device.pathDirs }),
          saveScreenshot: saveShot,
          record: (result) => record(platform, result),
          write
        })
      } catch (error) {
        if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
        if (several) {
          failures.push(errorMessage(error))
          return
        }
        throw new Stop('failed', errorMessage(error))
      } finally {
        await device.release().catch(() => undefined)
      }
      await deltas
      if (ctx.signal.aborted) throw cancelStop(ctx)

      if (outcome.exitCode !== undefined) {
        stepRun.exitCode = outcome.exitCode
        write(`exit code: ${outcome.exitCode ?? 'none (terminated)'}\n`)
        await deltas
      }
      if (outcome.failure) failures.push(outcome.failure)
    }

    if (app.web) await runWeb(app.web)
    if (app.android) await runMobile('android', app.android)
    if (app.ios) await runMobile('ios', app.ios)
    await deltas
    if (ctx.signal.aborted) throw cancelStop(ctx)
    if (failures.length > 0) throw new Stop('failed', failures.join('\n'))
  }

  return { produceDevice }
}
