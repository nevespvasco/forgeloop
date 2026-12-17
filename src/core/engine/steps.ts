import type { Step, StepRun } from '@shared/domain'
import { isDone, seedsUnder } from '@shared/resume-helpers'
import { parseVerificationPlan } from '@shared/verification'
import { commandOutputForPrompt } from '../prompt-output'
import { ROUTE_END, routeVisits } from '@shared/route-helpers'
import { gateAnswersOf } from '@shared/condition-helpers'
import { Stop, evaluateCondition } from './common'
import type { Ctx } from './common'
import type { Fns, RunContext } from './context'

/** A route that took none of its routes and has no `otherwise`: the run goes on with the next step. */
const ROUTE_NEXT = 'next'

export function makeSteps(c: RunContext): Pick<Fns, 'restoreSeed' | 'reuseSeed' | 'runSteps'> {
  const { outputs } = c
  const emit: Fns['emit'] = (...args: Parameters<Fns['emit']>) => c.fns.emit(...args)
  const widenVerification: Fns['widenVerification'] = (...args: Parameters<Fns['widenVerification']>) => c.fns.widenVerification(...args)
  const checkAbort: Fns['checkAbort'] = (...args: Parameters<Fns['checkAbort']>) => c.fns.checkAbort(...args)
  const upsert: Fns['upsert'] = (...args: Parameters<Fns['upsert']>) => c.fns.upsert(...args)
  const skipIfNeeded: Fns['skipIfNeeded'] = (...args: Parameters<Fns['skipIfNeeded']>) => c.fns.skipIfNeeded(...args)
  const runLeaf: Fns['runLeaf'] = (...args: Parameters<Fns['runLeaf']>) => c.fns.runLeaf(...args)
  const runLoop: Fns['runLoop'] = (...args: Parameters<Fns['runLoop']>) => c.fns.runLoop(...args)
  const runParallel: Fns['runParallel'] = (...args: Parameters<Fns['runParallel']>) => c.fns.runParallel(...args)
  const runForEach: Fns['runForEach'] = (...args: Parameters<Fns['runForEach']>) => c.fns.runForEach(...args)
  const evaluateJudged: Fns['evaluateJudged'] = (...args: Parameters<Fns['evaluateJudged']>) => c.fns.evaluateJudged(...args)
  const outputsOf: Fns['outputsOf'] = (...args: Parameters<Fns['outputsOf']>) => c.fns.outputsOf(...args)
  const skip: Fns['skip'] = (...args: Parameters<Fns['skip']>) => c.fns.skip(...args)

  /**
   * Copy a seeded top-level step (and the children it owns) into this run, restoring `outputs`.
   * Returns the `previous` to continue with, or undefined when there is no usable seed for this step.
   */
  const restoreSeed: Fns['restoreSeed'] = async (original, setOutput = true) => {
    const copy = structuredClone(original)
    upsert(copy)
    if (copy.status === 'succeeded' && setOutput) outputs.set(copy.stepId, copy.kind === 'command' ? commandOutputForPrompt(copy.output) : copy.output)
    await emit({ type: 'step.finished', step: { ...copy } })
    return copy
  }

  const reuseSeed = async (step: Step, path: string, previous: string, seeds: StepRun[]): Promise<string | undefined> => {
    const self = seeds.find((s) => s.path === path && s.stepId === step.id && isDone(s))
    if (!self) return undefined
    let lastChildOutput: string | undefined
    for (const original of seedsUnder(seeds, path)) {
      const copy = await restoreSeed(original, !(original.path === path && original.kind === 'loop'))
      if (copy.status === 'succeeded' && copy.path !== path) lastChildOutput = copy.output
    }
    if (self.status !== 'succeeded') return previous
    if (self.kind === 'loop') return lastChildOutput ?? previous
    if (self.kind === 'parallel' || self.kind === 'for-each') return self.output || previous
    return self.output
  }

  /** The kinds that hold other steps, each run by its own executor. Every other kind is a leaf (`leaf-kinds.ts`). */
  const containers: Partial<Record<Step['kind'], (step: Step, path: string, iteration: number | undefined, ctx: Ctx, previous: string, seeds?: StepRun[]) => Promise<string>>> = {
    loop: (step, path, iteration, ctx, previous, seeds) => runLoop(step, path, iteration, ctx, previous, seeds),
    parallel: (step, path, iteration, ctx, previous, seeds) => runParallel(step, path, iteration, ctx, previous, seeds),
    'for-each': (step, path, _iteration, ctx, previous) => runForEach(step, path, ctx, previous)
  }

  /**
   * A route step (ADR-0144): the first route whose condition holds, else `otherwise`, else the next step. Recorded as a finished step that
   * names where the run went, so a resume follows the same way instead of deciding again.
   */
  const chooseRoute = async (step: Step, path: string, iteration: number | undefined, ctx: Ctx, previous: string): Promise<string> => {
    if (ctx.group) throw new Stop('failed', `"${step.title}" is a route inside a parallel group, where steps have no order.`)
    let chosen: string | undefined
    let why = ''
    for (const route of step.routes ?? []) {
      if (!route.when) {
        chosen = route.to
        why = 'always'
        break
      }
      const verdict =
        route.when.op === 'judged' && route.when.of !== 'gate'
          ? await evaluateJudged(step, route.when, path, iteration, previous, ctx, `Go to "${titleOf(route.to)}"?`)
          : evaluateCondition(route.when, previous, outputsOf(ctx), gateAnswersOf(c.run.stepRuns))
      if (verdict.pass) {
        chosen = route.to
        why = 'its condition held'
        break
      }
    }
    const target = chosen ?? step.otherwise ?? ROUTE_NEXT
    const where = target === ROUTE_END ? 'the end' : `"${titleOf(target)}"`
    const because = chosen ? `(${why})` : '(no route was taken)'
    const said = target === ROUTE_NEXT ? 'No route was taken: on to the next step.' : `Went to ${where} ${because}.`
    const now = Date.now()
    const done: StepRun = { path, stepId: step.id, title: step.title, kind: step.kind, iteration, status: 'succeeded', output: said, routedTo: target, startedAt: now, finishedAt: now }
    upsert(done)
    await emit({ type: 'step.finished', step: { ...done } })
    return target

    function titleOf(id: string): string {
      return id === ROUTE_END ? 'the end' : (siblingsOf.get(step)?.find((s) => s.id === id)?.title ?? id)
    }
  }
  /** The list each route step was found in, so its words can name a target by title. */
  const siblingsOf = new WeakMap<Step, readonly Step[]>()

  const runSteps = async (steps: Step[], prefix: string, ctx: Ctx, previousIn: string, iteration?: number, seeds?: StepRun[]): Promise<string> => {
    let previous = previousIn
    let seeding = seeds !== undefined && seeds.length > 0
    let resumeFrom: StepRun | undefined
    // What an earlier run did inside the step a resume stops at, so a loop or a group goes on from there instead of from its start (ADR-0113).
    let ownSeeds: StepRun[] | undefined
    // A route may send the run back to an earlier step (ADR-0144): each time a step is reached again it gets its own path, `id@2`, `id@3`.
    const reached = new Map<string, number>()
    const sentBack = new Map<string, number>()
    const pathOf = (step: Step): string => {
      const n = (reached.get(step.id) ?? 0) + 1
      reached.set(step.id, n)
      return n === 1 ? `${prefix}${step.id}` : `${prefix}${step.id}@${n}`
    }
    /** Where a route's choice leads: the index of the next step to run, after recording the steps it jumps over. */
    const follow = async (route: Step, at: number, target: string): Promise<number> => {
      if (target === ROUTE_NEXT) return at + 1
      const to = target === ROUTE_END ? steps.length : steps.findIndex((s) => s.id === target)
      if (to < 0 || to === at) throw new Stop('failed', `"${route.title}" chose a step that is not next to it.`)
      if (to < at) {
        const key = `${route.id}>${target}`
        const times = (sentBack.get(key) ?? 0) + 1
        sentBack.set(key, times)
        const limit = routeVisits(route)
        if (times > limit) throw new Stop('failed', `"${route.title}" sent the run back to "${steps[to]?.title ?? target}" more than ${limit} time${limit === 1 ? '' : 's'}.`)
        return to
      }
      for (let k = at + 1; k < to; k++) {
        const jumped = steps[k]
        if (!jumped) continue
        const path = pathOf(jumped)
        const seed = seeding ? seeds?.find((r) => r.path === path && r.stepId === jumped.id && r.status === 'skipped') : undefined
        if (seed) await restoreSeed(seed)
        else await skip(jumped, path, iteration, `Skipped: "${route.title}" went to ${target === ROUTE_END ? 'the end' : `"${steps[to]?.title ?? target}"`}.`)
      }
      return to
    }
    let i = 0
    while (i < steps.length) {
      const step = steps[i] as Step
      checkAbort(ctx)
      const path = pathOf(step)
      if (step.kind === 'route') siblingsOf.set(step, steps)
      if (seeding && seeds) {
        if (step.kind === 'route') {
          const seed = seeds.find((r) => r.path === path && r.stepId === step.id && isDone(r))
          if (seed) {
            await restoreSeed(seed)
            i = seed.status === 'succeeded' && seed.routedTo ? await follow(step, i, seed.routedTo) : i + 1
            continue
          }
        } else {
          const restored = await reuseSeed(step, path, previous, seeds)
          if (restored !== undefined) {
            previous = restored
            i++
            continue
          }
        }
        seeding = false // everything from the first unfinished step on runs for real
        resumeFrom = seeds.find((s) => s.path === path && s.stepId === step.id && (s.status === 'failed' || s.status === 'cancelled'))
        const inside = seedsUnder(seeds, path)
        ownSeeds = inside.length > 0 ? inside : undefined
      }
      const from = resumeFrom
      const inside = ownSeeds
      resumeFrom = undefined
      ownSeeds = undefined
      if (await skipIfNeeded(step, path, iteration, previous, ctx)) {
        i++
        continue
      }
      if (step.kind === 'route') {
        i = await follow(step, i, await chooseRoute(step, path, iteration, ctx, previous))
        continue
      }
      const container = containers[step.kind]
      if (container) previous = await container(step, path, iteration, ctx, previous, inside)
      else {
        try {
          previous = await runLeaf(step, path, iteration, ctx, previous, from)
        } catch (error) {
          // A check that could not run (the app would not start, the emulator failed) is this round's failing verdict: its step run is
          // already `failed` with the reason, the loop reads it, and the next round gets its chance. Cancelling, and every other
          // failure (a budget, a rejected gate, a denied policy), still ends the run (ADR-0121).
          if (!(ctx.verified && step.verifies && error instanceof Stop && error.status === 'failed' && error.asVerdict) || ctx.signal.aborted) throw error
        }
      }
      if (step.classifies) {
        // A model's opinion on what to review is the least reliable source: a project may keep only what rules and the diff ask for.
        const keeps = step.classifyKeeps
        const chosen = parseVerificationPlan(previous).filter((category) => !keeps || keeps.includes(category))
        await widenVerification(chosen, 'model')
      }
      i++
    }
    return previous
  }

  return { restoreSeed, reuseSeed, runSteps }
}
