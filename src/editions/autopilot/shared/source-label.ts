import type { TaskSource } from './types'

/** How a task source is called on screen. One table, so a new source cannot be shown as another one (ADR-0109). */
const LABELS: Record<TaskSource['kind'], string> = { linear: 'Linear', notion: 'Notion', obsidian: 'Obsidian' }

export const sourceLabel = (kind: TaskSource['kind']): string => LABELS[kind]

/** The setup checklist's line about the source: a vault has no connection to make, it is switched on. */
export const sourceCheckLabel = (kind: TaskSource['kind']): string => `${LABELS[kind]} is ${kind === 'obsidian' ? 'switched on' : 'connected'}`
