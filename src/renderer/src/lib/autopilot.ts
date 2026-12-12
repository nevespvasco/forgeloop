import type { AutopilotConfigView, AutopilotRecord } from '@shared/autopilot'
import { isActiveAutopilotState, obsidianFilterProblem } from '@shared/autopilot-helpers'

type State = AutopilotRecord['state']

/** What a task's state means to the person, and whether it needs them. */
export const AUTOPILOT_STATE: Record<State, { label: string; tone: 'info' | 'success' | 'warning' | 'error'; needsYou: boolean }> = {
  running: { label: 'Working on it', tone: 'info', needsYou: false },
  'waiting-checks': { label: 'Waiting for checks', tone: 'info', needsYou: false },
  green: { label: 'Checks are green', tone: 'success', needsYou: false },
  'not-good-enough': { label: 'Not good enough', tone: 'warning', needsYou: true },
  failed: { label: 'Failed', tone: 'error', needsYou: true },
  'gave-up': { label: 'Gave up on the checks', tone: 'warning', needsYou: true }
}

/** The tasks autopilot has stopped on and a person should look at, newest first. */
export function autopilotNeedsYou(records: readonly AutopilotRecord[]): AutopilotRecord[] {
  return records.filter((r) => AUTOPILOT_STATE[r.state].needsYou).sort((a, b) => b.updatedAt - a.updatedAt)
}

export const autopilotActive = (records: readonly AutopilotRecord[]): AutopilotRecord | undefined => records.find((r) => isActiveAutopilotState(r.state))

/** Whether the filter is complete enough to ask the app to switch autopilot on (the app checks it again). */
export function filterComplete(config: AutopilotConfigView): boolean {
  if (config.source === 'obsidian') return config.obsidian !== undefined && obsidianFilterProblem(config.obsidian) === undefined && Boolean(config.factoryId)
  const n = config.notion
  return Boolean(n && n.assigneeProperty && n.assigneeUserId && n.statusProperty && n.readyValues.length > 0 && config.factoryId)
}
