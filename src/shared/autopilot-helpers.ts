/**
 * Zod-free parts shared by the Notion client and the run engine: the id pattern, the intake filter check and the prefix of a
 * verification failure. Browser-safe. (The per-project autopilot of ADR-0085 is gone from the assisted app, ADR-0109; the
 * autonomous edition reads Notion through `NotionClient` and uses these.)
 */

/** "Ready" statuses a filter may list. A handful is plenty, and the value goes into the request body. */
export const AUTOPILOT_MAX_READY_VALUES = 10
/** Notion ids (users, pages): 32 hex digits, with or without dashes. A plain character class, so it cannot backtrack. */
export const NOTION_ID_PATTERN = /^[0-9a-fA-F-]{32,36}$/

/** A run that fails because the verification categories did not all pass starts its error with this, so the task can say why. */
export const VERIFICATION_ERROR_PREFIX = 'Verification did not pass'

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
