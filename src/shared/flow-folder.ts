/**
 * A workflow kept as a folder (ADR-0143): `flow.json` plus one Markdown file per non-empty prompt or system prompt, so a change to a
 * prompt reads as a change to text in a pull request. Pure and browser-safe: the core does the confined reading and writing, the mock
 * keeps the files in memory.
 *
 * A file name never comes from a step id (an id has no pattern and may hold `/`, `..` or `.`): it is the step's position plus a slug of
 * its title, deduplicated. Only the `{ "file": "prompts/…" }` reference in `flow.json` links a prompt to its file.
 */

export const FLOW_PROMPTS_DIR = 'prompts'
/** What a reference may name: a Markdown file directly in `prompts/`. */
export const FLOW_PROMPT_FILE = /^prompts\/[a-z0-9][a-z0-9.-]{0,119}\.md$/
/** Most prompt files one flow folder may reference. */
export const MAX_FLOW_PROMPT_FILES = 400
/** Most characters of all prompt files of one flow together. */
export const MAX_FLOW_PROMPT_CHARS = 4 * 1024 * 1024

const TEXT_FIELDS = ['prompt', 'system'] as const

interface StepLike {
  title?: unknown
  prompt?: unknown
  system?: unknown
  steps?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function slugOf(title: unknown): string {
  const raw = typeof title === 'string' ? title.toLowerCase() : ''
  const slug = raw
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return slug || 'step'
}

/**
 * Splits a stable export envelope (already portable) into `flow.json` and its prompt files. Every non-empty `prompt` and `system` of
 * every step, nested ones included, moves to a file; empty ones stay as `""` in place.
 */
export function splitFlowFolder(envelope: Record<string, unknown>): { flowJson: string; files: Map<string, string> } {
  const files = new Map<string, string>()
  const copy = structuredClone(envelope)
  const factory = copy.factory
  const walk = (steps: unknown, position: string[]): void => {
    if (!Array.isArray(steps)) return
    steps.forEach((step: unknown, index) => {
      if (!isRecord(step)) return
      const here = [...position, String(index + 1).padStart(2, '0')]
      const base = `${here.join('-')}-${slugOf((step as StepLike).title)}`
      for (const field of TEXT_FIELDS) {
        const text = step[field]
        if (typeof text !== 'string' || text === '') continue
        let name = `${FLOW_PROMPTS_DIR}/${base}${field === 'system' ? '.system' : ''}.md`
        for (let n = 2; files.has(name); n++) name = `${FLOW_PROMPTS_DIR}/${base}-${n}${field === 'system' ? '.system' : ''}.md`
        files.set(name, text.endsWith('\n') ? text : `${text}\n`)
        // The file always ends with a newline; `trailingNewline: false` says the prompt itself did not, so the round trip is exact.
        step[field] = text.endsWith('\n') ? { file: name } : { file: name, trailingNewline: false }
      }
      walk(step.steps, here)
    })
  }
  if (isRecord(factory)) walk(factory.steps, [])
  return { flowJson: JSON.stringify(copy, null, 2) + '\n', files }
}

/** Every prompt file `flow.json` references, in order, or why the references cannot be used. */
export function flowFileReferences(raw: unknown): { ok: true; files: string[] } | { ok: false; error: string } {
  const files: string[] = []
  let error: string | undefined
  const walk = (steps: unknown, path: string): void => {
    if (!Array.isArray(steps) || error) return
    steps.forEach((step: unknown, index) => {
      if (!isRecord(step) || error) return
      for (const field of TEXT_FIELDS) {
        const value = step[field]
        if (!isRecord(value)) continue
        const file = value.file
        if (typeof file !== 'string' || !FLOW_PROMPT_FILE.test(file)) {
          error = `${path}.${index}.${field}: a prompt file must be prompts/<name>.md`
          return
        }
        if (!files.includes(file)) files.push(file)
      }
      walk(step.steps, `${path}.${index}.steps`)
    })
  }
  if (isRecord(raw) && isRecord(raw.factory)) walk(raw.factory.steps, 'factory.steps')
  if (error) return { ok: false, error }
  if (files.length > MAX_FLOW_PROMPT_FILES) return { ok: false, error: `More than ${MAX_FLOW_PROMPT_FILES} prompt files.` }
  return { ok: true, files }
}

/**
 * Puts the prompt files' text back in place of their references. The text is only ever data: it is not rendered here, and it goes
 * through the same import (and the same untrusting rules) as any workflow file.
 */
export function joinFlowFolder(raw: unknown, texts: ReadonlyMap<string, string>): { ok: true; envelope: unknown } | { ok: false; error: string } {
  const refs = flowFileReferences(raw)
  if (!refs.ok) return refs
  let total = 0
  for (const file of refs.files) {
    const text = texts.get(file)
    if (text === undefined) return { ok: false, error: `${file} is missing from the workflow folder.` }
    total += text.length
  }
  if (total > MAX_FLOW_PROMPT_CHARS) return { ok: false, error: 'The prompt files of this workflow are too large.' }
  const copy = structuredClone(raw)
  const walk = (steps: unknown): void => {
    if (!Array.isArray(steps)) return
    for (const step of steps) {
      if (!isRecord(step)) continue
      for (const field of TEXT_FIELDS) {
        const value = step[field]
        if (!isRecord(value) || typeof value.file !== 'string') continue
        const text = texts.get(value.file) ?? ''
        step[field] = value.trailingNewline === false && text.endsWith('\n') ? text.slice(0, -1) : text
      }
      walk(step.steps)
    }
  }
  if (isRecord(copy) && isRecord(copy.factory)) walk(copy.factory.steps)
  return { ok: true, envelope: copy }
}
