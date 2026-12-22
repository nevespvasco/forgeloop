/**
 * Failures that are not one task's (ADR-0174): the provider refuses every call, a daily limit is reached, the network is gone or the
 * project's setup cannot start any run. The next task would fail the same way, so the queue waits instead of blocking them one by one.
 *
 * Pure. The message is hostile text: it is only matched, against the app's and the providers' own wording.
 */

/** `app` holds every project; `project` holds the one whose setup failed. */
export type CauseScope = 'app' | 'project'

/** How long a held queue waits before it tries one task again. */
export const HOLD_RETRY_MS = 15 * 60_000

const APP_CODES = new Set(['auth', 'rate-limit', 'overloaded', 'network', 'timeout'])
const DAILY_LIMIT = /\bdaily (?:budget|token limit)\b|^Today's (?:budget|token limit) of /i
/** The model APIs' errors, as `providers/http.ts` words them. */
const API_ERROR = /^.{0,100}?(?:rejected the credentials \(HTTP|rate limit reached|is unavailable \(HTTP)|^Could not reach /i
/** A model CLI that failed, with a reason that would stop any other call too. */
const CLI_ERROR = /^.{0,100}?(?:exited with code \d+|reported an error)[\s\S]{0,600}?(?:invalid api key|please run \/login|not logged in|oauth token|authentication[_ ]error|credit balance|usage limit|session limit|hit your limit|rate limit|overloaded|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET)/i

/** The cause of a run that failed, read from its message: only what the provider or a daily limit says. */
export function runFailureCause(message: string): CauseScope | undefined {
  const text = message.slice(0, 2000)
  return DAILY_LIMIT.test(text) || API_ERROR.test(text) || CLI_ERROR.test(text) ? 'app' : undefined
}

/** The cause of a run that could not start. A `config` error is the project's setup, which every task of it shares. */
export function startFailureCause(code: string | undefined, message: string): CauseScope | undefined {
  if (code !== undefined && APP_CODES.has(code)) return 'app'
  if (code === 'config') return 'project'
  return runFailureCause(message)
}

export interface Holds {
  set(scope: CauseScope, projectId: string, reason: string): void
  /** Why this project waits now, or undefined. */
  of(projectId: string): string | undefined
  clear(): void
}

/** Kept in memory on purpose: opening the app again is a reason to try again. */
export function createHolds(now: () => number = Date.now): Holds {
  const held = new Map<string, { reason: string; until: number }>()
  const APP = '*'
  return {
    set(scope, projectId, reason) {
      held.set(scope === 'app' ? APP : projectId, { reason: reason.slice(0, 300), until: now() + HOLD_RETRY_MS })
    },
    of(projectId) {
      for (const key of [APP, projectId]) {
        const hold = held.get(key)
        if (hold && hold.until > now()) return hold.reason
      }
      return undefined
    },
    clear: () => held.clear()
  }
}

/** What the Work page says about a held queue: fixed words around the reason. */
export const holdNote = (reason: string): string => `The queue is waiting: ${reason} It tries again in ${HOLD_RETRY_MS / 60_000} minutes, or press Evaluate now.`
