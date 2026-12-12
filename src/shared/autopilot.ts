/**
 * Notion and vault shapes the task intake uses (ADR-0085, ADR-0109; still read by the autonomous edition). Zod-free.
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

/** What a vault holds, for the pickers of the project's Autopilot panel (ADR-0109): folders, header fields and the values they take. */
export interface ObsidianVaultInfo {
  vaultName: string
  /** Vault-relative folders that hold notes. */
  folders: string[]
  /** Header fields found in the notes, with a few of the values each takes (cleaned, capped). */
  fields: { name: string; values: string[] }[]
  /** The scan stopped early, so the lists may be incomplete. */
  truncated: boolean
}
