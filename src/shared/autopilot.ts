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
