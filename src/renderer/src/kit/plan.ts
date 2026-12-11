import type { Step } from '@shared/domain'

export interface KitPlanStep {
  id: string
  title: string
  description?: string
}

/** The steps of a drafted factory as the kit's plan takes them: the title, and the kind of step as its one line. */
export function toPlanSteps(steps: readonly Step[], kindLabel: (kind: Step['kind']) => string): KitPlanStep[] {
  return steps.map((s) => ({ id: s.id, title: s.title, description: kindLabel(s.kind) }))
}

/**
 * The steps after the plan was edited (reordered, renamed, one added): the drafted steps in their new order with their new
 * titles, and a step the person added as a step of its own kind from `fresh`. A step that was taken away is gone.
 */
export function applyPlanEdits(drafted: readonly Step[], edited: readonly KitPlanStep[], fresh: (title: string) => Step): Step[] {
  const byId = new Map(drafted.map((s) => [s.id, s]))
  return edited.map((e) => {
    const step = byId.get(e.id)
    return step ? { ...step, title: e.title } : fresh(e.title)
  })
}
