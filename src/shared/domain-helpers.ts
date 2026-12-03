/**
 * The runtime helpers of the domain model that do not need Zod: constants, formatting, ids, price maths.
 *
 * They live apart from `domain.ts` (which builds ~100 schemas when it is evaluated) so the renderer, which never
 * parses with those schemas, can import them without loading Zod. `domain.ts` re-exports everything here, so core
 * and main keep importing from one place. Types come from `domain.ts` with `import type`, which is erased.
 */
import type { DeviceTarget, Price, StepKind, Usage } from './domain'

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

/**
 * Command access for a CLI provider (ADR-0034). `edits` is the long-standing behaviour: the tool may edit files and
 * every shell command is refused. `allowed` also lets it run the commands in `allowed`. `all` lets it run anything.
 * Commands that start with an entry of `ask` always wait for the user, at every level.
 */
export const COMMAND_ACCESS_LEVELS = ['edits', 'allowed', 'all'] as const
export type CommandAccessLevel = (typeof COMMAND_ACCESS_LEVELS)[number]

/** Command prefixes that wait for the user's answer unless they remove them. Shipped as a starting point, not a fence. */
export const DEFAULT_ASK_COMMANDS: readonly string[] = [
  'git push',
  'git reset --hard',
  'git clean',
  'rm -rf',
  'rm -r',
  'sudo',
  'curl',
  'wget',
  'gh',
  'ssh',
  'scp',
  'npm publish',
  'pnpm publish',
  'yarn publish',
  'chmod',
  'chown'
]

/** A fresh command access: nothing allowed, the default ask-first list. A new array each time, so callers can edit it. */
export function newCommandAccess(level: CommandAccessLevel = 'edits'): { level: CommandAccessLevel; allowed: string[]; ask: string[] } {
  return { level, allowed: [], ask: [...DEFAULT_ASK_COMMANDS] }
}

export const MAX_COMMAND_PATTERNS = 100
export const MAX_COMMAND_PATTERN_CHARS = 200

/**
 * Command access is only built for the Claude CLI: its permission flags were checked against `claude --help` and it can
 * route a question to us. Other CLIs keep `editArgs` (ADR-0031).
 */
export function isClaudeCli(config: { id: string; kind: string; command?: string | undefined }): boolean {
  if (config.kind !== 'cli') return false
  if (config.id === 'claude-cli') return true
  const name = (config.command ?? '').split(/[\\/]/).pop() ?? ''
  return name.replace(/\.(exe|cmd)$/i, '') === 'claude'
}

/** A command prefix the user may list: one line, no glob or rule syntax, nothing that could widen a permission rule. */
export function isValidCommandPattern(pattern: string): boolean {
  return pattern.trim() === pattern && pattern.length > 0 && pattern.length <= MAX_COMMAND_PATTERN_CHARS && !/[\n\r\0()*]/.test(pattern)
}

/** "Chromium (headless)", "Android emulator Pixel_8", "iOS simulator iPhone 16": how a device target reads in the UI and in errors. */
export function describeTarget(target: DeviceTarget): string {
  switch (target.kind) {
    case 'browser':
      return `${target.browser === 'webkit' ? 'WebKit' : target.browser === 'firefox' ? 'Firefox' : 'Chromium'} (${target.headless ? 'headless' : 'headed'})`
    case 'android':
      return `Android emulator ${target.avd}${target.headless ? ' (headless)' : ''}`
    case 'ios':
      return `iOS simulator ${target.device}${target.runtime ? ` (${target.runtime})` : ''}`
  }
}

/** Whether a kind of target can run on this operating system (iOS simulators need macOS). */
export function targetAvailableOn(kind: DeviceTarget['kind'], platform: string): boolean {
  return kind === 'ios' ? platform === 'darwin' : platform === 'linux' || platform === 'darwin'
}
