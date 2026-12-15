import type { Factory, Step, StepRun } from '@shared/domain'

/**
 * Which agent conversation a model step continues (ADR-0055, ADR-0132). Pure: the engine asks it before each call.
 *
 * * `shared`: one conversation for the run; `by-kind`: the same, except review and test steps, which start fresh to judge with clean eyes.
 * * `by-phase`: like `by-kind`, but a conversation lives only inside one top-level step (a loop with its passes, a group), so the next
 *   phase starts fresh from what the prompt hands it instead of dragging the whole history along.
 * * Steps inside a parallel group or a for-each never share: they run at the same time, and one conversation cannot answer two.
 * * A conversation that has grown past `HANDOFF_TOKENS` (or most of its window) is not continued: the next step starts a new one, and its
 *   prompt carries the notes of what was done (the loop's "done so far", the readers' map).
 */

/** Past this many tokens in the context, the next step starts a fresh conversation. Absolute, because a window may be a million tokens. */
export const HANDOFF_TOKENS = 160_000
/** Or past this share of the window, when the window is smaller. */
export const HANDOFF_FRACTION = 0.85

type Mode = NonNullable<Factory['sessions']>

const FRESH_KINDS = new Set(['review', 'test'])
const CONCURRENT_KINDS = new Set(['parallel', 'for-each'])

/** The top-level step a path belongs to, whatever the pass: `verify#2/fixes` → `verify`. */
export function phaseOf(path: string): string {
  return (path.split('/')[0] ?? path).replace(/#\d+$/, '')
}

/** Whether a step with this kind and path takes part in a shared conversation at all. */
export function sharesSession(mode: Mode | undefined, kind: string, path: string, steps: readonly Step[]): boolean {
  if (!mode || mode === 'per-step') return false
  if (mode !== 'shared' && FRESH_KINDS.has(kind)) return false
  return !insideConcurrent(path, steps)
}

/** Whether any step above this path runs its children at the same time (a parallel group, a for-each). */
function insideConcurrent(path: string, steps: readonly Step[]): boolean {
  const parts = path.split('/').map((p) => p.replace(/#\d+$/, ''))
  let level: readonly Step[] | undefined = steps
  for (const id of parts.slice(0, -1)) {
    const parent: Step | undefined = level?.find((s) => s.id === id)
    if (!parent) return false
    if (CONCURRENT_KINDS.has(parent.kind)) return true
    level = parent.steps
  }
  return false
}

/** The conversation's scope: the whole run, or one phase. */
export function sessionScope(mode: Mode | undefined, path: string): string {
  return mode === 'by-phase' ? `phase:${phaseOf(path)}` : 'run'
}

/** The last step of the same scope and provider that held a conversation: the one to continue. */
export function previousSession(
  stepRuns: readonly StepRun[],
  current: { path: string; providerId: string },
  mode: Mode | undefined,
  steps: readonly Step[]
): StepRun | undefined {
  const scope = sessionScope(mode, current.path)
  for (let i = stepRuns.length - 1; i >= 0; i--) {
    const s = stepRuns[i] as StepRun
    if (!s.agentSessionId || s.providerId !== current.providerId) continue
    if (sessionScope(mode, s.path) !== scope) continue
    if (!sharesSession(mode, s.kind, s.path, steps)) continue
    return s
  }
  return undefined
}

/** Whether a conversation has grown too large to continue. `undefined` when it has not: the reason otherwise. */
export function tooFullToContinue(context: StepRun['context']): string | undefined {
  if (!context || context.used <= 0) return undefined
  const limit = context.size > 0 ? Math.min(HANDOFF_TOKENS, Math.floor(context.size * HANDOFF_FRACTION)) : HANDOFF_TOKENS
  if (context.used < limit) return undefined
  return `Started a fresh conversation: the last one already held ${Math.round(context.used / 1000)}k tokens. This step's prompt carries what was done so far.`
}
