import { cleanFrontmatterValue, renderFrontmatter } from './frontmatter'
import { inertForObsidian, safeNoteName } from './obsidian-markdown'

/** A note is far below the vault's own 2 MB write limit: a model's answer is text, and a longer one is cut with a said so line. */
export const OBSIDIAN_NOTE_BODY_LIMIT = 200_000

export interface ObsidianNoteInput {
  factoryName: string
  /** What the run was about: the work item's title, or the first line of its input. */
  subject: string
  runId: string
  output: string
  /** The run's start time, so a preview and the later publish build the same text. */
  startedAt: number
  /** The work item's address when it is a web address (shown as `source`). */
  sourceUrl?: string
}

export interface ObsidianNoteDraft {
  /** The file name without `.md`. */
  fileName: string
  /** The whole note: header, then the model's answer made inert, then the footer. */
  text: string
  truncated: boolean
}

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/**
 * The note a run's result becomes (ADR-0102). Pure, so the preview in the renderer's mock and the core write the same bytes.
 * The model's text goes through `inertForObsidian`; every header value is cleaned, never taken as written.
 */
export function buildObsidianNote(input: ObsidianNoteInput): ObsidianNoteDraft {
  const day = isoDay(input.startedAt)
  const subject = cleanFrontmatterValue(input.subject.split('\n')[0] ?? '', 120)
  const fileName = safeNoteName(`${day} ${cleanFrontmatterValue(input.factoryName, 60)} - ${subject}`)
  const fields: Record<string, string> = {
    'created-by': 'forgeloop',
    run: cleanFrontmatterValue(input.runId, 80),
    factory: cleanFrontmatterValue(input.factoryName, 120) || 'factory',
    date: day
  }
  if (input.sourceUrl && /^https?:\/\//i.test(input.sourceUrl)) fields['source'] = cleanFrontmatterValue(input.sourceUrl, 300)
  const output = input.output.trim()
  const truncated = output.length > OBSIDIAN_NOTE_BODY_LIMIT
  const shown = truncated ? `${output.slice(0, OBSIDIAN_NOTE_BODY_LIMIT)}\n\n… (cut to fit a note)` : output
  const body = `${inertForObsidian(shown)}\n\n---\n_Sent from Forgeloop · run ${cleanFrontmatterValue(input.runId, 80)}_\n`
  return { fileName, text: `${renderFrontmatter(fields)}\n${body}`, truncated }
}

export interface ObsidianAppendInput {
  factoryName: string
  runId: string
  output: string
  startedAt: number
}

/** What is added to the end of the note a run started from: a heading, the answer made inert, and the footer. */
export function buildObsidianAppend(input: ObsidianAppendInput): { text: string; truncated: boolean } {
  const output = input.output.trim()
  const truncated = output.length > OBSIDIAN_NOTE_BODY_LIMIT
  const shown = truncated ? `${output.slice(0, OBSIDIAN_NOTE_BODY_LIMIT)}\n\n… (cut to fit a note)` : output
  const heading = `### Forgeloop · ${cleanFrontmatterValue(input.factoryName, 80) || 'factory'} · ${isoDay(input.startedAt)}`
  const text = inertForObsidian(`${heading}\n\n${shown}`)
  return { text: `${text}\n\n_Sent from Forgeloop · run ${cleanFrontmatterValue(input.runId, 80)}_\n`, truncated }
}
