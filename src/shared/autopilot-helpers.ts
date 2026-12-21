/**
 * Zod-free parts shared by the Notion client, the vault reader and the run engine: the id pattern, the intake filters and the
 * prefix of a verification failure. Browser-safe. (The per-project autopilot of ADR-0085 is gone from the assisted app,
 * ADR-0110; the autonomous edition reads Notion and vaults through these.)
 */
import { obsidianFolderProblem } from './obsidian-helpers'

/** "Ready" statuses a filter may list. A handful is plenty, and the value goes into the request body. */
export const AUTOPILOT_MAX_READY_VALUES = 10
/** Notion ids (users, pages): 32 hex digits, with or without dashes. A plain character class, so it cannot backtrack. */
export const NOTION_ID_PATTERN = /^[0-9a-fA-F-]{32,36}$/

/** A run that fails because the verification categories did not all pass starts its error with this, so the task can say why. */
export const VERIFICATION_ERROR_PREFIX = 'Verification did not pass'
/** A run that stopped because a reviewer gave no usable answer (ADR-0122). It does not start like the line above: the code was not found wrong. */
export const UNJUDGED_ERROR_PREFIX = 'Verification could not be judged'

/**
 * In the error of a verified loop that stopped because a check could not start: an address it needs was taken on the machine
 * (ADR-0169). Fixed words, so the edition can tell it from code that failed, without asking a model.
 */
export const ADDRESS_IN_USE_MARK = 'an address it needs is already in use on this machine'
/** In the error of a verified loop that stopped because a command failed again after a fix that changed no file (ADR-0169). */
export const NO_CHANGE_MARK = 'the fix step changed no file'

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

/** What picks "my tasks" in a vault folder. Every part is needed, the assignee included (ADR-0109). */
export interface ObsidianIntakeFilter {
  vaultId: string
  folder: string
  statusField: string
  readyValues: readonly string[]
  assigneeField: string
  assigneeValue: string
}

/** Why an Obsidian filter cannot be used, in words for the person, or `undefined` when it is complete. */
export function obsidianFilterProblem(filter: Partial<ObsidianIntakeFilter> | undefined): string | undefined {
  if (!filter) return 'Choose the folder of the tasks, which status means "ready" and whose tasks to work on.'
  if (!filter.vaultId) return 'Choose a vault for this project first.'
  if (!filter.folder?.trim()) return 'Choose the folder of the task notes.'
  const folder = obsidianFolderProblem(filter.folder)
  if (folder) return folder
  if (!filter.statusField?.trim()) return 'Choose the status field.'
  const ready = (filter.readyValues ?? []).filter((v) => v.trim())
  if (ready.length === 0) return 'Choose at least one status that means "ready".'
  if (ready.length > AUTOPILOT_MAX_READY_VALUES) return `Choose at most ${AUTOPILOT_MAX_READY_VALUES} ready statuses.`
  if (!filter.assigneeField?.trim()) return 'Choose the field that holds the assignee.'
  if (!filter.assigneeValue?.trim()) return 'Say whose tasks to work on: Forgeloop cannot tell which notes are yours.'
  return undefined
}

/** A name from a note's header as it is compared: `[[Ada Lovelace|Ada]]` and `Ada Lovelace` are the same person, in any case. */
export function normalizeAssignee(text: string): string {
  const inner = text.trim().replace(/^\[{1,2}/, '').replace(/\]{1,2}$/, '')
  return (inner.split('|')[0] ?? '').normalize('NFC').trim().toLowerCase()
}
