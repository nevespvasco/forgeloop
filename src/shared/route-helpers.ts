import type { Step } from './domain'

/**
 * The shape rules of a `route` step (ADR-0144), shared by the editor, the planner's answer filter and the engine. Zod-free at runtime:
 * only types come from the domain module, and the domain takes its limits from here.
 *
 * A route sends the run to a **sibling**: a step in the same list (the factory's top level, or the same loop or for-each body). Never
 * into or out of a loop, a parallel group or a for-each, and never inside a parallel group, whose children have no order.
 */

export const ROUTE_END = 'end'
export const MAX_ROUTES = 8
export const MAX_ROUTE_VISITS = 5
export const DEFAULT_ROUTE_VISITS = 2

export function routeVisits(step: Pick<Step, 'maxVisits'>): number {
  return Math.min(MAX_ROUTE_VISITS, Math.max(1, step.maxVisits ?? DEFAULT_ROUTE_VISITS))
}

/** What is wrong with one route step among its siblings, or undefined. */
export function routeProblem(step: Step, siblings: readonly Step[], insideParallel: boolean): string | undefined {
  if (step.kind !== 'route') return undefined
  if (insideParallel) return 'A route cannot be inside a parallel group: its steps run at the same time.'
  const routes = step.routes ?? []
  if (routes.length === 0) return 'Add at least one route.'
  if (routes.length > MAX_ROUTES) return `At most ${MAX_ROUTES} routes.`
  const ids = new Set(siblings.map((s) => s.id))
  for (const target of [...routes.map((r) => r.to), ...(step.otherwise ? [step.otherwise] : [])]) {
    if (target === ROUTE_END) continue
    if (target === step.id) return 'A route cannot go to itself.'
    if (!ids.has(target)) return `"${target}" is not a step next to this route (only steps in the same list can be chosen).`
  }
  return undefined
}

/** Every route problem in a list of steps and the lists inside it. */
export function routeProblems(steps: readonly Step[], insideParallel = false): { stepId: string; message: string }[] {
  const problems: { stepId: string; message: string }[] = []
  for (const step of steps) {
    const problem = routeProblem(step, steps, insideParallel)
    if (problem) problems.push({ stepId: step.id, message: problem })
    if (step.steps) problems.push(...routeProblems(step.steps, step.kind === 'parallel'))
  }
  return problems
}

/** Whether a target sends the run back: to a step at or before the route in its list. */
export function isBackRoute(step: Step, target: string, siblings: readonly Step[]): boolean {
  if (target === ROUTE_END) return false
  const at = siblings.findIndex((s) => s.id === step.id)
  const to = siblings.findIndex((s) => s.id === target)
  return to >= 0 && at >= 0 && to <= at
}
