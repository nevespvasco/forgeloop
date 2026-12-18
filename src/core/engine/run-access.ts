import { isUnattendedTrigger } from '@shared/domain-helpers'
import type { CommandAccess, Factory, RunTrigger } from '@shared/domain'

export interface RunAccess {
  /** The CLI provider may edit the project directly (ADR-0031, ADR-0034). */
  allowEdits: boolean
  /** What it may run besides editing; set only when `allowEdits` is, and only above the `edits` level. */
  commandAccess?: CommandAccess
}

/**
 * What a model step's CLI provider is allowed to do in the project folder (ADR-0034, which extends ADR-0031).
 *
 * - The factory's own command access wins over the provider's default. A provider that cannot do command access
 *   (anything but the Claude CLI) gets none, whatever the factory says.
 * - Attended runs (started by a person) may edit, and run commands at the chosen level.
 * - Schedule and CI runs have nobody watching, so they only propose changes. The factory can opt in
 *   (`unattendedCommandAccess`), and then they get exactly what attended runs get. The opt-in does nothing at the
 *   `edits` level: it is about commands, and turning it on never lets those runs edit files on their own.
 * - The autopilot's factories opt in at the `allowed` level, so their unattended runs edit the task's worktree (ADR-0140). The engine then
 *   narrows it: on an unattended run only `generate` and `refine` steps edit, and a file outside the folder is never allowed by a rule.
 * - The sandbox (ADR-0158), where any command runs without asking, is kept only on the autopilot's own runs: the assisted app asks
 *   (ADR-0110), so on every other trigger it is dropped and the `allowed` list applies.
 */
export function resolveRunAccess(input: {
  factory: Pick<Factory, 'commandAccess' | 'unattendedCommandAccess'>
  /** The provider's default; only meaningful when `supported`. */
  providerAccess: CommandAccess | undefined
  /** The provider can do command access at all (the Claude CLI with edit arguments). */
  supported: boolean
  trigger: RunTrigger | undefined
  hasProject: boolean
}): RunAccess {
  const { factory, providerAccess, supported, trigger, hasProject } = input
  const chosen = supported ? (factory.commandAccess ?? providerAccess) : undefined
  const access = chosen?.sandbox && trigger !== 'autopilot' ? (({ sandbox: _sandbox, ...rest }) => rest)(chosen) : chosen
  const commands = access !== undefined && access.level !== 'edits'
  const unattended = isUnattendedTrigger(trigger)
  const allowEdits = hasProject && (!unattended || (factory.unattendedCommandAccess === true && commands))
  return { allowEdits, ...(allowEdits && commands ? { commandAccess: access } : {}) }
}
