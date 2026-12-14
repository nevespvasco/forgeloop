import type { Step, StepRun } from '@shared/domain'
import { isDone, seedsUnder } from '@shared/resume-helpers'
import { parseVerificationPlan } from '@shared/verification'
import { commandOutputForPrompt } from '../prompt-output'
import { Stop } from './common'
import type { Ctx } from './common'
import type { Fns, RunContext } from './context'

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

  const runSteps = async (steps: Step[], prefix: string, ctx: Ctx, previousIn: string, iteration?: number, seeds?: StepRun[]): Promise<string> => {
    let previous = previousIn
    let seeding = seeds !== undefined && seeds.length > 0
    let resumeFrom: StepRun | undefined
    // What an earlier run did inside the step a resume stops at, so a loop or a group goes on from there instead of from its start (ADR-0113).
    let ownSeeds: StepRun[] | undefined
    for (const step of steps) {
      checkAbort(ctx)
      const path = `${prefix}${step.id}`
      if (seeding && seeds) {
        const restored = await reuseSeed(step, path, previous, seeds)
        if (restored !== undefined) {
          previous = restored
          continue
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
      if (await skipIfNeeded(step, path, iteration, previous, ctx)) continue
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
    }
    return previous
  }

  return { restoreSeed, reuseSeed, runSteps }
}
