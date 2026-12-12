import type { Step, StepRun } from '@shared/domain'
import { errorMessage } from '../errors'
import { supervisedPolicy } from '@shared/autonomy-helpers'
import { effectiveLimits, forEachGateText, joinItemOutputs, parseItemList } from '@shared/for-each'
import { decide, describeRequest, type PolicyRequest } from '../policy/decide'
import { Stop, ZERO, addUsage } from './common'
import type { Ctx } from './common'
import type { Fns, RunContext } from './context'

export function makeForEach(c: RunContext): Pick<Fns, 'runForEach'> {
  const { run, host, factory, outputs, policy, attended, allowAlways } = c
  const outputsOf: Fns['outputsOf'] = (...args: Parameters<Fns['outputsOf']>) => c.fns.outputsOf(...args)
  const emit: Fns['emit'] = (...args: Parameters<Fns['emit']>) => c.fns.emit(...args)
  const checkAbort: Fns['checkAbort'] = (...args: Parameters<Fns['checkAbort']>) => c.fns.checkAbort(...args)
  const checkBudget: Fns['checkBudget'] = (...args: Parameters<Fns['checkBudget']>) => c.fns.checkBudget(...args)
  const upsert: Fns['upsert'] = (...args: Parameters<Fns['upsert']>) => c.fns.upsert(...args)
  const awaitDecision: Fns['awaitDecision'] = (...args: Parameters<Fns['awaitDecision']>) => c.fns.awaitDecision(...args)
  const skip: Fns['skip'] = (...args: Parameters<Fns['skip']>) => c.fns.skip(...args)
  const skipIfNeeded: Fns['skipIfNeeded'] = (...args: Parameters<Fns['skipIfNeeded']>) => c.fns.skipIfNeeded(...args)
  const runLeaf: Fns['runLeaf'] = (...args: Parameters<Fns['runLeaf']>) => c.fns.runLeaf(...args)

  /**
   * For each item (ADR-0072). Reads a list from an earlier output and runs the body once per item, `concurrency` copies at
   * a time. Copies use the loop's `path#i/` prefix, so the UI groups them like passes. Each copy has its own outputs scope,
   * and the item reaches prompts only as `{{each}}`, a value rendered once. Before anything starts, the autonomy policy is
   * asked (a person by default), with the items listed. Nested containers, pull requests and devices are not allowed inside.
   */
  const runForEach = async (step: Step, path: string, ctx: Ctx, previous: string): Promise<string> => {
    const eachRun: StepRun = { path, stepId: step.id, title: step.title, kind: 'for-each', status: 'running', output: '', startedAt: Date.now() }
    upsert(eachRun)
    await emit({ type: 'step.started', step: { ...eachRun } })
    const finish = async (status: StepRun['status'], error?: string): Promise<void> => {
      eachRun.status = status
      if (error) eachRun.error = error
      eachRun.finishedAt = Date.now()
      await emit({ type: 'step.finished', step: { ...eachRun } })
    }

    if (!run.forEach?.enabled) {
      const message = `"${step.title}" runs steps for each item, which is switched off for this factory. Turn it on in the factory settings or in Settings → General.`
      await finish('failed', message)
      throw new Stop('failed', message)
    }
    const limits = effectiveLimits(step.forEach, { forEach: { enabled: true, maxItems: run.forEach.maxItems, maxConcurrency: run.forEach.maxConcurrency } })
    const source = step.forEach?.source ?? 'previous'
    const sourceText = source === 'previous' ? previous : outputsOf(ctx).get(source)
    if (sourceText === undefined) {
      const message = `"${step.title}" reads its list from step "${source}", which has no output.`
      await finish('failed', message)
      throw new Stop('failed', message)
    }
    const { items, dropped } = parseItemList(sourceText, limits.maxItems)
    const counts = { total: items.length, done: 0, failed: 0, dropped }
    eachRun.forEach = { ...counts }
    if (items.length === 0) {
      eachRun.skipReason = 'The list was empty, so nothing ran.'
      await finish('skipped')
      return previous
    }

    // How many copies may start is a policy question: `supervised` (the default) asks a person, with the list in front of them.
    const request: PolicyRequest = { kind: 'for-each', count: items.length, concurrency: limits.concurrency }
    const d = decide(request, { policy: policy ?? supervisedPolicy(), attended, allowEdits: true, allowAlways, paused: host.autonomy?.paused() === true })
    if (d.verdict !== 'inherit') await emit({ type: 'policy.decision', path, request: describeRequest(request), verdict: d.verdict, ruleId: d.ruleId })
    if (d.verdict === 'deny') {
      const message = `Stopped by the autonomy policy (${d.ruleId}) at "${step.title}"`
      await finish('failed', message)
      throw new Stop('failed', message)
    }
    if (d.verdict === 'ask') {
      eachRun.prompt = forEachGateText(items, limits.concurrency, dropped)
      const decision = await awaitDecision(eachRun, 'before', ctx)
      if (decision.action !== 'approve') {
        const why = decision.action === 'reject' ? decision.reason : undefined
        const reason = why ? `: ${why}` : ''
        await emit({ type: 'approval.resolved', path, action: 'reject', edited: false, ...(why ? { reason: why } : {}) })
        await finish('cancelled', `Rejected at before gate${reason}`)
        throw new Stop('cancelled', `Rejected at "${step.title}"${reason}`)
      }
      await emit({ type: 'approval.resolved', path, action: 'approve', edited: false })
    }

    const body = step.steps ?? []
    const stopOnFail = (step.forEach?.onItemFail ?? 'continue') === 'stop'
    const controller = new AbortController()
    const group = { siblingStopped: false }
    const onParentAbort = () => controller.abort()
    if (ctx.signal.aborted) controller.abort()
    else ctx.signal.addEventListener('abort', onParentAbort, { once: true })

    const results: { item: string; output: string; failed: boolean }[] = items.map((item) => ({ item, output: '', failed: false }))
    let stopError: unknown
    let next = 0
    const capUsd = step.forEach?.perItemMaxUsd

    const runItem = async (index: number): Promise<void> => {
      const i = index + 1
      const prefix = `${path}#${i}/`
      const item = items[index] as string
      const itemCtx: Ctx = {
        signal: controller.signal,
        ...(stopOnFail ? { group } : {}),
        ...(ctx.escalate ? { escalate: true } : {}),
        each: { text: item, index: i, total: items.length },
        scope: new Map()
      }
      let itemPrevious = previous
      const spent = (): number => run.stepRuns.filter((r) => r.path.startsWith(prefix)).reduce((sum, r) => sum + (r.usage?.costUsd ?? 0), 0)
      try {
        // The run's own budget first: once it is spent, no further copy starts.
        checkBudget()
        for (const child of body) {
          const childPath = `${prefix}${child.id}`
          if (child.kind === 'loop' || child.kind === 'parallel' || child.kind === 'for-each') {
            await skip(child, childPath, i, 'Loops, parallel groups and for-each steps cannot be nested inside a for-each step.')
            continue
          }
          if (child.kind === 'pull-request' || child.kind === 'device') {
            await skip(child, childPath, i, 'Pull requests and devices change shared things, so they cannot run once per item.')
            continue
          }
          checkAbort(itemCtx)
          if (await skipIfNeeded(child, childPath, i, itemPrevious, itemCtx)) continue
          itemPrevious = await runLeaf(child, childPath, i, itemCtx, itemPrevious)
          if (capUsd !== undefined && spent() > capUsd) throw new Stop('failed', `Item ${i} went over its cost limit of $${capUsd}.`)
        }
        results[index] = { item, output: itemPrevious === previous ? '' : itemPrevious, failed: false }
        counts.done++
      } catch (error) {
        if (ctx.signal.aborted) throw error
        results[index] = { item, output: errorMessage(error), failed: true }
        counts.failed++
        if (stopOnFail && stopError === undefined) {
          stopError = error
          group.siblingStopped = true
          controller.abort()
        }
      }
    }

    const workers = Array.from({ length: Math.min(limits.concurrency, items.length) }, async () => {
      while (next < items.length && !controller.signal.aborted) {
        const index = next++
        await runItem(index)
      }
    })
    try {
      await Promise.all(workers)
    } finally {
      ctx.signal.removeEventListener('abort', onParentAbort)
    }

    for (const r of run.stepRuns) if (r.path.startsWith(`${path}#`) && r.usage) eachRun.usage = addUsage(eachRun.usage ?? ZERO, r.usage)
    eachRun.forEach = { ...counts }
    if (ctx.signal.aborted) {
      await finish('cancelled', 'Cancelled')
      throw new Stop('cancelled', 'Cancelled')
    }
    eachRun.output = joinItemOutputs(results)
    if (stopError !== undefined || counts.done === 0) {
      const error = stopError instanceof Stop ? stopError : new Stop('failed', stopError !== undefined ? errorMessage(stopError) : `Every item of "${step.title}" failed.`)
      await finish(error.status === 'cancelled' ? 'cancelled' : 'failed', error.message)
      throw error
    }
    if (counts.failed > 0) eachRun.error = `${counts.failed} of ${counts.total} items failed.`
    outputs.set(step.id, eachRun.output)
    await finish('succeeded')
    return eachRun.output
  }

  return { runForEach }
}
