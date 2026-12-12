/**
 * Notion shapes the intake of tasks uses (ADR-0085, still read by the autonomous edition). Zod-free.
 */

/** A person of the Notion workspace who can be chosen as "me" (ADR-0085). */
export interface NotionUser {
  id: string
  name: string
  email?: string
}

/** The properties of the board database that autopilot's filter can use, for the pickers in the project's settings. */
export interface NotionBoardInfo {
  title: string
  /** People properties: where the assignee is. */
  people: string[]
  /** Status and select properties, with the values each can take. */
  statuses: { name: string; type: 'status' | 'select'; options: string[] }[]
}
