import type { PullRequestOutcome, PullRequestPlan, Step, StepRun } from '@shared/domain'
import { renderTemplate } from '@shared/template'
import { stepOutputVariables } from '@shared/slices'
import { splitTitleAndBody } from '@shared/workspace-helpers'
import { errorMessage, isAbort } from '../errors'
import type { EngineHost, ResolvedProvider } from './engine'
import { Stop, mentionsText } from './common'
import type { Ctx } from './common'
import type { Fns, RunContext } from './context'

export function makePullRequest(c: RunContext): Pick<Fns, 'producePullRequest' | 'openPullRequest'> {
  const { run, host, factory, outputs } = c
  const filesBlock: Fns['filesBlock'] = (...args: Parameters<Fns['filesBlock']>) => c.fns.filesBlock(...args)
  const vaultBlock: Fns['vaultBlock'] = (...args: Parameters<Fns['vaultBlock']>) => c.fns.vaultBlock(...args)
  const memoryBlock: Fns['memoryBlock'] = (...args: Parameters<Fns['memoryBlock']>) => c.fns.memoryBlock(...args)
  const diffBlock: Fns['diffBlock'] = (...args: Parameters<Fns['diffBlock']>) => c.fns.diffBlock(...args)
  const itemBlock: Fns['itemBlock'] = (...args: Parameters<Fns['itemBlock']>) => c.fns.itemBlock(...args)
  const emit: Fns['emit'] = (...args: Parameters<Fns['emit']>) => c.fns.emit(...args)
  const cancelStop: Fns['cancelStop'] = (...args: Parameters<Fns['cancelStop']>) => c.fns.cancelStop(...args)
  const produceText: Fns['produceText'] = (...args: Parameters<Fns['produceText']>) => c.fns.produceText(...args)

  /**
   * A pull-request step, up to the approval: the text (rendered from templates, or written by the model), then the plan
   * core works out from it. The output is what the user is asked to approve; nothing has been written yet.
   */
  const producePullRequest = async (
    step: Step, stepRun: StepRun, resolved: ResolvedProvider | undefined, system: string, previous: string, iteration: number | undefined, ctx: Ctx
  ): Promise<void> => {
    let title: string
    let body: string
    if (resolved) {
      await produceText(stepRun, resolved, system, ctx)
      ;({ title, body } = splitTitleAndBody(stepRun.output))
    } else {
      const titleTemplate = step.pullRequest?.title?.trim() ?? ''
      const bodyTemplate = step.pullRequest?.body ?? '{{previous}}'
      const scan = `${titleTemplate}\n${bodyTemplate}`
      const vars: Record<string, string> = {
        input: run.input,
        files: mentionsText(scan, 'files') ? await filesBlock() : '',
        vault: mentionsText(scan, 'vault') ? await vaultBlock() : '',
        memory: mentionsText(scan, 'memory') ? await memoryBlock() : '',
        diff: mentionsText(scan, 'diff') ? await diffBlock() : '',
        item: mentionsText(scan, 'item') ? await itemBlock() : '',
        previous,
        iteration: String(iteration ?? 1),
        feedback: '',
        rejected: ''
      }
      Object.assign(vars, stepOutputVariables(outputs, (name) => mentionsText(scan, name)))
      title = titleTemplate ? renderTemplate(titleTemplate, vars).text : (run.origin?.title ?? factory.name)
      body = renderTemplate(bodyTemplate, vars).text
      stepRun.prompt = `${title}\n\n${body}`
    }
    let plan: PullRequestPlan
    try {
      plan = await (host.pullRequests as NonNullable<EngineHost['pullRequests']>).prepare({ run, step, title, body })
    } catch (error) {
      if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
      throw new Stop('failed', errorMessage(error))
    }
    stepRun.pullRequest = { plan }
    const shown = `${plan.title}\n\n${plan.body}`
    if (!resolved) await emit({ type: 'step.delta', path: stepRun.path, text: shown })
    stepRun.output = shown
  }

  /** After the approval: commit, push and open the pull request exactly as planned, recording each part. */
  const openPullRequest = async (step: Step, stepRun: StepRun, ctx: Ctx): Promise<void> => {
    const plan = stepRun.pullRequest?.plan
    if (!plan) throw new Stop('failed', 'The pull request was approved without a plan.')
    let outcome: PullRequestOutcome
    try {
      outcome = await (host.pullRequests as NonNullable<EngineHost['pullRequests']>).open({ run, step, plan, signal: ctx.signal })
    } catch (error) {
      if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
      throw new Stop('failed', errorMessage(error))
    }
    stepRun.pullRequest = { plan, result: outcome.result }
    if (outcome.commit) await emit({ type: 'git.committed', ...outcome.commit })
    await emit({ type: 'git.pushed', ...outcome.push })
    await emit({
      type: 'pr.opened', repo: plan.repo, number: outcome.result.number, url: outcome.result.url,
      head: plan.head, base: plan.base, draft: plan.draft, existing: outcome.result.existing, path: stepRun.path
    })
    if (outcome.followed)
      await emit({
        type: 'ci.watch.added', repo: plan.repo, number: outcome.result.number, autoFix: outcome.followed.autoFix,
        ...(outcome.followed.factoryId ? { factoryId: outcome.followed.factoryId } : {}), path: stepRun.path
      })
    stepRun.output = outcome.result.url
  }

  return { producePullRequest, openPullRequest }
}
