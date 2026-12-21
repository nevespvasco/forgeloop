import type { Step } from '@shared/domain'

/**
 * When is it worth asking a provider to cache the start of a prompt? A cache write costs more than ordinary input (1.25x on the
 * Anthropic API) and only pays back when the same start is read again, by the SAME model, before the cache expires (5 minutes).
 * So the engine looks ahead through the steps the run is going to take and caches only when such a read is planned.
 *
 * This module is the pure part: the planned order of calls, the part of a prompt that stays the same, and the rule.
 */

/** Variables whose value does not change during a run. Everything else (`previous`, `steps.*`, `iteration`, feedback) does. */
export const STABLE_VARIABLES: ReadonlySet<string> = new Set(['input', 'files', 'vault', 'memory', 'diff', 'item'])
/** Of those, the ones that are large enough to be worth caching. `input` alone is usually a few lines. */
const BLOCK_VARIABLES: ReadonlySet<string> = new Set(['files', 'vault', 'memory', 'diff', 'item'])

const VARIABLE = /\{\{\s*([A-Za-z_][\w.-]*)\s*\}\}/g

export interface StablePrefix {
  /** The template text up to (not including) the first variable that can change during the run. */
  template: string
  /** The prefix holds a large block (`files`, `memory`, `diff`, `item`), so it is long enough to matter. */
  hasBlock: boolean
}

/** The start of a prompt template that renders to the same text every time in a run. */
export function stablePrefix(prompt: string): StablePrefix {
  let hasBlock = false
  for (const match of prompt.matchAll(VARIABLE)) {
    const name = match[1] as string
    if (!STABLE_VARIABLES.has(name)) return { template: prompt.slice(0, match.index), hasBlock }
    if (BLOCK_VARIABLES.has(name)) hasBlock = true
  }
  return { template: prompt, hasBlock }
}

/** A system text is cacheable only when it has no variable that changes during the run. */
const systemIsStable = (system: string): boolean => [...system.matchAll(VARIABLE)].every((m) => STABLE_VARIABLES.has(m[1] as string))

/**
 * Two calls can share a cache entry only when the text a provider sees first is identical: system, skills, the questions and follow-ups rules,
 * then the start of the prompt. Returns undefined when this step has nothing worth caching.
 */
export function cacheKey(step: Pick<Step, 'system' | 'prompt' | 'skills' | 'askQuestions' | 'reportFollowUps' | 'reportsBase'>, factorySkills: readonly string[] | undefined): string | undefined {
  if (!systemIsStable(step.system)) return undefined
  const prefix = stablePrefix(step.prompt)
  const skills = step.skills ?? factorySkills ?? []
  if (!prefix.hasBlock && skills.length === 0) return undefined
  return JSON.stringify([step.system, [...skills].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), step.askQuestions === true, step.reportFollowUps === true, step.reportsBase === true, prefix.hasBlock ? prefix.template : ''])
}

export interface PlanSlot {
  path: string
  step: Step
  /** Inside a loop pass that escalates to the strong tier, so it may resolve to a different model. */
  escalate: boolean
  /** A child of a parallel group: it starts at the same moment as its siblings, so it cannot read what a sibling is still writing. */
  parallel: boolean
}

/** The calls of a run in the order they happen, loops unrolled to their pass limit. Disabled steps are left out. */
export function planSlots(steps: readonly Step[], prefix = '', escalate = false, parallel = false): PlanSlot[] {
  const out: PlanSlot[] = []
  for (const step of steps) {
    if (step.disabled) continue
    const path = `${prefix}${step.id}`
    if (step.kind === 'loop') {
      out.push({ path, step, escalate, parallel })
      const passes = step.maxIterations ?? 3
      for (let i = 1; i <= passes; i++)
        out.push(...planSlots(step.steps ?? [], `${path}#${i}/`, escalate || (step.escalateAfter !== undefined && i > step.escalateAfter), parallel))
    } else if (step.kind === 'parallel') {
      out.push({ path, step, escalate, parallel })
      // A staggered group (ADR-0170) starts some children after others, so they can read what the first wrote: planned like a sequence.
      out.push(...planSlots(step.steps ?? [], `${path}/`, escalate, !step.staggerSec))
    } else out.push({ path, step, escalate, parallel })
  }
  return out
}

/** What the look-ahead needs to know about the world: who is waiting for a person, and which model a later step would get. */
export interface LookAhead {
  slots: readonly PlanSlot[]
  /** A person may be asked (an attended run); with nobody to ask, gates and approvals do not take time. */
  attended: boolean
  /** Commands run without asking. */
  trustCommands: boolean
  factorySkills: readonly string[] | undefined
  /** A key for the provider and model a slot's step will get, or undefined when it cannot be resolved. */
  modelOf(slot: PlanSlot): Promise<string | undefined>
}

const MAX_LOOK = 60

/** A step where a person may take longer than the cache lives (a gate), or something unpredictable happens (a pull request). */
const holdsUp = (slot: PlanSlot, look: Pick<LookAhead, 'attended' | 'trustCommands'>): boolean => {
  const { step } = slot
  if (step.kind === 'loop' || step.kind === 'parallel') return false
  if (look.attended && step.gate !== 'none') return true
  if (step.kind === 'pull-request') return true
  if (look.attended && (step.kind === 'command' || step.kind === 'device') && !look.trustCommands) return true
  return false
}

/**
 * Whether a later call of this run reads the same start of prompt on the same model, with nothing in between that may hold the
 * run up for longer than the cache lives. Only then is a cache write worth its price.
 */
export async function readsAhead(path: string, currentModel: string, look: LookAhead): Promise<boolean> {
  const at = look.slots.findIndex((s) => s.path === path)
  if (at < 0) return false
  const me = look.slots[at] as PlanSlot
  if (me.parallel) return false
  const key = cacheKey(me.step, look.factorySkills)
  if (key === undefined) return false
  // A person approving this step's own answer comes after this call and before the next one.
  if (look.attended && me.step.gate === 'after') return false
  for (let i = at + 1; i < look.slots.length && i <= at + MAX_LOOK; i++) {
    const next = look.slots[i] as PlanSlot
    // Past a route the order is no longer known (ADR-0144): the planned call may never come.
    if (next.step.kind === 'route') return false
    if (next.step.kind !== 'loop' && next.step.kind !== 'parallel' && !next.parallel && next.step.kind !== 'command' && next.step.kind !== 'device' && next.step.kind !== 'pull-request') {
      if (look.attended && next.step.gate === 'before') return false
      if (cacheKey(next.step, look.factorySkills) === key && (await look.modelOf(next)) === currentModel) return true
    }
    if (holdsUp(next, look)) return false
  }
  return false
}
