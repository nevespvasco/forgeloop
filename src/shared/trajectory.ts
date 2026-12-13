/**
 * What a run did, reduced to a few facts, and a check of those facts against what a case expects (ADR-0127). Pure and browser-safe.
 * A trajectory is built from the engine's own record (the finished run and its events), never from a model's words: the harness
 * compares behaviour, not prose.
 */

/** How a run ended, in fixed words. `unjudged` and `verification` are the two stops of a verified loop (ADR-0122). */
export type EndKind = 'succeeded' | 'unjudged' | 'verification' | 'stalled' | 'failed-other' | 'cancelled'

export interface Trajectory {
  end: EndKind
  /** Verification rounds that were run. */
  rounds: number
  /** Model calls per step id (the pass number is dropped: `verify#2/fix` counts under `fix`). */
  calls: Record<string, number>
  /** Per round, the categories that did not pass, in order. */
  failing: string[][]
}

export interface Expectation {
  end: EndKind
  rounds?: number
  /** Exact number of calls per step id; a step not listed is not checked. */
  calls?: Record<string, number>
}

/** The step id of a path like `verify#2/base`: the part after the last `/`, without a pass mark. */
export const stepIdOf = (path: string): string => (path.split('/').pop() ?? path).replace(/#\d+$/, '')

export interface RunFacts {
  status: string
  error?: string
  /** The engine's own words for the two stops of a verified loop and for a stall, handed in so this module holds none of them. */
  prefixes: { unjudged: string; verification: string; stalledMarker: string }
  stepPaths: readonly string[]
  rounds: readonly { category: string; verdict: string }[][]
}

export function trajectoryOf(facts: RunFacts): Trajectory {
  const error = facts.error ?? ''
  const end: EndKind =
    facts.status === 'succeeded' ? 'succeeded'
    : facts.status === 'cancelled' ? 'cancelled'
    : error.startsWith(facts.prefixes.unjudged) ? 'unjudged'
    : error.startsWith(facts.prefixes.verification) && error.includes(facts.prefixes.stalledMarker) ? 'stalled'
    : error.startsWith(facts.prefixes.verification) ? 'verification'
    : 'failed-other'
  const calls: Record<string, number> = {}
  for (const path of facts.stepPaths) {
    const id = stepIdOf(path)
    calls[id] = (calls[id] ?? 0) + 1
  }
  return {
    end,
    rounds: facts.rounds.length,
    calls,
    failing: facts.rounds.map((r) => r.filter((x) => x.verdict !== 'pass').map((x) => x.category))
  }
}

/** The differences between what happened and what the case expects, one line each; empty means it matched. */
export function matchTrajectory(actual: Trajectory, expected: Expectation): string[] {
  const out: string[] = []
  if (actual.end !== expected.end) out.push(`ended as "${actual.end}", expected "${expected.end}"`)
  if (expected.rounds !== undefined && actual.rounds !== expected.rounds) out.push(`ran ${actual.rounds} rounds, expected ${expected.rounds}`)
  for (const [id, n] of Object.entries(expected.calls ?? {})) {
    const got = actual.calls[id] ?? 0
    if (got !== n) out.push(`step "${id}" ran ${got} times, expected ${n}`)
  }
  return out
}

/** Which cases differ between two runs of the harness (an older and a newer build), with the facts that changed. */
export function compareTrajectories(older: Record<string, Trajectory>, newer: Record<string, Trajectory>): { id: string; changes: string[] }[] {
  const out: { id: string; changes: string[] }[] = []
  for (const id of [...new Set([...Object.keys(older), ...Object.keys(newer)])].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))) {
    const a = older[id]
    const b = newer[id]
    if (!a || !b) {
      out.push({ id, changes: [a ? 'missing in the newer run' : 'new case'] })
      continue
    }
    const changes: string[] = []
    if (a.end !== b.end) changes.push(`end: ${a.end} → ${b.end}`)
    if (a.rounds !== b.rounds) changes.push(`rounds: ${a.rounds} → ${b.rounds}`)
    for (const k of [...new Set([...Object.keys(a.calls), ...Object.keys(b.calls)])].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))) {
      if ((a.calls[k] ?? 0) !== (b.calls[k] ?? 0)) changes.push(`calls to ${k}: ${a.calls[k] ?? 0} → ${b.calls[k] ?? 0}`)
    }
    if (JSON.stringify(a.failing) !== JSON.stringify(b.failing)) changes.push(`failing: ${JSON.stringify(a.failing)} → ${JSON.stringify(b.failing)}`)
    if (changes.length) out.push({ id, changes })
  }
  return out
}
