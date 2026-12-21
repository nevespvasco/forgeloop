import type { Step, StepRun } from '@shared/domain'
import { isDone } from '@shared/resume-helpers'
import { errorMessage } from '../errors'
import { Stop, ZERO, addUsage } from './common'
import type { Ctx } from './common'
import type { Fns, RunContext } from './context'

export function makeParallel(c: RunContext): Pick<Fns, 'runParallel'> {
  const { run, outputs } = c
  const emit: Fns['emit'] = (...args: Parameters<Fns['emit']>) => c.fns.emit(...args)
  const checkAbort: Fns['checkAbort'] = (...args: Parameters<Fns['checkAbort']>) => c.fns.checkAbort(...args)
  const upsert: Fns['upsert'] = (...args: Parameters<Fns['upsert']>) => c.fns.upsert(...args)
  const skip: Fns['skip'] = (...args: Parameters<Fns['skip']>) => c.fns.skip(...args)
  const skipIfNeeded: Fns['skipIfNeeded'] = (...args: Parameters<Fns['skipIfNeeded']>) => c.fns.skipIfNeeded(...args)
  const runLeaf: Fns['runLeaf'] = (...args: Parameters<Fns['runLeaf']>) => c.fns.runLeaf(...args)
  const restoreSeed: Fns['restoreSeed'] = (...args: Parameters<Fns['restoreSeed']>) => c.fns.restoreSeed(...args)

  /**
   * Children run concurrently and all see `previous` as it was when the group started. The first
   * failure aborts the siblings through a shared controller. The group's output is the children's
   * outputs as `### <title>` sections in declaration order.
   */
  const runParallel = async (step: Step, path: string, iteration: number | undefined, ctx: Ctx, previous: string, seeds?: StepRun[]): Promise<string> => {
    const groupRun: StepRun = { path, stepId: step.id, title: step.title, kind: 'parallel', iteration, status: 'running', output: '', startedAt: Date.now() }
    upsert(groupRun)
    await emit({ type: 'step.started', step: { ...groupRun } })

    const controller = new AbortController()
    const group = { siblingStopped: false }
    const childCtx: Ctx = { signal: controller.signal, group, ...(ctx.escalate ? { escalate: true } : {}) }
    const onParentAbort = () => controller.abort()
    if (ctx.signal.aborted) controller.abort()
    else ctx.signal.addEventListener('abort', onParentAbort, { once: true })

    const children = step.steps ?? []
    // A staggered group: the first child of each tier to actually run leads; the others of that tier wait for the delay or for it to end.
    // A child that is skipped or copied from an earlier run leads nothing, since it writes no cache.
    const leads = new Map<string, Promise<void>>()
    const leaderEnded = new Map<number, () => void>()
    /** The wait this child owes its tier's leader, or none when it leads (or the group is not staggered). */
    const claim = (child: Step, index: number): Promise<void> | undefined => {
      const tier = child.tier ?? ''
      const leader = leads.get(tier)
      if (!leader) leads.set(tier, new Promise<void>((resolve) => leaderEnded.set(index, resolve)))
      return leader
    }
    // Which children run is settled one at a time, in declaration order, so the leader is the first of them that does.
    let settled: Promise<unknown> = Promise.resolve()
    const inOrder = <T>(decide: () => Promise<T>): Promise<T> => {
      const next = settled.then(decide)
      settled = next.catch(() => undefined)
      return next
    }
    const afterLeader = async (leader: Promise<void>, seconds: number): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      let onAbort: (() => void) | undefined
      await Promise.race([
        leader,
        new Promise<void>((resolve) => {
          onAbort = () => resolve()
          timer = setTimeout(resolve, seconds * 1000)
          if (childCtx.signal.aborted) resolve()
          else childCtx.signal.addEventListener('abort', onAbort, { once: true })
        })
      ])
      clearTimeout(timer)
      if (onAbort) childCtx.signal.removeEventListener('abort', onAbort)
    }
    const ran: (string | undefined)[] = Array.from({ length: children.length }, () => undefined)
    let firstError: unknown
    let failed = false

    await Promise.all(
      children.map(async (child, index) => {
        try {
          const childPath = `${path}/${child.id}`
          if (child.kind === 'loop' || child.kind === 'parallel') {
            await skip(child, childPath, iteration, 'Loops and parallel groups cannot be nested inside a parallel step.')
            return
          }
          if (child.kind === 'pull-request') {
            await skip(child, childPath, iteration, 'A pull request changes the repository, so it cannot run next to other steps in a parallel group.')
            return
          }
          // A resume (ADR-0113): a child that finished is copied, one that failed or was stopped runs again from its answers.
          const earlier = seeds?.find((s) => s.path === childPath && s.stepId === child.id)
          if (earlier && isDone(earlier)) {
            const copy = await restoreSeed(earlier)
            if (copy.status === 'succeeded') ran[index] = copy.output
            return
          }
          checkAbort(childCtx)
          if (step.staggerSec) {
            const turn = await inOrder(async () => ((await skipIfNeeded(child, childPath, iteration, previous, childCtx)) ? undefined : { after: claim(child, index) }))
            if (!turn) return
            if (turn.after) await afterLeader(turn.after, step.staggerSec)
            checkAbort(childCtx)
          } else if (await skipIfNeeded(child, childPath, iteration, previous, childCtx)) return
          ran[index] = await runLeaf(child, childPath, iteration, childCtx, previous, earlier)
        } catch (error) {
          if (!failed) {
            failed = true
            firstError = error
            group.siblingStopped = !ctx.signal.aborted
            controller.abort()
          }
        } finally {
          leaderEnded.get(index)?.()
        }
      })
    )
    ctx.signal.removeEventListener('abort', onParentAbort)

    // Aggregate what the children spent, whether or not the group succeeded.
    const childRuns = children.map((c) => run.stepRuns.find((r) => r.path === `${path}/${c.id}`)).filter((r): r is StepRun => r !== undefined)
    for (const r of childRuns) if (r.usage) groupRun.usage = addUsage(groupRun.usage ?? ZERO, r.usage)

    groupRun.finishedAt = Date.now()
    if (failed) {
      const error = firstError instanceof Stop ? firstError : new Stop('failed', errorMessage(firstError))
      groupRun.status = error.status === 'cancelled' ? 'cancelled' : 'failed'
      groupRun.error = error.message
      await emit({ type: 'step.finished', step: { ...groupRun } })
      throw error
    }

    const sections = children.flatMap((c, i) => (ran[i] === undefined ? [] : [`### ${c.title}\n${ran[i]}`]))
    groupRun.output = sections.join('\n\n')
    groupRun.status = 'succeeded'
    outputs.set(step.id, groupRun.output)
    await emit({ type: 'step.finished', step: { ...groupRun } })
    return sections.length > 0 ? groupRun.output : previous
  }

  return { runParallel }
}
