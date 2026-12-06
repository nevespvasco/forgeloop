import type { Factory, ModelStrategy, Step } from '@shared/domain'
import { SETUP_TABS, type FactoryTab, type SetupTab } from './router'

/** The order a factory is walked through. Schedule is outside the flow. */
const FLOW: readonly FactoryTab[] = SETUP_TABS

/** What the "Next" and "Back" buttons of a tab lead to. Nothing is ever required: every tab stays one click away. */
export function neighbours(tab: FactoryTab): { previous?: FactoryTab; next?: FactoryTab } {
  const i = FLOW.indexOf(tab)
  if (i < 0) return {}
  const previous = FLOW[i - 1]
  const next = FLOW[i + 1]
  return { ...(previous ? { previous } : {}), ...(next ? { next } : {}) }
}

/** What a factory still lacks before it can run. Some of it is only a warning: the Run button never lies about why it waits. */
export interface Readiness {
  ready: boolean
  /** Short reasons the factory cannot run yet, in the order to fix them. */
  missing: string[]
}

export function readiness(factory: Pick<Factory, 'task' | 'steps'>, providerUsable: boolean): Readiness {
  const missing: string[] = []
  if (!factory.task?.trim()) missing.push('Write the task')
  if (!factory.steps.some((s) => !s.disabled)) missing.push('Add a step')
  if (!providerUsable) missing.push('Set up a provider')
  return { ready: missing.length === 0, missing }
}

/**
 * Tabs worth a look because they are done: a mark of progress, never a gate. Only the parts a factory cannot do without
 * count; skills, the model choice and the settings are optional and carry no mark.
 */
export function doneTabs(factory: Pick<Factory, 'steps' | 'task'>): ReadonlySet<SetupTab> {
  const done = new Set<SetupTab>()
  if (factory.task?.trim()) done.add('task')
  if (factory.steps.length > 0) done.add('steps')
  return done
}

/** The parts of a proposed setup the user chose to take. Anything left out is not touched. */
export interface SetupChange {
  modelStrategy?: ModelStrategy
  steps?: { steps: Step[]; mode: 'append' | 'replace' }
  skills?: string[]
}

/**
 * A condition only works when its source ran earlier. After the user unticks steps, or the proposed ones land after others, a
 * `when` that points at a step that is not before it (or `previous` on the very first step) is dropped instead of skipping forever.
 */
function pruneConditions(before: readonly Step[], added: readonly Step[]): Step[] {
  const seen = new Set<string>()
  const collect = (steps: readonly Step[]): void => {
    for (const s of steps) {
      seen.add(s.id)
      if (s.steps) collect(s.steps)
    }
  }
  collect(before)
  let count = before.length
  return added.map((step) => {
    const { when, ...rest } = step
    const ok = !when || (when.source === 'previous' ? count > 0 : seen.has(when.source))
    seen.add(step.id)
    count++
    return ok ? step : rest
  })
}

/** Applies the chosen parts of a proposed setup to a factory; pure, so the Task tab and the Steps tab share it. */
export function applySetupChange<F extends Factory>(f: F, change: SetupChange): F {
  const replace = change.steps?.mode === 'replace'
  const steps = change.steps ? pruneConditions(replace ? [] : f.steps, change.steps.steps) : undefined
  return {
    ...f,
    ...(change.modelStrategy ? { modelStrategy: change.modelStrategy } : {}),
    ...(change.skills ? { skills: change.skills } : {}),
    ...(steps ? { steps: replace ? steps : [...f.steps, ...steps] } : {})
  }
}
