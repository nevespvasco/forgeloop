/**
 * Choosing values for an agent's session configuration options (ADR-0055). The agent lists what it offers (models, modes,
 * thinking levels) and the app picks from that list by meaning: it never sends a value the agent did not list.
 */
import { z } from 'zod'

const ValueSchema = z.looseObject({ value: z.string().max(200), name: z.string().max(200).optional() })
const GroupSchema = z.looseObject({ options: z.array(ValueSchema).max(200) })
const OptionSchema = z.looseObject({
  id: z.string().min(1).max(200),
  name: z.string().max(200).optional(),
  category: z.string().max(100).nullish(),
  type: z.string().optional(),
  currentValue: z.unknown().optional(),
  options: z.array(z.union([ValueSchema.extend({ options: z.undefined().optional() }), GroupSchema])).max(200).optional()
})

export interface ConfigOption {
  id: string
  category?: string
  current?: string
  values: { value: string; name: string }[]
}

/** The select options an agent listed, flattened and capped. Anything else (booleans, unknown shapes) is ignored. */
export function parseConfigOptions(raw: unknown): ConfigOption[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, 50).flatMap((item): ConfigOption[] => {
    const parsed = OptionSchema.safeParse(item)
    if (!parsed.success || parsed.data.type === 'boolean') return []
    const values = (parsed.data.options ?? []).flatMap((o) => ('options' in o && Array.isArray(o.options) ? o.options : [o as z.infer<typeof ValueSchema>]))
    return [
      {
        id: parsed.data.id,
        ...(parsed.data.category ? { category: parsed.data.category } : {}),
        ...(typeof parsed.data.currentValue === 'string' ? { current: parsed.data.currentValue } : {}),
        values: values.map((v) => ({ value: v.value, name: v.name ?? v.value }))
      }
    ]
  })
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9.]+/g, ' ').trim()

/**
 * The value to set for a category, or `undefined` when the agent offers nothing that fits. `wanted` are ids or names in order
 * of preference; an exact match on the value id or name comes first, then a name that contains the wanted text.
 */
export function pickConfigValue(options: readonly ConfigOption[], category: string, wanted: readonly string[]): { configId: string; value: string; name: string } | undefined {
  const option = options.find((o) => o.category === category)
  if (!option) return undefined
  for (const want of wanted.map(norm).filter(Boolean)) {
    const exact = option.values.find((v) => norm(v.value) === want || norm(v.name) === want)
    if (exact) return { configId: option.id, value: exact.value, name: exact.name }
  }
  for (const want of wanted.map(norm).filter(Boolean)) {
    const part = option.values.find((v) => norm(v.value).includes(want) || norm(v.name).includes(want))
    if (part) return { configId: option.id, value: part.value, name: part.name }
  }
  return undefined
}

/** What each of the app's difficulty tiers means for an agent's thinking level. */
export const THOUGHT_LEVEL_WORDS: Record<'fast' | 'balanced' | 'strong', readonly string[]> = {
  fast: ['low', 'minimal', 'none', 'off'],
  balanced: ['medium', 'normal', 'default', 'mid'],
  strong: ['high', 'xhigh', 'max']
}

/** The agent mode a step kind asks for, when the agent has one. */
export const MODE_WORDS: Partial<Record<string, readonly string[]>> = { plan: ['plan'] }
