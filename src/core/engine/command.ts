import type { Step, StepRun } from '@shared/domain'
import { describeTarget } from '@shared/domain-helpers'
import { errorMessage, isAbort } from '../errors'
import type { DeviceHandle } from '../devices/types'
import type { CommandResult } from '../exec'
import { DEFAULT_COMMAND_TIMEOUT_SEC, Stop } from './common'
import type { Ctx } from './common'
import type { Fns, RunContext } from './context'

export function makeCommand(c: RunContext): Pick<Fns, 'produceCommand'> {
  const { run, host, factory } = c
  const emit: Fns['emit'] = (...args: Parameters<Fns['emit']>) => c.fns.emit(...args)
  const cancelStop: Fns['cancelStop'] = (...args: Parameters<Fns['cancelStop']>) => c.fns.cancelStop(...args)

  /** One shell command in the project folder. Output is `<captured output>\nexit code: N`. */
  /** `argv`: a `changedSpecs` step (ADR-0156) runs this program with these arguments, never a shell; `command` is then only what is shown. */
  const produceCommand = async (step: Step, stepRun: StepRun, command: string, ctx: Ctx, argv?: { file: string; args: string[] }): Promise<void> => {
    const cwd = factory.context.projectPath
    if (!cwd) throw new Stop('failed', 'This command step needs a project folder. Choose one in Setup → Project.')
    const timeoutSec = step.timeoutSec ?? DEFAULT_COMMAND_TIMEOUT_SEC
    stepRun.output = ''
    stepRun.exitCode = undefined

    let streamed = ''
    let deltas: Promise<void> = Promise.resolve()
    const queue = (text: string) => {
      deltas = deltas.then(() => emit({ type: 'step.delta', path: stepRun.path, text }))
      deltas.catch(() => undefined) // surfaced when awaited below
    }

    // The device is prepared after the approval gate, so nothing boots before a human said yes. A device that fails to
    // start fails the step even with `allowFailure`: that flag is about the command's exit code, not about the setup.
    let device: DeviceHandle | undefined
    if (step.target) {
      if (!host.devices) throw new Stop('failed', `This build cannot run steps on ${describeTarget(step.target)}.`)
      try {
        device = await host.devices.acquire(step.target, ctx.signal)
      } catch (error) {
        if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
        throw new Stop('failed', `Could not prepare ${describeTarget(step.target)}: ${errorMessage(error)}`)
      }
      stepRun.device = device.device
      await emit({ type: 'device.ready', path: stepRun.path, device: device.device })
    }

    let result: CommandResult
    try {
      result = await host.runCommand(command, {
        cwd,
        timeoutMs: timeoutSec * 1000,
        signal: ctx.signal,
        onData: (text) => {
          streamed += text
          stepRun.output = streamed
          queue(text)
        },
        ...(device ? { extraEnv: device.env, extraPath: device.pathDirs, ...(device.wrap ? { wrap: device.wrap } : {}) } : {}),
        ...(argv ? { argv } : {})
      })
    } catch (error) {
      if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
      throw new Stop('failed', errorMessage(error))
    } finally {
      await device?.release().catch(() => undefined)
    }
    await deltas
    if (ctx.signal.aborted) {
      stepRun.output = result.output
      throw cancelStop(ctx)
    }

    const exitLine = result.timedOut ? `timed out after ${timeoutSec}s` : `exit code: ${result.exitCode ?? 'none (terminated)'}`
    const deviceLine = device ? `device: ${device.device.label}\n` : ''
    const text = `${result.output}${result.output && !result.output.endsWith('\n') ? '\n' : ''}${deviceLine}${exitLine}`
    if (text.startsWith(streamed) && text.length > streamed.length) await emit({ type: 'step.delta', path: stepRun.path, text: text.slice(streamed.length) })
    stepRun.output = text
    stepRun.exitCode = result.exitCode
    if (!step.allowFailure && (result.timedOut || result.exitCode !== 0))
      throw new Stop('failed', result.timedOut ? `Command timed out after ${timeoutSec}s` : `Command exited with code ${result.exitCode ?? 'none (terminated)'}`)
  }

  return { produceCommand }
}
