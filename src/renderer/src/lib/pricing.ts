import type { Price } from '@shared/domain'

export const FALLBACK_MODEL = '*'

export interface PriceRow {
  /** Model id, or `*` for the fallback price. */
  model: string
  /** USD per million input tokens, as typed. */
  input: string
  output: string
}

export interface PriceRowErrors {
  model?: string
  input?: string
  output?: string
}

export interface ParsedPricing {
  /** Undefined when there are no filled rows (the provider is unpriced). */
  pricing: Record<string, Price> | undefined
  /** Errors by row index. */
  errors: Record<number, PriceRowErrors>
  valid: boolean
}

export function rowsFromPricing(pricing: Record<string, Price> | undefined): PriceRow[] {
  const entries = Object.entries(pricing ?? {})
  const named = entries.filter(([model]) => model !== FALLBACK_MODEL)
  const fallback = entries.filter(([model]) => model === FALLBACK_MODEL)
  return [...named, ...fallback].map(([model, p]) => ({ model, input: String(p.inputPerMTok), output: String(p.outputPerMTok) }))
}

const isBlank = (row: PriceRow): boolean => row.model.trim() === '' && row.input.trim() === '' && row.output.trim() === ''

function parsePrice(text: string, label: string): { value?: number; error?: string } {
  const trimmed = text.trim()
  if (trimmed === '') return { error: `${label} price is required.` }
  if (!/^[+-]?(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(trimmed)) return { error: `${label} price must be a number.` }
  const value = Number(trimmed)
  if (!Number.isFinite(value) || value < 0) return { error: `${label} price cannot be negative.` }
  return { value }
}

/** Validates the pricing table: a model per row (unique), non-negative numbers for input and output. Blank rows are ignored. */
export function parsePriceRows(rows: readonly PriceRow[]): ParsedPricing {
  const errors: Record<number, PriceRowErrors> = {}
  const pricing: Record<string, Price> = {}
  const seen = new Map<string, number>()
  rows.forEach((row, index) => {
    if (isBlank(row)) return
    const rowErrors: PriceRowErrors = {}
    const model = row.model.trim()
    if (model === '') rowErrors.model = 'Enter a model id, or * for any other model.'
    else if (seen.has(model)) rowErrors.model = `“${model}” is listed twice.`
    else seen.set(model, index)
    const input = parsePrice(row.input, 'Input')
    const output = parsePrice(row.output, 'Output')
    if (input.error) rowErrors.input = input.error
    if (output.error) rowErrors.output = output.error
    if (Object.keys(rowErrors).length > 0) errors[index] = rowErrors
    else pricing[model] = { inputPerMTok: input.value as number, outputPerMTok: output.value as number }
  })
  const valid = Object.keys(errors).length === 0
  return { pricing: Object.keys(pricing).length > 0 ? pricing : undefined, errors, valid }
}
