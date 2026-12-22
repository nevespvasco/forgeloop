import type { Factory } from '@shared/domain'
import type { EngineHost } from './engine'

/** What each file the run changed holds: a content hash, or `null` for one that could not be read safely (ADR-0155). */
export type Stamps = Record<string, string | null>

/** What the changed files hold now; undefined when the host cannot say, and then nothing may be reused. */
export async function changeStampsOf(host: Pick<EngineHost, 'changeStamps'>, factory: Factory): Promise<Stamps | undefined> {
  try {
    return await host.changeStamps?.(factory)
  } catch {
    return undefined
  }
}

export const sameStamps = (a: Stamps, b: Stamps): boolean => {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && a[key] === b[key])
}

/** The files are proven to be the same: a stamp that could not be taken proves nothing, however alike two of them look. */
export const provenSame = (then: Stamps, now: Stamps | undefined): boolean => now !== undefined && sameStamps(then, now) && Object.values(now).every((stamp) => stamp !== null)
