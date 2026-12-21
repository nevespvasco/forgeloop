import type { Condition, Step, StepRun, Usage } from '@shared/domain'
import { ConditionError, evaluateTextCondition } from '@shared/condition-helpers'
import type { ResolvedSkill } from '@shared/skills'
import type { ResolvedProvider } from './engine'

/** Reviewer "reject with feedback" re-runs of one step. */
export const MAX_REJECT_RETRIES = 5

/** A model step's output is kept (and sent to the UI) up to this many characters; a runaway stream cannot grow without bound. */
export const MAX_STEP_OUTPUT_CHARS = 2_000_000
/** Longest agent reasoning kept in one event. */
export const MAX_TOOL_CALLS = 200
export const MAX_IMAGES = 3
export const MAX_IMAGE_BYTES = 1_500_000
export const MAX_EVENT_TEXT = 20_000
export const OUTPUT_TRUNCATED_NOTE = '\n\n[Output truncated: the model produced more than the limit kept for one step.]'

export const FEEDBACK_SUFFIX = '\n\nReviewer feedback on the previous attempt:\n{{feedback}}\n\nPrevious attempt:\n{{rejected}}'
export const DEFAULT_COMMAND_TIMEOUT_SEC = 300
/** UI tests on an emulator take far longer than a unit test: a device step's tests get this long unless the step says otherwise. */
export const DEFAULT_DEVICE_TEST_TIMEOUT_SEC = 1200

export class Stop extends Error {
  constructor(
    readonly status: 'failed' | 'cancelled',
    message: string,
    /** A check that could not run or did not pass, not a fault of the run: inside a verified loop it is that round's failing verdict (ADR-0121). */
    readonly asVerdict = false
  ) {
    super(message)
  }
}

/**
 * Output tokens a model step may use on the Anthropic API. Steps that write whole files get room for them: a reply that hits
 * the limit now fails the step (it used to be accepted half written), so the limit has to fit real answers. Short kinds keep the
 * old limit. Nothing is spent unless the model writes that much.
 */
export const OUTPUT_TOKENS_DEFAULT = 8192
export const OUTPUT_TOKENS_CODE = 16384
export const outputTokensFor = (kind: Step['kind']): number =>
  kind === 'generate' || kind === 'refine' || kind === 'test' || kind === 'custom' ? OUTPUT_TOKENS_CODE : OUTPUT_TOKENS_DEFAULT

export const ZERO: Usage = { inputTokens: 0, outputTokens: 0 }

export const addUsage = (a: Usage, b: Partial<Usage>): Usage => {
  const cost = a.costUsd === undefined && b.costUsd === undefined ? undefined : (a.costUsd ?? 0) + (b.costUsd ?? 0)
  const sum = (x: number | undefined, y: number | undefined): number | undefined => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0))
  const cacheRead = sum(a.cacheReadTokens, b.cacheReadTokens)
  const cacheWrite = sum(a.cacheWriteTokens, b.cacheWriteTokens)
  const turns = sum(a.turns, b.turns)
  const measured = (['cacheWrite5mTokens', 'cacheWrite1hTokens', 'durationMs', 'apiDurationMs'] as const).map((key) => [key, sum(a[key], b[key])] as const)
  const firstRead = a.firstCacheReadTokens ?? b.firstCacheReadTokens
  return {
    inputTokens: a.inputTokens + (b.inputTokens ?? 0),
    outputTokens: a.outputTokens + (b.outputTokens ?? 0),
    ...(cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
    ...(turns !== undefined ? { turns } : {}),
    ...Object.fromEntries(measured.filter(([, value]) => value !== undefined)),
    ...(firstRead !== undefined ? { firstCacheReadTokens: firstRead } : {}),
    ...(cost !== undefined ? { costUsd: cost } : {})
  }
}

/** "$0.52" / "$0.50"; adds digits when two different amounts would otherwise print the same. */
export function formatBudgetPair(spent: number, max: number): [string, string] {
  for (const digits of [2, 3, 4, 6]) {
    const a = spent.toFixed(digits)
    const b = max.toFixed(digits)
    if (a !== b) return [`$${a}`, `$${b}`]
  }
  return [`$${spent}`, `$${max}`]
}

/* ------------------------------ conditions ------------------------------- */

export const clip = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n)}…` : s)

/** Evaluate a step's text `when`. A source with no output is "not met" (with a reason). An unusable regex throws a failing `Stop`. */
export function evaluateCondition(when: Condition, previous: string, outputs: ReadonlyMap<string, string>, gateAnswers?: ReadonlyMap<string, string>): { pass: boolean; reason?: string } {
  try {
    return evaluateTextCondition(when, previous, outputs, gateAnswers)
  } catch (error) {
    if (error instanceof ConditionError) throw new Stop('failed', error.message)
    throw error
  }
}

/** Whether `{{name}}` appears in `text`: the lazily computed blocks are only built when something uses them. */
export const mentionsText = (text: string, name: string): boolean => new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}`).test(text)

/* --------------------------------- engine -------------------------------- */

/** Per-call execution context: which signal governs a step, and whether it belongs to a parallel group. */
export interface Ctx {
  signal: AbortSignal
  group?: { siblingStopped: boolean }
  /** Inside a loop pass past the loop's `escalateAfter`: model steps resolve as `strong` (ADR-0037). */
  escalate?: boolean
  /** Inside a pass of a verified loop (`stopWhenVerified`): a failing step that verifies a category becomes a failing verdict (ADR-0121). */
  verified?: boolean
  /** Inside one copy of a for-each step (ADR-0072), or one pass of a slice loop with a ledger (ADR-0133): the item, as plain text for `{{each}}`. */
  each?: { text: string; index: number; total: number; done?: string; todo?: string }
  /** Inside one copy of a for-each step: the outputs of this copy's steps, read before the run's, so copies never see each other's. */
  scope?: Map<string, string>
}


export interface Judgement {
  outcome: 'yes' | 'no' | 'unsure' | 'unavailable'
  probability?: number
  reason?: string
}

/** Runs one model or command step (including reviewer retries). Returns the new `previous`. */
/** What `runLeaf` has by the time a step is produced. */
export interface ProduceCall {
  step: Step
  stepRun: StepRun
  /** The literal command of a command step (never rendered). */
  command: string | undefined
  /** A `changedSpecs` command step (ADR-0156): the program and arguments to run instead of `sh -c <command>`. */
  argv?: { file: string; args: string[] }
  resolved: ResolvedProvider | undefined
  system: string
  skills: ResolvedSkill[]
  previous: string
  iteration: number | undefined
  ctx: Ctx
}

/** Base64 of some bytes, without Node's `Buffer`, so the engine can run in a browser too. */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}
