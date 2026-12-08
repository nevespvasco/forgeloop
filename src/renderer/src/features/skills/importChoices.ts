import type { SkillImportChoice, SkillImportPreview, SkillImportResult, SkillSummary } from '@shared/skills'
import { errorMessage } from '../../lib/errors'

/** The two bridge calls an import needs; `api.skills` satisfies it. */
export interface ImportApi {
  previewImport(url: string): Promise<SkillImportResult>
  commitImport(token: string): Promise<SkillSummary>
}

export type ChoiceOutcome =
  | { status: 'saved'; name: string }
  | { status: 'skipped'; name: string }
  | { status: 'failed'; error: string }

export interface SaveOptions {
  /** Asked only when a skill with this name is already imported; saving would replace it and reset its trust. */
  confirmReplace?(preview: SkillImportPreview): boolean | Promise<boolean>
}

/** Previews one skill and saves exactly what was previewed (untrusted). Never throws. */
export async function saveChoice(api: ImportApi, choice: SkillImportChoice, options: SaveOptions = {}): Promise<ChoiceOutcome> {
  try {
    const preview = await api.previewImport(choice.url)
    if ('choices' in preview) return { status: 'failed', error: 'This folder holds several skills. Open it on its own to import them.' }
    if (preview.replaces && options.confirmReplace && !(await options.confirmReplace(preview))) return { status: 'skipped', name: preview.name }
    const saved = await api.commitImport(preview.token)
    return { status: 'saved', name: saved.name }
  } catch (e) {
    return { status: 'failed', error: errorMessage(e) }
  }
}

export interface BatchOptions extends SaveOptions {
  signal?: AbortSignal
  /** Paths to leave out, such as skills saved already. */
  skip?: ReadonlySet<string>
  onProgress?(path: string, outcome: ChoiceOutcome | 'saving', done: number, total: number): void
}

/**
 * Saves the skills one after another, never two at once (the core keeps only a few previews waiting). A failure does not stop
 * the rest; an aborted signal stops before the next one. Returns the outcome of each skill that was tried.
 */
export async function saveChoices(api: ImportApi, choices: SkillImportChoice[], options: BatchOptions = {}): Promise<Map<string, ChoiceOutcome>> {
  const todo = choices.filter((c) => !options.skip?.has(c.path))
  const outcomes = new Map<string, ChoiceOutcome>()
  for (const choice of todo) {
    if (options.signal?.aborted) break
    options.onProgress?.(choice.path, 'saving', outcomes.size, todo.length)
    const outcome = await saveChoice(api, choice, options)
    outcomes.set(choice.path, outcome)
    options.onProgress?.(choice.path, outcome, outcomes.size, todo.length)
  }
  return outcomes
}

/** "38 skills imported · 2 failed · 1 skipped" */
export function summarizeOutcomes(outcomes: Iterable<ChoiceOutcome>): string {
  const count = { saved: 0, failed: 0, skipped: 0 }
  for (const o of outcomes) count[o.status]++
  const parts = [`${count.saved} skill${count.saved === 1 ? '' : 's'} imported`]
  if (count.failed) parts.push(`${count.failed} failed`)
  if (count.skipped) parts.push(`${count.skipped} skipped`)
  return parts.join(' · ')
}
