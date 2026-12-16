import type { Step, StepRun } from '@shared/domain'
import { errorMessage, isAbort } from '../errors'
import { Stop } from './common'
import type { Ctx } from './common'
import type { Fns, RunContext } from './context'

/** The line a loop can stop on: the scan found nothing and the quality gate passed. It is never part of a prompt. */
export const QUALITY_CLEAN_MARKER = 'QUALITY_CLEAN'

export function makeQuality(c: RunContext): Pick<Fns, 'produceQuality'> {
  const { host, factory } = c
  const cancelStop: Fns['cancelStop'] = (...args: Parameters<Fns['cancelStop']>) => c.fns.cancelStop(...args)

  /**
   * Scans the project folder with the local code quality server and keeps the report as the step's output (ADR-0137). The output is
   * text for a later step to read, never a command or a template. The server is never started here: when it is not ready the step fails
   * and says what to do, which is also what an unattended run does.
   */
  const produceQuality = async (_step: Step, stepRun: StepRun, ctx: Ctx): Promise<void> => {
    const projectPath = factory.context.projectPath
    if (!projectPath) throw new Stop('failed', 'A code quality step scans the project folder. Choose one in Setup → Project.')
    if (!host.quality) throw new Stop('failed', 'This build has no code quality server.')
    stepRun.output = ''
    let report: { text: string; clean: boolean }
    try {
      report = await host.quality.analyse({ projectPath })
    } catch (error) {
      if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
      throw new Stop('failed', errorMessage(error))
    }
    if (ctx.signal.aborted) throw cancelStop(ctx)
    stepRun.output = `${report.text}${report.clean ? `\n${QUALITY_CLEAN_MARKER}` : ''}`
  }

  return { produceQuality }
}
