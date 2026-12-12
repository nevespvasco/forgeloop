/**
 * For-each steps (ADR-0072): read a list from an earlier output and run the same steps once per item. Zod-free, so the
 * engine, the renderer's mock and the UI apply the same rules. Items come from model output: they are hostile text,
 * used only as template values (rendered once, never re-expanded) and never as a command.
 */
import { FOR_EACH_MAX_CONCURRENCY, FOR_EACH_MAX_ITEMS } from './domain-helpers'
import type { Factory, ForEachConfig, Settings } from './domain'

/** Longest item kept, in characters. Longer ones are cut. */
export const MAX_ITEM_CHARS = 2000

export type ForEachSetting = NonNullable<Factory['forEach']>

/** Whether this factory may run for-each steps: its own choice, or the app's default when it inherits (off unless turned on). */
export function forEachEnabled(factory: Pick<Factory, 'forEach'>, settings: Pick<Settings, 'forEach'> | undefined): boolean {
  const own = factory.forEach ?? 'inherit'
  if (own === 'on') return true
  if (own === 'off') return false
  return settings?.forEach?.enabled === true
}

/** The step's limits, lowered to the app's caps and to the hard caps. */
export function effectiveLimits(config: Partial<ForEachConfig> | undefined, settings: Pick<Settings, 'forEach'> | undefined): { maxItems: number; concurrency: number } {
  const appItems = settings?.forEach?.maxItems ?? 20
  const appConcurrency = settings?.forEach?.maxConcurrency ?? 3
  const clamp = (n: number, max: number): number => Math.max(1, Math.min(Math.floor(n), max))
  return {
    maxItems: clamp(config?.maxItems ?? 10, Math.min(appItems, FOR_EACH_MAX_ITEMS)),
    concurrency: clamp(config?.concurrency ?? 3, Math.min(appConcurrency, FOR_EACH_MAX_CONCURRENCY))
  }
}

/** The first top-level JSON array in `text` (code fences and prose around it allowed), or undefined. Never throws. */
function firstJsonArray(text: string): unknown[] | undefined {
  const start = text.indexOf('[')
  if (start < 0) return undefined
  // Walk to the matching bracket, ignoring brackets inside strings.
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') inString = true
    else if (c === '[') depth++
    else if (c === ']') {
      depth--
      if (depth === 0) {
        try {
          const value: unknown = JSON.parse(text.slice(start, i + 1))
          return Array.isArray(value) ? value : undefined
        } catch {
          return undefined
        }
      }
    }
  }
  return undefined
}

function itemText(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const o = value as Record<string, unknown>
    for (const key of ['text', 'title', 'name', 'path', 'file', 'item']) if (typeof o[key] === 'string') return o[key] as string
    try {
      return JSON.stringify(value)
    } catch {
      return undefined
    }
  }
  return undefined
}

const LIST_LINE = /^\s*(?:[-*•]\s+\[[ xX]\]|[-*•]|\d{1,3}[.)]|\[[ xX]\])\s+(\S.*)$/

/**
 * Reads the items of a list: a JSON array (of strings, or objects with a `text`, `title`, `name` or `path`) when there
 * is one, else the lines that look like list entries (`- x`, `* x`, `1. x`, `- [ ] x`). Items are trimmed, control
 * characters removed, cut to `MAX_ITEM_CHARS`, empty ones and repeats dropped, and the list cut to `max`.
 */
export function parseItemList(text: string, max: number): { items: string[]; dropped: number } {
  const fromJson = firstJsonArray(text)
  // An empty array (a `- [ ] task` box, say) is not a list: fall back to the lines.
  const raw = fromJson && fromJson.length > 0 ? fromJson.map(itemText) : text.split('\n').map((line) => LIST_LINE.exec(line)?.[1])
  const seen = new Set<string>()
  const all: string[] = []
  for (const entry of raw) {
    if (entry === undefined) continue
    // eslint-disable-next-line no-control-regex
    const clean = entry.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim().slice(0, MAX_ITEM_CHARS)
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    all.push(clean)
  }
  const cap = Math.max(0, Math.floor(max))
  return { items: all.slice(0, cap), dropped: Math.max(0, all.length - cap) }
}

/** One line to name an item in titles, outputs and the approval text. */
export function itemLabel(item: string, max = 80): string {
  const first = item.split('\n')[0]?.trim() ?? ''
  return first.length > max ? `${first.slice(0, max - 1)}…` : first
}

/** What the approval shows before the copies start: how many, how many at once, and the items themselves (capped). */
export function forEachGateText(items: readonly string[], concurrency: number, dropped: number): string {
  const lines = items.slice(0, 50).map((item, i) => `${i + 1}. ${itemLabel(item, 160)}`)
  const head = `The steps inside will run ${items.length} ${items.length === 1 ? 'time' : 'times'}, once per item, up to ${concurrency} at a time.`
  const tail = dropped > 0 ? `\n\n${dropped} more ${dropped === 1 ? 'item was' : 'items were'} left out by the limit.` : ''
  return `${head}\n\n${lines.join('\n')}${tail}`
}

/** The step's output: each item with the last answer of its steps, in item order. */
export function joinItemOutputs(results: readonly { item: string; output: string; failed: boolean }[]): string {
  return results.map((r, i) => `### ${i + 1}. ${itemLabel(r.item)}${r.failed ? ' (failed)' : ''}\n${r.output}`).join('\n\n')
}
