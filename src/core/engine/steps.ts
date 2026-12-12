import type { Step, StepRun } from '@shared/domain'
import { parseVerificationPlan } from '@shared/verification'
import { commandOutputForPrompt } from '../prompt-output'
import type { Ctx } from './common'
import type { Fns, RunContext } from './context'

export function makeSteps(c: RunContext): Pick<Fns, 'reuseSeed' | 'runSteps'> {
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
  const reuseSeed = async (step: Step, path: string, previous: string, seeds: StepRun[]): Promise<string | undefined> => {
    const self = seeds.find((s) => s.path === path && s.stepId === step.id && (s.status === 'succeeded' || s.status === 'skipped'))
    if (!self) return undefined
    let lastChildOutput: string | undefined
    for (const original of seeds) {
      if (original.path !== path && !original.path.startsWith(`${path}#`) && !original.path.startsWith(`${path}/`)) continue
      const copy = structuredClone(original)
      upsert(copy)
      if (copy.status === 'succeeded') {
        if (copy.path !== path) lastChildOutput = copy.output
        if (!(copy.path === path && copy.kind === 'loop')) outputs.set(copy.stepId, copy.kind === 'command' ? commandOutputForPrompt(copy.output) : copy.output)
      }
      await emit({ type: 'step.finished', step: { ...copy } })
    }
    if (self.status !== 'succeeded') return previous
    if (self.kind === 'loop') return lastChildOutput ?? previous
    if (self.kind === 'parallel' || self.kind === 'for-each') return self.output || previous
    return self.output
  }

  /** The kinds that hold other steps, each run by its own executor. Every other kind is a leaf (`leaf-kinds.ts`). */
  const containers: Partial<Record<Step['kind'], (step: Step, path: string, iteration: number | undefined, ctx: Ctx, previous: string) => Promise<string>>> = {
    loop: (step, path, iteration, ctx, previous) => runLoop(step, path, iteration, ctx, previous),
    parallel: (step, path, iteration, ctx, previous) => runParallel(step, path, iteration, ctx, previous),
    'for-each': (step, path, _iteration, ctx, previous) => runForEach(step, path, ctx, previous)
  }

  const runSteps = async (steps: Step[], prefix: string, ctx: Ctx, previousIn: string, iteration?: number, seeds?: StepRun[]): Promise<string> => {
    let previous = previousIn
    let seeding = seeds !== undefined && seeds.length > 0
    let resumeFrom: StepRun | undefined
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
      }
      if (await skipIfNeeded(step, path, iteration, previous, ctx)) continue
      const container = containers[step.kind]
      previous = container ? await container(step, path, iteration, ctx, previous) : await runLeaf(step, path, iteration, ctx, previous, resumeFrom)
      if (step.classifies) await widenVerification(parseVerificationPlan(previous), 'model')
      resumeFrom = undefined
    }
    return previous
  }

  return { reuseSeed, runSteps }
}
