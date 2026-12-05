import type { Factory } from '@shared/domain'
import { SETUP_TABS, type FactoryTab, type SetupTab } from './router'

/** The order a factory is walked through: the setup tabs, then Run. Schedule is outside the flow. */
const FLOW: readonly FactoryTab[] = [...SETUP_TABS, 'run']

/** What the "Next" and "Back" buttons of a tab lead to. Nothing is ever required: every tab stays one click away. */
export function neighbours(tab: FactoryTab): { previous?: FactoryTab; next?: FactoryTab } {
  const i = FLOW.indexOf(tab)
  if (i < 0) return {}
  const previous = FLOW[i - 1]
  const next = FLOW[i + 1]
  return { ...(previous ? { previous } : {}), ...(next ? { next } : {}) }
}

/**
 * Tabs worth a look because they are done: a mark of progress, never a gate. Only the parts a factory cannot do without
 * count; skills, the task settings and safety are optional and carry no mark.
 */
export function doneTabs(factory: Pick<Factory, 'name' | 'steps' | 'context'>): ReadonlySet<SetupTab> {
  const done = new Set<SetupTab>()
  if (factory.name.trim() !== '' && factory.name !== 'Untitled factory' && factory.context.projectPath) done.add('basics')
  if (factory.steps.length > 0) done.add('steps')
  return done
}
