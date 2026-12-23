import type { Step, StepKind } from '@shared/domain'
import { isNestedIn, type NestedIn } from './stepKinds'

/** Where a step sits: the list it is in, its place there, and what holds that list (nothing at the top level). */
export interface StepPlace {
  step: Step
  siblings: readonly Step[]
  index: number
  parent?: Step
}

export function placeOf(steps: readonly Step[], id: string, parent?: Step): StepPlace | undefined {
  const index = steps.findIndex((s) => s.id === id)
  const step = steps[index]
  if (step) return { step, siblings: steps, index, ...(parent ? { parent } : {}) }
  for (const s of steps) {
    const found = s.steps ? placeOf(s.steps, id, s) : undefined
    if (found) return found
  }
  return undefined
}

/** The kind of container a step is edited for: it decides which types it can be. */
export const nestedIn = (kind: StepKind | undefined): NestedIn | undefined => (kind !== undefined && isNestedIn(kind) ? kind : undefined)

/** Changes the one list the step sits in, at any depth. */
export function withSiblings(steps: readonly Step[], id: string, change: (siblings: readonly Step[]) => Step[]): Step[] {
  if (steps.some((s) => s.id === id)) return change(steps)
  return steps.map((s) => (s.steps && placeOf(s.steps, id) ? { ...s, steps: withSiblings(s.steps, id, change) } : s))
}

/** What to show once a step is gone: the one after it, else the one before it, else what held it. */
export function neighbourOf(steps: readonly Step[], id: string): string | undefined {
  const place = placeOf(steps, id)
  return place ? (place.siblings[place.index + 1] ?? place.siblings[place.index - 1] ?? place.parent)?.id : undefined
}
