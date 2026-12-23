import type { StepKind } from '@shared/domain'
import { CONTAINER_KINDS, LEAF_KINDS } from '../../../lib/steps'

/** The step whose body a list is: none at the factory's top level. */
export type NestedIn = 'loop' | 'parallel' | 'for-each'

/**
 * Kinds the engine skips or refuses inside each container (`core/engine/{for-each,parallel,steps}.ts`), so the editor never offers one.
 * Containers do not nest by decision (ADR-0144), though a loop still runs one an older factory has; what changes the repository or a shared device cannot run in copies or side by side; a route needs an order.
 */
const NOT_INSIDE: Readonly<Record<NestedIn, readonly StepKind[]>> = {
  loop: CONTAINER_KINDS,
  parallel: [...CONTAINER_KINDS, 'route', 'pull-request'],
  'for-each': [...CONTAINER_KINDS, 'route', 'pull-request', 'device']
}

export const isNestedIn = (kind: StepKind | undefined): kind is NestedIn => kind === 'loop' || kind === 'parallel' || kind === 'for-each'

export const kindAllowed = (kind: StepKind, nested?: NestedIn): boolean => !nested || !NOT_INSIDE[nested].includes(kind)

/** The order of the "Add step" menu: ask a model, run something, then what controls the order. */
const ADD_ORDER: readonly StepKind[] = ['plan', 'generate', 'review', 'refine', 'test', 'document', 'custom', 'command', 'device', 'quality', 'pull-request', 'route', 'loop', 'parallel', 'for-each']

export const addableKinds = (nested?: NestedIn): StepKind[] => ADD_ORDER.filter((kind) => kindAllowed(kind, nested))

/** What a step can be switched to where it is. Its own kind stays listed even where it cannot run, so the select never lies. */
export const switchableKinds = (current: StepKind, nested?: NestedIn): StepKind[] => LEAF_KINDS.filter((kind) => kind === current || kindAllowed(kind, nested))

/** Why a step already there cannot run (an older file, an import), or undefined. */
export function misplacedKind(kind: StepKind, nested?: NestedIn): string | undefined {
  if (nested === undefined || nested === 'loop' || kindAllowed(kind, nested)) return undefined
  const fix = LEAF_KINDS.includes(kind) ? 'Change its type, or remove it and add it outside.' : 'Remove it and add it outside.'
  return `This kind of step cannot run inside ${nested === 'parallel' ? 'a parallel group' : '“For each item”'}: it is skipped or stops the run. ${fix}`
}
