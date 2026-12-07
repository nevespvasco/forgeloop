import { MAX_PRESET_NAME_CHARS } from '@shared/domain-helpers'
import { PRESET_LABELS } from '@shared/model-presets'

/** The name problem, if any: empty, too long, already used by a built-in or saved preset. */
export function presetNameProblem(name: string, taken: readonly string[]): string | undefined {
  const trimmed = name.trim()
  if (trimmed === '') return 'Give the preset a name.'
  if (trimmed.length > MAX_PRESET_NAME_CHARS) return `Use at most ${MAX_PRESET_NAME_CHARS} characters.`
  const lower = trimmed.toLowerCase()
  if (taken.some((t) => t.toLowerCase() === lower) || Object.values(PRESET_LABELS).some((l) => l.toLowerCase() === lower)) return 'A preset with this name already exists.'
  return undefined
}
