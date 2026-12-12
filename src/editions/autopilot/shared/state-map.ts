import type { StateEvent, StateMap } from './types'

/** The source state to set for an event, or `undefined` when the person did not map it (then nothing moves). */
export function stateFor(event: StateEvent, map: StateMap): string | undefined {
  const name = map[event]?.trim()
  return name ? name : undefined
}

/**
 * A task moves only if it is still where the agent left it (or where it was found ready). A person who moved it by hand in
 * the meantime keeps the last word (ADR-0097).
 */
export function mayMove(current: string | undefined, expected: readonly (string | undefined)[]): boolean {
  if (current === undefined) return false
  const here = current.trim().toLowerCase()
  return expected.some((e) => e !== undefined && e.trim().toLowerCase() === here)
}

/** The states a task may be in when the agent moves it for `event`: the one before it in the life of a task. */
export function expectedBefore(event: StateEvent, map: StateMap, ready: readonly string[]): (string | undefined)[] {
  switch (event) {
    case 'taken':
      return [...ready]
    case 'pr-opened':
      return [map.taken]
    case 'merged-integration':
      return [map['pr-opened'], map.taken]
    case 'promoted':
      return [map['merged-integration']]
    case 'blocked':
      return [map.taken, map['pr-opened'], ...ready]
  }
}
