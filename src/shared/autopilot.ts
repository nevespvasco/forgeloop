/**
 * What autopilot remembers about each task it took (ADR-0085). One record per project and work item, persisted in
 * `autopilot.json`. It is how a task is never started twice, and the only place a "Needs you" row for autopilot comes from.
 * Machine-local: never exported.
 */
import { z } from 'zod'
import { PrRefSchema } from './ci'
import { WorkItemRefSchema } from './domain'
import { AUTOPILOT_STATES } from './autopilot-helpers'
import { workItemKey } from './work'

export const AutopilotRecordSchema = z.object({
  projectId: z.string().regex(/^[\w-]+$/),
  ref: WorkItemRefSchema,
  /** The task's title when it was taken. Third-party text: shown, never used as a command or a path. */
  title: z.string().max(200).default(''),
  state: z.enum(AUTOPILOT_STATES),
  /** The run that does the work, once it exists. */
  runId: z.string().max(100).optional(),
  /** The pull request the run opened. */
  pullRequest: PrRefSchema.optional(),
  /** A fix run for failing checks that is in progress or was the last one started, in the work run's worktree (ADR-0085). */
  fixRunId: z.string().max(100).optional(),
  /** Slack was told this task is green, so it is told once. */
  notified: z.boolean().optional(),
  /** The verification categories chosen for this task (ADR-0085), frozen so a CI fix run repeats them. */
  categories: z.array(z.string().max(40)).max(12).default([]),
  /** Why it stopped, in words for the person (budget, attempts, findings left open…). */
  reason: z.string().max(500).optional(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type AutopilotRecord = z.infer<typeof AutopilotRecordSchema>

/** The identity of a record: the project and the work item, in a form that survives a different spelling of the same id. */
export function autopilotKey(projectId: string, ref: AutopilotRecord['ref']): string {
  return `${projectId}|${workItemKey(ref)}`
}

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

/** What a vault holds, for the pickers of the project's Autopilot panel (ADR-0102): folders, header fields and the values they take. */
export interface ObsidianVaultInfo {
  vaultName: string
  /** Vault-relative folders that hold notes. */
  folders: string[]
  /** Header fields found in the notes, with a few of the values each takes (cleaned, capped). */
  fields: { name: string; values: string[] }[]
  /** The scan stopped early, so the lists may be incomplete. */
  truncated: boolean
}

/** What the project's Autopilot panel shows. */
export interface AutopilotStatus {
  config: AutopilotConfigView
  /** What stops it from being switched on (or is wrong with it now), in words for the person. Empty = ready. */
  issues: string[]
  records: AutopilotRecord[]
  /** The kill switch is on: nothing starts and nothing is decided automatically. */
  paused: boolean
  lastCheckAt?: number
  nextCheckAt?: number
  /** Why the last check could not run (Notion unreachable, filter invalid…). */
  lastError?: string
}

/** The settings as the panel edits them. A structural copy of `AutopilotConfig` so this file does not import it as a value. */
export interface AutopilotConfigView {
  enabled: boolean
  source: 'notion' | 'obsidian'
  obsidian?: { vaultId: string; folder: string; statusField: string; readyValues: string[]; assigneeField: string; assigneeValue: string }
  notion?: { assigneeProperty: string; assigneeUserId: string; statusProperty: string; readyValues: string[] }
  factoryId?: string
  intervalMinutes: number
}
