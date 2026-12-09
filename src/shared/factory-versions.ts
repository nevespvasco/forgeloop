/**
 * Earlier saved versions of a factory. Zod-free, so core and the renderer's mock apply the same rules.
 *
 * A version is a copy of what the factory was before a save that changed what travels with it (its steps, model choices,
 * budget…). Restoring never raises privileges: every field the portability table does not let travel (trust, schedule,
 * autonomy, command access, project, archive, pin, id, dates) stays as it is now.
 */
import { FACTORY_FIELD_POLICY } from './factory-portability'
import type { Factory } from './domain'

export const MAX_FACTORY_VERSIONS = 20

export interface FactoryVersion {
  /** Opaque id of the version; sorts by time. */
  id: string
  /** When the factory was saved in this shape. */
  savedAt: number
  name: string
  stepCount: number
}

const KEYS = Object.keys(FACTORY_FIELD_POLICY) as (keyof Factory)[]

/** What changes when the part of a factory that travels changes, and nothing else (a pin or a schedule toggle is not a new version). */
export function travelingFingerprint(factory: Factory): string {
  const picked: Record<string, unknown> = {}
  for (const key of KEYS) if (FACTORY_FIELD_POLICY[key] === 'travels') picked[key] = factory[key]
  return JSON.stringify(picked)
}

/** The factory as `snapshot` had it, keeping everything local or reset-on-import from `current`. */
export function restoreFromVersion(snapshot: Factory, current: Factory, now: number): Factory {
  const restored: Record<string, unknown> = { ...structuredClone(snapshot) }
  for (const key of KEYS) if (FACTORY_FIELD_POLICY[key] !== 'travels') restored[key] = current[key]
  restored.updatedAt = now
  return restored as unknown as Factory
}

export function countSteps(steps: readonly { steps?: readonly unknown[] }[]): number {
  return steps.reduce((n, s) => n + 1 + (s.steps ? countSteps(s.steps as { steps?: unknown[] }[]) : 0), 0)
}

export function versionOf(factory: Factory): FactoryVersion {
  return { id: String(factory.updatedAt), savedAt: factory.updatedAt, name: factory.name, stepCount: countSteps(factory.steps) }
}
