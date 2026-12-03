/**
 * The runtime helpers of the domain model that do not need Zod: constants, formatting, ids, price maths.
 *
 * They live apart from `domain.ts` (which builds ~100 schemas when it is evaluated) so the renderer, which never
 * parses with those schemas, can import them without loading Zod. `domain.ts` re-exports everything here, so core
 * and main keep importing from one place. Types come from `domain.ts` with `import type`, which is erased.
 */
import type { Price, StepKind, Usage } from './domain'

export const SCHEMA_VERSION = 1

/** In the user's list (every custom provider, and the shipped presets the user has added). */
export const isProviderAdded = (provider: { added?: boolean }): boolean => provider.added !== false

/** The providers shown in Settings → Providers and offered as the default provider. */
export const listedProviders = <T extends { added?: boolean }>(providers: readonly T[]): T[] => providers.filter(isProviderAdded)

/** Step kinds that call a model, and so can be mapped to a provider and model by a model strategy. */
export const MODEL_STEP_KINDS = ['plan', 'generate', 'review', 'refine', 'test', 'document', 'custom'] as const satisfies readonly StepKind[]

/** The `format` tag written into workflow exports and project flow files. */
export const WORKFLOW_FORMAT = 'forgeloop.workflow'
/** The tag written before the app was renamed (up to 0.3.x). Still imported, never written (ADR-0026). */
export const LEGACY_WORKFLOW_FORMAT = 'ai-factory.workflow'

export const TEMPLATE_CATEGORIES = ['build', 'fix', 'quality', 'docs'] as const

export function costOf(usage: Pick<Usage, 'inputTokens' | 'outputTokens'>, price: Price | undefined): number | undefined {
  if (!price) return undefined
  return (usage.inputTokens * price.inputPerMTok + usage.outputTokens * price.outputPerMTok) / 1_000_000
}

/** Price for a model: exact match first, then the provider's `*` fallback. */
export function priceFor(pricing: Record<string, Price> | undefined, model: string | undefined): Price | undefined {
  if (!pricing) return undefined
  return (model && pricing[model]) || pricing['*'] || undefined
}

export function formatUsd(value: number): string {
  if (value === 0) return '$0'
  return value < 0.01 ? `<$0.01` : `$${value.toFixed(value < 1 ? 3 : 2)}`
}

/** Rough token estimate (≈4 chars per token). Good enough for budgeting and display. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

export function newId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return `${prefix}_${Date.now().toString(36)}${rand}`
}
