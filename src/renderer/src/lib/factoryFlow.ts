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
  name?: string
  description?: string
  modelStrategy?: ModelStrategy
  steps?: { steps: Step[]; mode: 'append' | 'replace' }
  skills?: string[]
}

/** Applies the chosen parts of a proposed setup to a factory; pure, so the Task tab and the task-first flow share it. */
export function applySetupChange<F extends Factory>(f: F, change: SetupChange): F {
  return {
    ...f,
    ...(change.name ? { name: change.name } : {}),
    ...(change.description ? { description: change.description } : {}),
    ...(change.modelStrategy ? { modelStrategy: change.modelStrategy } : {}),
    ...(change.skills ? { skills: change.skills } : {}),
    ...(change.steps ? { steps: change.steps.mode === 'replace' ? change.steps.steps : [...f.steps, ...change.steps.steps] } : {})
  }
}
