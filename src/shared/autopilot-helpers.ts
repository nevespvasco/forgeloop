/**
 * Zod-free parts of the project autopilot (ADR-0085): constants and the rules the renderer, the core and the mock all
 * apply. Browser-safe. The schemas that use these live in `domain.ts` and `autopilot.ts`.
 */

/** Intake never polls faster than this: a database query every few minutes is not worth the traffic. */
export const AUTOPILOT_MIN_INTERVAL_MINUTES = 15
export const AUTOPILOT_DEFAULT_INTERVAL_MINUTES = 30
export const AUTOPILOT_MAX_INTERVAL_MINUTES = 24 * 60
/** "Ready" statuses a project may list. A handful is plenty, and the value goes into the request body. */
export const AUTOPILOT_MAX_READY_VALUES = 10
/** Notion ids (users, pages): 32 hex digits, with or without dashes. A plain character class, so it cannot backtrack. */
export const NOTION_ID_PATTERN = /^[0-9a-fA-F-]{32,36}$/

/** Where a task stands. `running` and `waiting-checks` hold the project's one slot; the others are final until a person retries. */
export const AUTOPILOT_STATES = ['running', 'not-good-enough', 'waiting-checks', 'green', 'failed', 'gave-up'] as const
export type AutopilotState = (typeof AUTOPILOT_STATES)[number]

export const AUTOPILOT_ACTIVE_STATES: readonly AutopilotState[] = ['running', 'waiting-checks']

export function isActiveAutopilotState(state: AutopilotState): boolean {
  return AUTOPILOT_ACTIVE_STATES.includes(state)
}

/** What picks "my tasks" in a Notion database. Every part is needed: there is no "everything recently edited" fallback. */
export interface NotionIntakeFilter {
  /** A people property of the database. */
  assigneeProperty: string
  /** The Notion user the tasks are assigned to (chosen by the person, never inferred from the token). */
  assigneeUserId: string
  /** A status or select property. */
  statusProperty: string
  /** The values of that property that mean "ready to be worked on". */
  readyValues: readonly string[]
}

/** The same Notion id in one form, so ids from the settings, the API and a page can be compared. */
export function normalizeNotionId(id: string): string {
  return id.replace(/-/g, '').toLowerCase()
}

/**
 * Why a filter cannot be used, in words for the person, or `undefined` when it is complete. Autopilot refuses to turn on,
 * and the query refuses to run, with anything less (ADR-0085).
 */
export function notionFilterProblem(filter: Partial<NotionIntakeFilter> | undefined): string | undefined {
  if (!filter) return 'Choose whose tasks to work on and which status means "ready".'
  if (!filter.assigneeProperty?.trim()) return 'Choose the people property that holds the assignee.'
  if (!filter.assigneeUserId || !NOTION_ID_PATTERN.test(filter.assigneeUserId)) return 'Choose your Notion user: Forgeloop cannot tell which tasks are yours from the token.'
  if (!filter.statusProperty?.trim()) return 'Choose the status property.'
  const ready = (filter.readyValues ?? []).filter((v) => v.trim())
  if (ready.length === 0) return 'Choose at least one status that means "ready".'
  if (ready.length > AUTOPILOT_MAX_READY_VALUES) return `Choose at most ${AUTOPILOT_MAX_READY_VALUES} ready statuses.`
  return undefined
}
