import type { TaskSize } from './types'

const LABEL = /^autopilot:size-(s|m|l|xl)$/

/** The size a person put on a task, as one of four exact labels. Two that disagree say nothing. Labels are only compared, never put in a prompt. */
export function sizeFromLabels(labels: readonly string[] | undefined): TaskSize | undefined {
  const found = new Set((labels ?? []).map((l) => LABEL.exec(l.trim().toLowerCase())?.[1]?.toUpperCase() as TaskSize | undefined).filter(Boolean))
  return found.size === 1 ? [...found][0] : undefined
}
