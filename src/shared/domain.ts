/**
 * Domain model for Forgeloop.
 *
 * This module is browser-safe (no Node / Electron imports) and is the single source of truth for
 * every persisted or exchanged shape: factories (workflows), steps, providers, runs and memory.
 * Zod schemas double as runtime validators for import/export and IPC boundaries.
 */
import { z } from 'zod'
import { MAX_SKILLS_PER_STEP, SkillNameSchema, DEFAULT_SKILL_BUDGET_CHARS, MAX_SKILL_BUDGET_CHARS, MIN_SKILL_BUDGET_CHARS, type SkillSource, type UsedSkill } from './skills'
import { CiSettingsSchema, type CheckRun } from './ci'
import { MAX_OTHER_CHARS, MAX_QUESTIONS, MAX_OPTIONS, type AnsweredQuestion, type StepQuestion } from './questions'
import type { FollowUp } from './follow-ups'
import type { BaseReport } from './base-check'

export * from './ci'
export * from './domain-helpers'
export * from './context-defaults'
import {
  AUTONOMY_PRESET_IDS,
  COMMAND_ACCESS_LEVELS,
  DEFAULT_ASK_COMMANDS,
  MAX_COMMAND_PATTERNS,
  MAX_ESCALATE_AFTER,
  MAX_LEVEL_DESCRIPTION_CHARS,
  MAX_LEVEL_LABEL_CHARS,
  MAX_MODEL_LEVELS,
  MAX_PRESET_NAME_CHARS,
  MAX_SAVED_PRESETS,
  MAX_TIER_REASON_CHARS,
  BUILT_IN_PRESETS,
  MODEL_STEP_KINDS,
  TEMPLATE_CATEGORIES,
  WORKFLOW_FORMAT,
  DEVICE_ACTION_NAMES,
  FOR_EACH_MAX_CONCURRENCY,
  FOR_EACH_MAX_ITEMS,
  isValidCommandPattern,
  type AppPlatform,
  type WebActionName,
  type ModelTier
} from './domain-helpers'
import { MAX_IGNORE_PATTERNS, MAX_IGNORE_PATTERN_CHARS } from './context-defaults'
import { MAX_JUDGED_QUESTION } from './condition-helpers'
import { MAX_ROUTE_VISITS, MAX_ROUTES } from './route-helpers'
import { MAX_ROLES, MAX_ROLE_SYSTEM_CHARS, ROLE_ID } from './roles-helpers'
import { MAX_RUBRIC_CHARS, MAX_SCORE_LABELS, MAX_SCORE_REASON_CHARS, MAX_SCORERS, MIN_SCORE_LABELS } from './scoring-helpers'
import { OBSIDIAN_ID_PATTERN, OBSIDIAN_MAX_VAULTS, OBSIDIAN_PATH_LIMIT, hasControlChar } from './obsidian-helpers'
import { isSafeRelativePath } from './paths'
import { VERIFICATION_CATEGORIES, MAX_VERIFICATION_ROUNDS, type RunVerification, type VerificationCategory, type VerificationSource } from './verification'

// Schemas are tiny and the renderer's strict CSP forbids eval, which Zod's JIT probes for.
z.config({ jitless: true })

/* -------------------------------------------------------------------------- */
/* Providers                                                                  */
/* -------------------------------------------------------------------------- */

export const ProviderKindSchema = z.enum(['anthropic-api', 'openai-compatible', 'cli', 'acp'])
export type ProviderKind = z.infer<typeof ProviderKindSchema>

export const PriceSchema = z.object({
  inputPerMTok: z.number().min(0),
  outputPerMTok: z.number().min(0),
  /** USD per million input tokens read from the provider's prompt cache. Unset: priced like ordinary input (never under-reports). */
  cacheReadPerMTok: z.number().min(0).optional(),
  /** USD per million input tokens written to the cache. Unset: 1.25 × the input price. */
  cacheWritePerMTok: z.number().min(0).optional()
})
export type Price = z.infer<typeof PriceSchema>

/**
 * What a CLI provider may run besides editing files (ADR-0034). Set as a default on the provider and overridden per
 * factory. `ask` always wins: a command starting with one of its entries waits for the user, at every level.
 */
const CommandPatternSchema = z.string().refine(isValidCommandPattern, 'One command per line, with no parentheses, wildcards or line breaks.')
export const CommandAccessSchema = z.object({
  level: z.enum(COMMAND_ACCESS_LEVELS).default('edits'),
  /** Command prefixes the tool may run without asking at the `allowed` level, e.g. `pnpm test`. */
  allowed: z.array(CommandPatternSchema).max(MAX_COMMAND_PATTERNS).default([]),
  /** Command prefixes that always wait for the user. An empty list asks about nothing. */
  ask: z.array(CommandPatternSchema).max(MAX_COMMAND_PATTERNS).default(() => [...DEFAULT_ASK_COMMANDS]),
  /**
   * The autopilot's runs only (ADR-0158): any command runs without asking, inside the Claude CLI's own sandbox (writes in the folder only,
   * credential files hidden, network to the package registries only). Ignored on every other run, and where no sandbox can start the
   * `allowed` list applies as before.
   */
  sandbox: z.boolean().optional()
})
export type CommandAccess = z.infer<typeof CommandAccessSchema>

/**
 * How much a run may do without a person (ADR-0052). Every group defaults to what the app did before the policy
 * existed (the `supervised` preset), so a stored factory without one behaves as it always did. Local to this machine:
 * never exported, never in a flow file or template, and reset to `supervised` on import.
 */
const PolicyPatternSchema = z.string().trim().min(1).max(200)
export const AutonomyPolicySchema = z.object({
  /** Which preset this was made from; `custom` once a switch was changed. Display only, `decide` reads the groups. */
  preset: z.enum(AUTONOMY_PRESET_IDS).default('supervised'),
  permissions: z
    .object({
      /** Command prefixes that always wait for the user. An empty list asks about nothing. */
      askFirst: z.array(CommandPatternSchema).max(MAX_COMMAND_PATTERNS).default(() => [...DEFAULT_ASK_COMMANDS]),
      /** A command the access level does not settle: ask a person, refuse, or allow. Used at the `allowed` level. */
      unmatched: z.enum(['ask', 'deny', 'allow']).default('ask'),
      /** Fetching a URL or searching the web. */
      network: z.enum(['ask', 'deny', 'allow']).default('ask'),
      /** What "always allow" remembers: nothing, the rest of the run, or (stored) this factory. */
      allowAlways: z.enum(['off', 'run']).default('off')
    })
    .default({ askFirst: [...DEFAULT_ASK_COMMANDS], unmatched: 'ask', network: 'ask', allowAlways: 'off' }),
  files: z
    .object({
      /** Where a run works: the project folder as it is, or an isolated worktree made for the run. */
      workspace: z.enum(['folder', 'worktree']).default('folder'),
      /** How an agent's file changes reach the project: shown first, applied by the app, or written directly. */
      writes: z.enum(['overlay-gate', 'overlay-auto', 'direct']).default('direct'),
      /** Paths (simple globs) whose changes always wait for a person. */
      protectedPaths: z.array(PolicyPatternSchema).max(100).default([]),
      maxFilesPerStep: z.number().int().positive().optional()
    })
    .default({ workspace: 'folder', writes: 'direct', protectedPaths: [] }),
  terminals: z
    .object({
      /** Who runs an agent's terminal commands: the agent itself, or the app (with its allow-listed environment). */
      via: z.enum(['agent', 'app']).default('agent'),
      envAllow: z.array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/i)).max(50).default([]),
      timeoutSec: z.number().int().min(1).max(86_400).default(300),
      outputLimitBytes: z.number().int().min(1024).max(10_000_000).default(1_000_000)
    })
    .default({ via: 'agent', envAllow: [], timeoutSec: 300, outputLimitBytes: 1_000_000 }),
  gates: z
    .object({
      /** `as-configured`: each step's own gate. `auto-when-checks-pass`: approve by itself once `checks` pass. `skip`: no gate. */
      steps: z.enum(['as-configured', 'auto-when-checks-pass', 'skip']).default('as-configured'),
      /** Commands (run as given, no shell) that must all succeed before an automatic approval. */
      checks: z.array(CommandPatternSchema).max(20).default([]),
      /** A pull-request step: always wait (ADR-0033), approve by itself when the checks pass, or never wait. */
      pullRequest: z.enum(['always', 'auto-when-checks-pass', 'off']).default('always'),
      /** Pushing the branch of a pull request: ask first (ADR-0021) or push by itself. */
      push: z.enum(['ask', 'auto']).default('ask')
    })
    .default({ steps: 'as-configured', checks: [], pullRequest: 'always', push: 'ask' }),
  budget: z
    .object({
      /** Stop one step once it has cost this much. Needs the provider to report cost or pricing. */
      perStepUsd: z.number().positive().optional(),
      /** Check the budget while an answer streams, not only between steps. */
      midStream: z.boolean().default(false),
      /** What an exceeded budget does: fail the run, pause it for a person, or only say so (`warn`: nothing stops). */
      onExceed: z.enum(['fail', 'pause', 'warn']).default('fail'),
      /** A `run.notice` (never a stop) every so many tokens the run has used. Unset or 0: none. */
      notifyEveryTokens: z.number().int().min(0).max(1_000_000_000).optional(),
      /** A `run.notice` (never a stop) every so many minutes the run has taken. Unset or 0: none. */
      notifyEveryMinutes: z.number().int().min(0).max(10_080).optional()
    })
    .default({ midStream: false, onExceed: 'fail' }),
  unattended: z
    .object({
      /** A question nobody is there to answer (scheduled, CI): refuse it, or leave the run waiting for a person. What the policy allows still happens. */
      whenNobody: z.enum(['deny', 'wait']).default('deny')
    })
    .default({ whenNobody: 'deny' }),
  loops: z.object({ maxIterations: z.number().int().min(1).max(1000).optional() }).default({}),
  /** For-each steps (ADR-0072): up to this many copies start without asking; 0 asks every time. Unset = the preset's value. */
  forEach: z.object({ askAbove: z.number().int().min(0).max(50) }).optional()
})
export type AutonomyPolicy = z.infer<typeof AutonomyPolicySchema>

/**
 * A configured AI backend. Secrets (API keys) are NEVER part of this object; they live in the
 * OS-backed secret store keyed by `id` and are surfaced to the UI only as `hasSecret`.
 */
export const ProviderConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: ProviderKindSchema,
  enabled: z.boolean().default(true),
  /** Short hint shown in settings (e.g. "Bring your own Anthropic key"). */
  description: z.string().default(''),
  /** API providers: base URL (no trailing slash needed). */
  baseUrl: z.string().optional(),
  /** Model used when a step does not pick one. */
  defaultModel: z.string().default(''),
  /** Suggestions shown in the model picker. Free text is always allowed. */
  models: z.array(z.string()).default([]),
  /** API providers: whether a key is mandatory (false for local servers such as Ollama). */
  requiresKey: z.boolean().default(true),
  /** CLI providers: executable name or absolute path. */
  command: z.string().optional(),
  /** CLI providers: static args. `{model}` is replaced when a model is chosen. */
  args: z.array(z.string()).default([]),
  /**
   * CLI providers: extra args that let the tool edit files in the project folder (ADR-0031). Added only on attended runs
   * that have a project folder. Empty or unset = the tool stays read-only and proposes files instead.
   */
  editArgs: z.array(z.string()).optional(),
  /** The Claude CLI: the default command access for factories that do not set their own (ADR-0034). */
  commandAccess: CommandAccessSchema.optional(),
  /** CLI providers: flag used to pass the model, e.g. `--model`. Omitted when no model chosen. */
  modelFlag: z.string().optional(),
  /** CLI providers: how the prompt is delivered. */
  promptVia: z.enum(['stdin', 'arg']).default('stdin'),
  /** CLI providers: timeout in seconds (0 = none). */
  timeoutSec: z.number().int().min(0).default(900),
  /** Price list in USD per million tokens, keyed by model id. `*` is the fallback for any model. Empty = unpriced. */
  pricing: z.record(z.string(), PriceSchema).optional(),
  /** New runs that would call this provider are refused once its estimated cost today reaches this. Needs pricing. */
  dailyBudgetUsd: z.number().positive().optional(),
  /** New runs that would call this provider are refused once its tokens today reach this. Works without pricing. */
  dailyMaxTokens: z.number().int().positive().optional(),
  /**
   * How the provider is paid for: `metered` (per token, an API key) or `subscription` (a login with rolling limits). Decides what the
   * allowance view shows and whether a cost the provider reports counts against a dollar limit (it does not on a subscription).
   */
  billing: z.enum(['metered', 'subscription']).optional(),
  /** Shipped preset (can be edited but not deleted). */
  builtin: z.boolean().default(false),
  /** Whether the provider is in the user's list. A shipped preset the user has not added yet is `false` and is offered in the Add menu. */
  added: z.boolean().optional()
})
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>

/** In the user's list (every custom provider, and the shipped presets the user has added). */
export const isProviderAdded = (provider: { added?: boolean }): boolean => provider.added !== false

/** The providers shown in Settings → Providers and offered as the default provider. */
export const listedProviders = <T extends { added?: boolean }>(providers: readonly T[]): T[] => providers.filter(isProviderAdded)

/** Provider as shown in the UI: config plus secret presence. */
export interface ProviderView extends ProviderConfig {
  hasSecret: boolean
}

export interface ProviderTestResult {
  ok: boolean
  message: string
  sample?: string
  latencyMs?: number
}

/**
 * The models a provider offers. `remote` means the configured endpoint answered; `stored` means the list is
 * the one saved with the provider (a CLI, no key yet, or the endpoint could not be reached: see `message`).
 */
export interface ModelListResult {
  ok: boolean
  models: string[]
  source: 'remote' | 'stored'
  message?: string
}

/* -------------------------------------------------------------------------- */
/* Steps & factories                                                          */
/* -------------------------------------------------------------------------- */

export const StepKindSchema = z.enum([
  'plan',
  'generate',
  'review',
  'refine',
  'test',
  'document',
  'custom',
  'loop',
  /** Runs `command` in the project folder instead of calling a model. Always needs approval unless the factory trusts commands. */
  'command',
  /** Runs its child `steps` concurrently. Does not nest. */
  'parallel',
  /** Commits the run's changes, pushes the branch and opens a GitHub pull request. Always waits for approval (ADR-0033). */
  'pull-request',
  /** Prepares an Android emulator or iOS simulator and runs the optional actions the user switched on (ADR-0036). */
  'device',
  /** Scans the project folder with the local code quality server and hands what it found to the next step (ADR-0137). Never starts the server. */
  'quality',
  /** Reads a list from an earlier output and runs its child `steps` once per item, a few at a time. Off by default (ADR-0072). */
  'for-each',
  /** Chooses the next step among its siblings by ordered conditions, forward or, a limited number of times, back (ADR-0144). No model. */
  'route'
])
export type StepKind = z.infer<typeof StepKindSchema>

export const ModelStepKindSchema = z.enum(MODEL_STEP_KINDS)
export type ModelStepKind = z.infer<typeof ModelStepKindSchema>

/** A provider and/or model picked for something. A model without a provider keeps the provider chosen further down. */
export const ModelChoiceSchema = z.object({
  providerId: z.string().min(1).max(200).optional(),
  model: z.string().min(1).max(200).optional()
})
export type ModelChoice = z.infer<typeof ModelChoiceSchema>

/** How hard a model step is (ADR-0037). */
export const ModelTierSchema = z.string().regex(/^(strong|balanced|fast|level-[\w-]{1,40})$/)
/**
 * How hard a Claude CLI step thinks (`--effort`, ADR-0135). Unset: the CLI's own default, which is the person's last `/effort` in Claude
 * Code. Output costs about five times input, so routine steps think less.
 */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export const EffortLevelSchema = z.enum(EFFORT_LEVELS)
export type EffortLevel = z.infer<typeof EffortLevelSchema>

/** A level: one of the three built-in ones (renamed) or one the user made (`level-…`). ADR-0060. */
export const ModelLevelSchema = z.object({
  id: ModelTierSchema,
  label: z.string().trim().min(1).max(MAX_LEVEL_LABEL_CHARS),
  description: z.string().trim().max(MAX_LEVEL_DESCRIPTION_CHARS).optional()
})

/** A factory's provider / model per difficulty tier: its overrides, above the provider's own tier table. */
export const TierModelsSchema = z
  .record(ModelTierSchema, ModelChoiceSchema)
  .refine((record) => Object.keys(record).length <= MAX_MODEL_LEVELS, 'Too many levels')
export type TierModels = z.infer<typeof TierModelsSchema>

/** One provider's model per tier (e.g. Claude: strong = opus, balanced = sonnet, fast = haiku). Model names only. */
export const ProviderTierTableSchema = z
  .record(ModelTierSchema, z.string().trim().min(1).max(200))
  .refine((record) => Object.keys(record).length <= MAX_MODEL_LEVELS, 'Too many levels')
export type ProviderTierTable = z.infer<typeof ProviderTierTableSchema>

/** Every provider's tier table, by provider id (Settings → Models). At most 50 providers. */
export const ProviderTierModelsSchema = z
  .record(z.string().regex(/^[\w.:-]+$/).max(200), ProviderTierTableSchema)
  .refine((record) => Object.keys(record).length <= 50, 'Too many providers')
export type ProviderTierModels = z.infer<typeof ProviderTierModelsSchema>

/** A built-in preset id (`economy`, `balanced`, `quality`) or the id of a preset the user saved (ADR-0051). */
export const ModelPresetIdSchema = z.string().regex(/^[\w-]+$/).max(60)

/** A named preset the user saved in Settings: the tier each kind of model step gets, and optionally the provider it was made for. */
export const SavedPresetSchema = z.object({
  id: z.string().regex(/^[\w-]+$/).max(60),
  name: z.string().trim().min(1).max(MAX_PRESET_NAME_CHARS),
  kindTiers: z.partialRecord(ModelStepKindSchema, ModelTierSchema),
  providerId: z.string().min(1).max(200).optional(),
  /** The provider and model of each tier. A factory on this preset follows it (the factory's own rows are ignored). */
  tierModels: TierModelsSchema.optional(),
  createdAt: z.number()
})
export type SavedPreset = z.infer<typeof SavedPresetSchema>

/**
 * `single`: every step uses the factory (or app) default unless it overrides. `by-kind` (the stored name is kept): each step's
 * difficulty tier picks the model, through the provider's tier table. Unset = `by-kind`.
 */
export const ModelStrategySchema = z.enum(['single', 'by-kind'])
export type ModelStrategy = z.infer<typeof ModelStrategySchema>

/** Human-in-the-loop gate: pause before running, or after producing output (to approve/edit it). */
export const GateSchema = z.enum(['none', 'before', 'after'])
export type Gate = z.infer<typeof GateSchema>

/** Run a step only when a previous output matches. A false condition skips the step (it does not fail the run). */
export const ConditionSchema = z.object({
  /** `previous` or the id of an earlier step. */
  source: z.string().min(1).default('previous'),
  /** `judged` asks TypeSafe a yes/no question about the output (ADR-0066); the others look at the text itself. */
  op: z.enum(['contains', 'not-contains', 'matches', 'judged']).default('contains'),
  /** Plain text (case-insensitive) or, for `matches`, a regular expression source. Unused by `judged`. */
  value: z.string().default(''),
  /** `judged` only: the question, answered yes or no about the output of `source`. */
  question: z.string().max(MAX_JUDGED_QUESTION).optional(),
  /** `judged` only: a probability of yes at or above this is a yes (default 0.7). */
  yesAbove: z.number().min(0).max(1).optional(),
  /** `judged` only: a probability of yes at or below this is a no (default 0.3). Between the two a person decides. */
  noBelow: z.number().min(0).max(1).optional(),
  /**
   * What of `source` is read (ADR-0145): its output (default), or the choice a person made at its gate. A choice is one of the step's
   * fixed `gateChoices` values, never free text, so it is safe to compare. Not with `judged`.
   */
  of: z.enum(['output', 'gate']).optional()
})
export type Condition = z.infer<typeof ConditionSchema>

/** One answer a person may pick at a step's gate (ADR-0145): a fixed value a later condition can test, and the words on the button. */
export const GateChoiceSchema = z.object({
  value: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  label: z.string().trim().min(1).max(60)
})
export type GateChoice = z.infer<typeof GateChoiceSchema>

/** Where a `route` step may send the run (ADR-0144): a sibling step's id, or `end` for the end of its list. The first route whose `when` holds wins. */
export const RouteSchema = z.object({
  to: z.string().trim().min(1).max(200),
  /** Unset: always taken. Same conditions as a step's `when`; a judged one in doubt asks a person, and with nobody there it is not taken. */
  when: ConditionSchema.optional()
})
export type Route = z.infer<typeof RouteSchema>

/** A loop stops when TypeSafe answers yes to this question about the last pass (ADR-0066). Same limits as a judged condition. */
export const JudgedStopSchema = z.object({
  question: z.string().max(MAX_JUDGED_QUESTION),
  yesAbove: z.number().min(0).max(1).optional(),
  noBelow: z.number().min(0).max(1).optional()
})
export type JudgedStop = z.infer<typeof JudgedStopSchema>

/**
 * What a `pull-request` step does (ADR-0033). The text is either rendered from templates or written by a model step
 * (its own prompt, system, provider and skills). The branch names are checked again in core; nothing here is trusted.
 */
export const PullRequestConfigSchema = z.object({
  /** `template`: `title` and `body` are rendered. `model`: the step's prompt (and skills) write them; first line = title. */
  writer: z.enum(['template', 'model']).default('template'),
  /** Title template. Default: the title of the item the run started from, else the factory name. */
  title: z.string().max(500).optional(),
  /** Description template. Default: the previous step's output. */
  body: z.string().max(60_000).optional(),
  /** Branch to merge into. Default: the branch the run started from, else the repository's default branch. */
  base: z.string().max(200).optional(),
  /** An existing local branch to push as it is (nothing is committed). Default: commit the run's changes. */
  branch: z.string().max(200).optional(),
  /** Open it as a draft. */
  draft: z.boolean().default(true),
  /**
   * What happens once it is open (ADR-0039). Following needs the app-wide "follow checks" switch too; fixing needs the
   * app-wide auto-fix switch as well. `autoFix` is reset on import, like `trustCommands`.
   */
  afterOpen: z
    .object({
      /** Follow the pull request's checks once it is open. */
      follow: z.boolean().default(false),
      /** Start a fix run when its checks fail (the fix only proposes; pushing stays user-confirmed). */
      autoFix: z.boolean().default(false),
      /** The factory that fixes failing checks. Default: this factory. */
      fixFactoryId: z.string().max(100).optional()
    })
    .optional()
})
export type PullRequestConfig = z.infer<typeof PullRequestConfigSchema>

/**
 * Where a command step runs (ADR-0035). Structured data only: the command text stays literal and approved, and
 * the target decides which device Forgeloop prepares and which environment the command gets.
 */
const DeviceTargetCommon = {
  /** Seconds allowed to boot and become ready; separate from the command's own `timeoutSec`. */
  bootTimeoutSec: z.number().int().min(10).max(900).default(240),
  /** `run` keeps the device for the rest of the run (a test → fix loop boots once); `step` releases it after the step. */
  keep: z.enum(['step', 'run']).default('run')
}
export const BrowserTargetSchema = z.object({
  kind: z.literal('browser'),
  browser: z.enum(['chromium', 'firefox', 'webkit']).default('chromium'),
  headless: z.boolean().default(true),
  ...DeviceTargetCommon
})
export const AndroidTargetSchema = z.object({
  kind: z.literal('android'),
  /** Name of an Android Virtual Device (`emulator -list-avds`). */
  avd: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/),
  headless: z.boolean().default(true),
  coldBoot: z.boolean().default(false),
  ...DeviceTargetCommon
})
export const IosTargetSchema = z.object({
  kind: z.literal('ios'),
  /** A simulator UDID or its name (`xcrun simctl list devices`). */
  device: z.string().regex(/^\w[\w .()-]{0,99}$/),
  /** Narrows a name that exists under several runtimes, e.g. `iOS-18-2`. */
  runtime: z.string().regex(/^\w[\w.-]{0,99}$/).optional(),
  ...DeviceTargetCommon
})
export const DeviceTargetSchema = z.discriminatedUnion('kind', [BrowserTargetSchema, AndroidTargetSchema, IosTargetSchema])
export type DeviceTarget = z.infer<typeof DeviceTargetSchema>
export type DeviceKind = DeviceTarget['kind']

/** The devices a Device step can prepare: emulators and simulators. (A browser needs no step: the test runner starts it.) */
export const MobileTargetSchema = z.discriminatedUnion('kind', [AndroidTargetSchema, IosTargetSchema])
export type MobileTarget = z.infer<typeof MobileTargetSchema>

/**
 * Free-text fields of a device step (an app id, a path, a link, a scheme) only have a length cap here, on purpose: a draft
 * that is half typed must still save, like an empty command does. Nothing reads them before they are checked: `deviceConfigIssues`
 * (domain-helpers) applies the strict patterns when the step runs, before its approval and before any device boots, and the
 * drivers check them again before a tool sees them. The device itself is picked from a list, so its names are strict here.
 */
const Text = (max: number) => z.string().max(max)

/**
 * What a `device` step does (ADR-0036). The step prepares `target` and then runs whichever actions have their setting
 * present, in a fixed order: uninstall, install, clear data, launch, open a link, run tests, take a screenshot.
 * Nothing is required: a step with no actions just gets the device ready for the steps after it.
 * No part of it becomes shell text: values go to tools as separate arguments.
 */
export const DeviceStepConfigSchema = z.object({
  platform: z.enum(['android', 'ios']).default('android'),
  /** The emulator or simulator, with how it boots. Unset until the user picks one; the step then fails with a clear message. */
  target: MobileTargetSchema.optional(),
  /** Package name (Android) or bundle id (iOS), used by launch, reinstall and clear data. */
  appId: Text(200).optional(),
  /** Install an `.apk` (Android) or `.app` (iOS) from the project folder. */
  install: z
    .object({
      /** Path inside the project folder. Resolved again in core (realpath, no symbolic links) before use. */
      path: Text(500),
      /** Uninstall the app first, so the install starts from nothing. */
      reinstall: z.boolean().default(false),
      /** Start with no saved data (Android: `pm clear` after the install; iOS: an uninstall first). */
      clearData: z.boolean().default(false)
    })
    .optional(),
  /** Start the app (`appId`). `activity` picks one screen; unset opens the launcher activity. */
  launch: z.object({ activity: Text(200).optional() }).optional(),
  /** Open a web link or an app deep link on the device. */
  openUrl: z.object({ url: Text(2000) }).optional(),
  /** Run the project's UI tests on the device: Gradle connected tests (Android) or `xcodebuild test` (iOS). */
  test: z
    .object({
      android: z
        .object({
          module: Text(200).default('app'),
          task: Text(100).default('connectedDebugAndroidTest')
        })
        .optional(),
      ios: z
        .object({
          /** The `.xcworkspace` or `.xcodeproj` inside the project folder. */
          container: Text(500),
          scheme: Text(100),
          testPlan: Text(100).optional()
        })
        .optional()
    })
    .optional(),
  /** Save a screenshot of the device when the other actions are done (also when a test fails). */
  screenshot: z.boolean().default(false),
  /** Seconds to wait before the screenshot, so a just-launched app is past its splash screen. Unset = none. */
  screenshotDelaySec: z.number().int().min(0).max(120).optional()
})
export type DeviceStepConfig = z.infer<typeof DeviceStepConfigSchema>
export type DeviceActionName = (typeof DEVICE_ACTION_NAMES)[number]

/**
 * The web part of a "Run the app" step (ADR-0065): start the project's dev server, wait until it answers, open it and
 * optionally take a screenshot. `command` is literal text split into a program and arguments; no shell ever sees it.
 * Like the device fields it only has length caps here (a half-typed draft saves); `webConfigIssues` is the strict check.
 */
export const WebRunConfigSchema = z.object({
  /** The dev server's command line, like `npm run dev`. Run in the project folder, as a program with arguments. */
  command: Text(500).default(''),
  /** Where the app answers. Only this computer (`localhost`, `127.0.0.1`): checked when the step runs and again before it opens. */
  url: Text(2000).default('http://localhost:3000'),
  /** How long to wait for the first answer before the step fails. */
  readyTimeoutSec: z.number().int().min(5).max(600).default(60),
  /** How long the server lives: until this step ends, until the run ends, or until the user stops it. */
  keep: z.enum(['step', 'run', 'until-stopped']).default('until-stopped'),
  /** Open the address in the user's browser once it answers (attended runs only). */
  open: z.boolean().default(true),
  /** Save a screenshot of the page with the run. */
  screenshot: z.boolean().default(false),
  /** Seconds to wait before the screenshot, so the page can finish drawing. */
  screenshotDelaySec: z.number().int().min(0).max(120).optional(),
  /**
   * Fail when something already answers at the address and this run did not start it, instead of using it (ADR-0121). A check that must
   * see this run's own code sets it; a person's own server stays reused by default. Such a server is never stopped.
   */
  refuseReuse: z.boolean().optional()
})
export type WebRunConfig = z.infer<typeof WebRunConfigSchema>

/**
 * Where a step (or a project's Run app action) runs the app: any of the three. A platform is on when its key is present,
 * like the device actions. The Android and iOS blocks are the Device step's settings; their `platform` is fixed by the key.
 */
export const AppRunConfigSchema = z.object({
  web: WebRunConfigSchema.optional(),
  android: DeviceStepConfigSchema.optional(),
  ios: DeviceStepConfigSchema.optional()
})
export type AppRunConfig = z.infer<typeof AppRunConfigSchema>

/** What one action of a Device step did (audit trail; also shown in the run view). */
export interface DeviceActionResult {
  action: DeviceActionName | WebActionName
  /** Which platform of a "Run the app" step the action ran on. Unset on a step saved before steps could run several. */
  platform?: AppPlatform
  ok: boolean
  ms: number
  /** A short note: what failed, or what was skipped and why. */
  detail?: string
}

/** A screenshot a Device step saved with its run. `name` is the file name inside the run's folder. */
export interface ScreenshotRef {
  name: string
  bytes: number
}

/** A named role (ADR-0146): set once on the factory, taken by model steps through `roleId`. What a step sets itself wins. */
export const RoleSchema = z.object({
  id: z.string().regex(ROLE_ID),
  title: z.string().min(1).max(60),
  /** Instructions every step with this role starts with; the step's own are added after them. */
  system: z.string().max(MAX_ROLE_SYSTEM_CHARS).optional(),
  skills: z.array(SkillNameSchema).max(MAX_SKILLS_PER_STEP).optional(),
  tier: ModelTierSchema.optional(),
  effort: EffortLevelSchema.optional(),
  providerId: z.string().optional(),
  model: z.string().optional()
})
export type Role = z.infer<typeof RoleSchema>

const BaseStepSchema = z.object({
  /** Model steps: the factory role this step takes (ADR-0146). Its settings fill what the step leaves unset. */
  roleId: z.string().regex(ROLE_ID).optional(),
  /** A classifying step only: of the categories the model chose, keep just these. Empty keeps none, so only rules and the diff widen the checks. */
  classifyKeeps: z.array(z.enum(VERIFICATION_CATEGORIES)).max(VERIFICATION_CATEGORIES.length).optional(),
  /** A verification suite (ADR-0085): the step runs only when its category is part of the run's verification, and its verdict counts toward a loop's `stopWhenVerified`. */
  verifies: z.enum(VERIFICATION_CATEGORIES).optional(),
  /** The answer of this step may hold a `verification-plan` block that adds categories to the run's verification (ADR-0085). */
  classifies: z.boolean().optional(),
  id: z.string().min(1),
  title: z.string().min(1),
  kind: StepKindSchema,
  /** Prompt template. See `renderTemplate` for variables. Unused for loop steps. */
  prompt: z.string().default(''),
  /** Optional system prompt for this step. */
  system: z.string().default(''),
  /** Overrides the factory default provider. */
  providerId: z.string().optional(),
  /** Overrides the provider's default model. */
  model: z.string().optional(),
  /** Model steps: how hard this step is. Picks the model through the tier mapping, above the kind mapping (ADR-0037). */
  tier: ModelTierSchema.optional(),
  /** Model steps on the Claude CLI: how hard it thinks (ADR-0135). Other providers ignore it. Unset: the CLI's default. */
  effort: EffortLevelSchema.optional(),
  /** A `changedSpecs` step: when the change touches the UI and no spec covers it, run the project's whole end-to-end script once per run (ADR-0167). */
  changedSpecsFallback: z.boolean().optional(),
  /** Model steps on the Claude CLI: the most turns one call may take (`--max-turns`, ADR-0166). A runaway guard, not a budget. Unset: the CLI's own. */
  maxTurns: z.number().int().min(1).max(1000).optional(),
  /** Why the step has that tier, in words. Often written by a model, so shown as plain text only. */
  tierReason: z.string().max(MAX_TIER_REASON_CHARS).optional(),
  gate: GateSchema.default('none'),
  /** Append (a truncated copy of) the output to the factory's memory when the step succeeds. */
  remember: z.boolean().default(false),
  /** Skip the step (without failing the run). */
  disabled: z.boolean().default(false),
  /** Skip the step unless this holds. */
  when: ConditionSchema.optional(),
  /** Command steps: shell command, run with `sh -c` in the project folder. NOT templated, so model output can never inject into it. */
  command: z.string().optional(),
  /** Command steps: a non-zero exit code is recorded in the output instead of failing the run (for test → fix loops). */
  allowFailure: z.boolean().optional(),
  /**
   * Command steps (ADR-0156): run `command` as an argument vector, never through a shell, with the end-to-end specs the run's change adds or
   * changes appended as arguments. The list comes from git, filtered by `shared/changed-specs.ts` and checked on disk; with none, the step
   * is skipped. `command` must be plain tokens (a listed test script and its `--`), and the step takes no device target.
   */
  changedSpecs: z.boolean().optional(),
  /** Command steps: seconds before the process group is killed (default 300). */
  timeoutSec: z.number().int().min(1).max(3600).optional(),
  /** Model steps: seconds one model call may take on the wall clock, time spent waiting for a person not counted (ADR-0125). Unset = the default for the kind on an unattended run, none on an attended one. */
  maxDurationSec: z.number().int().min(60).max(86_400).optional(),
  /** Command steps: the device (browser, Android emulator, iOS simulator) the command runs against. Unset = this machine, as before. */
  target: DeviceTargetSchema.optional(),
  /**
   * Model steps: names of skills inlined into the system prompt. Unset = use the factory's `skills`; `[]` = none.
   * Names only: an export carries references, never skill content. Never applies to command, loop or parallel steps.
   */
  skills: z.array(SkillNameSchema).max(MAX_SKILLS_PER_STEP).optional(),
  /**
   * Model steps: the model may stop the run to ask the person questions with suggested answers (ADR-0061). The run only stops
   * when the model asked something. Never applies to command, device, pull-request, loop or parallel steps.
   */
  askQuestions: z.boolean().optional(),
  /**
   * Model steps: the model is asked to stay within the step and write other work it notices in a `followups` block, which the run
   * keeps for a person to act on later (ADR-0084). Never applies to command, device, pull-request, loop or parallel steps.
   */
  reportFollowUps: z.boolean().optional(),
  /**
   * Model steps of an Autopilot run: the model is asked to check that the code the task is about is on the run's base, and a valid
   * `base-check` block stops the run before anything else happens (ADR-0138). Only the edition's factory builder sets it; it does
   * nothing in an attended run.
   */
  reportsBase: z.boolean().optional(),
  /** With `askQuestions`, when nobody can answer (a scheduled or CI run): `recommended` answers with the model's suggestions, `wait` keeps the run paused. */
  whenNobodyAnswers: z.enum(['wait', 'recommended']).optional(),
  /** Pull-request steps only: how the pull request is written and what it is made from. */
  pullRequest: PullRequestConfigSchema.optional(),
  /** Device steps only: the emulator or simulator to prepare and what to do on it. */
  device: DeviceStepConfigSchema.optional(),
  /** "Run the app" steps (device kind): the platforms to run on. Takes the place of `device`, which older steps still carry. */
  app: AppRunConfigSchema.optional(),
  /**
   * The step's own `gate` opens only when this holds (ADR-0145): on the input for a `before` gate, on the step's output for an `after`
   * gate (`previous` then means that output). Text conditions only. Gates the app always opens (commands, untrusted skills, a pull
   * request) are not affected.
   */
  gateWhen: ConditionSchema.optional(),
  /** At the step's gate, a person picks one of these instead of a plain approve (2 to 5). Never settled by a policy (ADR-0145). */
  gateChoices: z.array(GateChoiceSchema).min(2).max(5).optional(),
  /** Route steps only (ADR-0144): the ordered choices. */
  routes: z.array(RouteSchema).max(MAX_ROUTES).optional(),
  /** Route steps only: where to go when no route is taken: a sibling id or `end`. Unset: the next step. */
  otherwise: z.string().trim().min(1).max(200).optional(),
  /** Route steps only: how many times this step may send the run back to the same earlier step (default 2). Past it the run fails. */
  maxVisits: z.number().int().min(1).max(MAX_ROUTE_VISITS).optional()
})

export interface Step extends z.infer<typeof BaseStepSchema> {
  /** Loop steps only: number of times the body may run. */
  maxIterations?: number
  /** Loop steps only: stop early when any body output contains this text (case-insensitive). */
  stopWhen?: string
  /** Loop steps only: every verification suite of the run's selected categories passes in the same pass, else the run fails (ADR-0085). */
  stopWhenVerified?: boolean
  /** Loop steps only: stop when TypeSafe says yes to a question about the last pass; doubt asks a person (ADR-0066). */
  stopWhenJudged?: JudgedStop
  /** Loop steps only: from pass `escalateAfter + 1` on, the body's model steps use the `strong` tier (ADR-0037). */
  escalateAfter?: number
  /**
   * Loop steps only: the id of an earlier step whose output lists the slices to build, one per pass (ADR-0133). The engine keeps the
   * ledger: each pass gets the next slice as `{{each}}`, a slice is done when the loop's command step passes, and the loop stops when
   * every slice is done. A list it cannot read leaves the loop as it was.
   */
  itemsFrom?: string
  /** Loop steps: the body, run in order every iteration. Parallel steps: the children, run concurrently. For-each: the body, run per item. None nests. */
  steps?: Step[]
  /** For-each steps only: where the list comes from and how many copies may run (ADR-0072). */
  forEach?: ForEachConfig
  /**
   * Parallel steps only: the first child of each tier starts at once and the others of that tier this many seconds later, or as soon as it
   * ends, so they can read the cache it wrote instead of each writing their own. Unset: all start at once.
   */
  staggerSec?: number
}

export const ForEachConfigSchema = z.object({
  /** `previous` (the output just before) or the id of an earlier step whose output holds the list. */
  source: z.string().trim().min(1).max(120).default('previous'),
  maxItems: z.number().int().min(1).max(FOR_EACH_MAX_ITEMS).default(10),
  concurrency: z.number().int().min(1).max(FOR_EACH_MAX_CONCURRENCY).default(3),
  /** `continue`: a failed item is recorded and the others go on. `stop`: the first failure stops the rest. */
  onItemFail: z.enum(['continue', 'stop']).default('continue'),
  /** Optional cost cap for one item's steps, in USD. */
  perItemMaxUsd: z.number().positive().max(1000).optional()
})
export type ForEachConfig = z.infer<typeof ForEachConfigSchema>

export const StepSchema: z.ZodType<Step, z.input<typeof BaseStepSchema> & Record<string, unknown>> =
  BaseStepSchema.extend({
    maxIterations: z.number().int().min(1).max(MAX_VERIFICATION_ROUNDS).optional(),
    stopWhen: z.string().optional(),
    stopWhenVerified: z.boolean().optional(),
    stopWhenJudged: JudgedStopSchema.optional(),
    escalateAfter: z.number().int().min(1).max(MAX_ESCALATE_AFTER).optional(),
    itemsFrom: z.string().trim().min(1).max(120).optional(),
    steps: z.lazy(() => z.array(StepSchema)).optional(),
    forEach: ForEachConfigSchema.optional(),
    staggerSec: z.number().int().min(1).max(30).optional()
  }) as never

/** A list of ignore patterns: bounded, because it comes from settings, imports and the UI. */
const IgnorePatternsSchema = z.array(z.string().trim().min(1).max(MAX_IGNORE_PATTERN_CHARS)).max(MAX_IGNORE_PATTERNS)

export const ContextConfigSchema = z.object({
  /** Absolute path of the project folder the factory works on. */
  projectPath: z.string().optional(),
  /** Relative files / folders / simple globs (`src/**\/*.ts`) injected as `{{files}}`. */
  include: z.array(z.string()).default([]),
  /** Extra ignore patterns on top of the built-in defaults (node_modules, .git, build output...). */
  exclude: z.array(z.string()).default([]),
  /** Built-in / app-wide ignore patterns this factory switches off (ADR-0030). Credential patterns never arrive here from an import. */
  disabledDefaults: IgnorePatternsSchema.optional(),
  /** Hard cap for the whole `{{files}}` block, in bytes. */
  maxBytes: z.number().int().min(1024).max(2_000_000).default(60_000),
  /** Include a directory tree overview before file contents. */
  includeTree: z.boolean().default(true)
})
export type ContextConfig = z.infer<typeof ContextConfigSchema>

export const BudgetSchema = z.object({
  /** Stop the run (as failed) once its estimated cost exceeds this. Needs provider pricing. */
  maxCostUsd: z.number().positive().optional(),
  /** Stop the run once total tokens exceed this. */
  maxTokens: z.number().int().positive().optional()
})
export type Budget = z.infer<typeof BudgetSchema>

export const ScheduleSchema = z.object({
  enabled: z.boolean().default(false),
  kind: z.enum(['interval', 'daily']).default('daily'),
  /** `interval`: minutes between runs (5 – 10080). */
  everyMinutes: z.number().int().min(5).max(10_080).optional(),
  /** `daily`: local time `HH:MM`. */
  at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  /** Task text used for every scheduled run. */
  input: z.string().default('')
})
export type Schedule = z.infer<typeof ScheduleSchema>

/**
 * Where a run's work happens (ADR-0033). `folder`: the project folder as it is. `branch`: a new branch there.
 * `worktree`: a new branch in its own git worktree, so the user's checkout is left alone.
 */
export const WorkspaceConfigSchema = z.object({
  mode: z.enum(['folder', 'branch', 'worktree']).default('folder'),
  /** Branch name pattern. Fixed tokens only, never template-rendered: `{factory}`, `{item}`, `{date}`, `{run}`. */
  branchPattern: z.string().max(120).optional(),
  /** `worktree` mode: absolute folder the worktrees are made in. Machine-specific, so never exported. */
  worktreeRoot: z.string().max(1000).optional(),
  /** `branch` and `worktree` mode: the branch the new one starts from, instead of where the project is now. Only a local branch name. */
  baseBranch: z.string().max(120).optional()
})
export type WorkspaceConfig = z.infer<typeof WorkspaceConfigSchema>

/**
 * A project the user saved: a folder with the settings that belong to it (what the model sees, where a run works).
 * One file per project in the data folder. Machine-specific (it holds an absolute path), so it is never exported.
 * Model, budget and skills are not here: they stay in the app-wide defaults (ADR-0042).
 */
export const ProjectSchema = z.object({
  id: z.string().regex(/^[\w-]+$/),
  name: z.string().trim().min(1).max(80),
  /** Absolute path of the project folder. */
  path: z.string().min(1).max(1000),
  context: ContextConfigSchema.omit({ projectPath: true }).default({ include: [], exclude: [], maxBytes: 60_000, includeTree: true }),
  workspace: WorkspaceConfigSchema.optional(),
  /** Templates suggested for this project (shipped or custom ids). Only orders and suggests: any template works anywhere. */
  templateIds: z.array(z.string().min(1).max(120)).max(200).default([]),
  /** Set when the project is archived: hidden from the sidebar, its factories do not run. Never exported (ADR-0044). */
  archivedAt: z.number().optional(),
  /** What the "Run app" action starts (ADR-0065). Holds a command, so it is machine-local like the path and never exported. */
  runApp: AppRunConfigSchema.optional(),
  /** The Obsidian vault this project uses (ADR-0109), one of `settings.integrations.obsidian.vaults`. Machine-local, never exported. */
  obsidianVaultId: z.string().regex(OBSIDIAN_ID_PATTERN).optional(),
  /**
   * What `{{vault}}` shows from that vault: vault-relative files, folders or simple globs and a byte cap. Like the project's files
   * (ADR-0046) it belongs to the project, not to a factory. Read-only; hidden folders and credential files are never included.
   */
  obsidianContext: z
    .object({
      include: z.array(z.string().max(200)).max(50).default([]),
      maxBytes: z.number().int().min(1024).max(2_000_000).default(60_000)
    })
    .optional(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type Project = z.infer<typeof ProjectSchema>

/** One label of a scorer (ADR-0147): a fixed word the model may answer, and what it is worth. */
// Loose enough that a draft saves while it is typed; `scorerProblem` is the strict check, and a scorer that fails it is not run.
export const ScoreLabelSchema = z.object({
  value: z.string().max(30),
  score: z.number().min(0).max(1),
  description: z.string().max(200).optional()
})

/**
 * A rubric scorer (ADR-0147). After a run ends, `sampling` per cent of its runs are shown to a cheap model, which answers with one
 * label. 0 (the default, and what an import sets) means off. Nothing starts from a score.
 */
export const ScorerSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  name: z.string().max(60),
  /** The step whose answer is judged; unset = the last step that answered. */
  stepId: z.string().optional(),
  rubric: z.string().max(MAX_RUBRIC_CHARS),
  labels: z.array(ScoreLabelSchema).min(MIN_SCORE_LABELS).max(MAX_SCORE_LABELS),
  passingScore: z.number().min(0).max(1).default(0.5),
  sampling: z.number().int().min(0).max(100).default(0)
})
export type Scorer = z.infer<typeof ScorerSchema>

export const FactorySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(''),
  /** Template this factory was created from, if any. */
  templateId: z.string().optional(),
  /** The version of that template the factory was made from or last updated to (ADR-0149). Unset = 1. */
  templateVersion: z.number().int().min(1).optional(),
  /** Default provider for steps without an override. */
  providerId: z.string().optional(),
  model: z.string().optional(),
  /** Whether step kinds pick their own provider / model (see `resolveStepModel`). Unset behaves as `by-kind`. */
  modelStrategy: ModelStrategySchema.optional(),
  /** The preset the steps' tiers were last set from (ADR-0051). Unset = `balanced`. A saved preset's id never leaves this machine in an export. */
  modelPreset: ModelPresetIdSchema.optional(),
  /** This factory's provider / model per difficulty tier; wins over the provider's tier table in Settings (ADR-0037). */
  tierModels: TierModelsSchema.optional(),
  /**
   * Agent conversations across steps (ADR-0055), for ACP agents and the Claude CLI (ADR-0132): one per step (default), one for the whole
   * run, shared except for review and test steps, or `by-phase`: shared like `by-kind` but only inside one top-level step.
   */
  sessions: z.enum(['per-step', 'shared', 'by-kind', 'by-phase']).optional(),
  /** ACP agents that take images get the screenshots of the previous device step with their prompt (ADR-0056). */
  attachScreenshots: z.boolean().optional(),
  context: ContextConfigSchema.default({
    include: [],
    exclude: [],
    maxBytes: 60_000,
    includeTree: true
  }),
  /** Placeholder shown in the task box when running. */
  inputHint: z.string().default(''),
  steps: z.array(StepSchema).default([]),
  /** Named roles the steps take (ADR-0146). They travel with the factory like its steps. */
  roles: z.array(RoleSchema).max(MAX_ROLES).optional(),
  /** Rubric scorers (ADR-0147). They travel, but an import switches every one off (`sampling: 0`). */
  scorers: z.array(ScorerSchema).max(MAX_SCORERS).optional(),
  budget: BudgetSchema.optional(),
  /** Command steps run without asking first. Never imported: a freshly imported factory always starts untrusted. */
  trustCommands: z.boolean().optional(),
  /** This factory's command access for CLI providers; unset = the provider's default (ADR-0034). Never imported or exported. */
  commandAccess: CommandAccessSchema.optional(),
  /** CI-started and scheduled runs get the same command access as attended ones. Off unless the user turns it on; never imported or exported. */
  unattendedCommandAccess: z.boolean().optional(),
  /** For-each steps in this factory: `inherit` follows Settings (off by default). Imports always go back to `inherit` (ADR-0072). */
  forEach: z.enum(['inherit', 'on', 'off']).optional(),
  /** What this factory's runs may do without a person (ADR-0052); unset = the app's default, then `supervised`. Never imported or exported. */
  autonomy: AutonomyPolicySchema.optional(),
  /** Runs while the app is open. Imports always start with the schedule disabled. */
  schedule: ScheduleSchema.optional(),
  /** Skills used by every model step that does not set its own `skills`. Names only. */
  skills: z.array(SkillNameSchema).max(MAX_SKILLS_PER_STEP).optional(),
  /** This factory may use the user's own skills (`~/.claude/skills`). Never exported; imports always reset it. */
  allowUserSkills: z.boolean().optional(),
  /** Where runs work: the project folder, a new branch, or a new worktree. Unset = the project folder. */
  workspace: WorkspaceConfigSchema.optional(),
  /** The saved project this factory belongs to (ADR-0043). Never exported or imported. */
  projectId: z.string().regex(/^[\w-]+$/).optional(),
  /** The task this factory is for, kept with it. Never part of a template. */
  task: z.string().max(100_000).optional(),
  /** Set when the factory is archived: hidden from the sidebar, not scheduled, cannot start a run. Never exported (ADR-0044). */
  archivedAt: z.number().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  pinned: z.boolean().default(false)
})
export type Factory =z.infer<typeof FactorySchema>

/** Export / import envelope. Provider secrets and project paths are never exported. */
export const FactoryExportSchema = z.object({
  format: z.literal(WORKFLOW_FORMAT),
  schemaVersion: z.number().int().min(1),
  exportedAt: z.number(),
  factory: FactorySchema
})
export type FactoryExport = z.infer<typeof FactoryExportSchema>

export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number]

/**
 * A template the user saved from one of their own factories. One file per template in the data folder.
 * Only the reusable shape is kept: no project path, trust, schedule, budget or pin (see `core/templates/custom.ts`).
 */
export const CustomTemplateSchema = z.object({
  id: z.string().regex(/^[\w-]+$/),
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).default(''),
  category: z.enum(TEMPLATE_CATEGORIES).default('build'),
  inputHint: z.string().default(''),
  /** Context settings without the project folder (a template is not tied to a machine or a project). */
  context: ContextConfigSchema.omit({ projectPath: true }).partial().optional(),
  steps: z.array(StepSchema).default([]),
  /** Skill names the factory used by default (names only; content and trust stay local). */
  skills: z.array(SkillNameSchema).max(MAX_SKILLS_PER_STEP).optional(),
  /** How the factory picks models: the strategy and the per-kind and per-tier choices it was made with (ADR-0045). */
  modelStrategy: ModelStrategySchema.optional(),
  modelPreset: ModelPresetIdSchema.optional(),
  tierModels: TierModelsSchema.optional(),
  /** Set when this template stands in for a shipped one the user edited: the shipped id. "Restore original" deletes it. */
  replaces: z.string().regex(/^[\w-]+$/).optional(),
  /** Goes up by one each time the template's steps are saved again (ADR-0149). A shipped template is version 1. */
  version: z.number().int().min(1).default(1),
  /** The named roles its steps take (ADR-0146), so a factory made from it keeps them. */
  roles: z.array(RoleSchema).max(MAX_ROLES).optional(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type CustomTemplate = z.infer<typeof CustomTemplateSchema>

/** What the user may edit about a saved template. */
export const CustomTemplatePatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(500).optional(),
  category: z.enum(TEMPLATE_CATEGORIES).optional()
})
export type CustomTemplatePatch = z.infer<typeof CustomTemplatePatchSchema>

export interface FactoryTemplate {
  id: string
  name: string
  description: string
  category: TemplateCategory
  /** True for a template the user saved; only those can be edited or deleted. */
  custom?: boolean
  /** Short list of what happens, for the gallery card. */
  outline: string[]
  inputHint: string
  /** Blueprint used to create a factory (no ids/timestamps yet). */
  steps: Step[]
  context?: Partial<ContextConfig>
  /** Model choices and skills the template carries (templates the user saved or edited; shipped ones leave them open). */
  modelStrategy?: ModelStrategy
  modelPreset?: string
  tierModels?: TierModels
  skills?: string[]
  /** For a template of yours that stands in for a shipped one: the shipped template's id. */
  replaces?: string
  /** The template's version (ADR-0149); absent = 1. */
  version?: number
  /** Named roles its steps take (ADR-0146). */
  roles?: Role[]
  /** Offer "use a skill if one is available" for these steps (ids, possibly nested). The user picks; nothing loads silently. */
  skillHint?: { label: string; keywords: string[]; stepIds: string[] }
  /** Several of those, for a template that can use more than one skill (one picker each). Wins over `skillHint` when both are set. */
  skillHints?: { label: string; keywords: string[]; stepIds: string[] }[]
}

/* -------------------------------------------------------------------------- */
/* Runs                                                                       */
/* -------------------------------------------------------------------------- */

export type RunStatus =
  | 'running'
  | 'awaiting-approval'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export type StepRunStatus =
  | 'pending'
  | 'running'
  | 'awaiting-approval'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'cancelled'

/** Where a step's provider / model came from. Most specific first. */
export type ModelLayer = 'step' | 'run' | 'factory-tier' | 'factory' | 'app' | 'auto'

export interface ModelSourceInfo {
  /** The layer that picked the provider. */
  provider: ModelLayer
  /** The layer that picked the model, or `provider-default` when the provider's own default applies. */
  model: ModelLayer | 'provider-tier' | 'tier-suggested' | 'provider-default'
  /** The difficulty tier the step resolved with, when it had one (its own, or `strong` from escalation). */
  tier?: ModelTier
  /** The tier came from a loop escalating, not from the step. */
  escalated?: boolean
  /** The step had no tier of its own: the tier its kind usually needs was used. */
  tierFromKind?: boolean
  /** Mappings that were skipped (provider missing or disabled) or did not apply, in words. */
  notes?: string[]
}

export interface Usage {
  /** All input tokens, cached ones included. The cache fields below are parts of this number, never added to it. */
  inputTokens: number
  outputTokens: number
  /** Of `inputTokens`, how many were read from the provider's prompt cache. Unset when the provider reported none. */
  cacheReadTokens?: number
  /** Of `inputTokens`, how many were written to the provider's prompt cache. Unset when the provider reported none. */
  cacheWriteTokens?: number
  /** How many turns a CLI agent took inside one call (its own tool rounds). Unset when the provider does not say; it explains a call that costs much more than its prompt. */
  turns?: number
  /** Of `cacheWriteTokens`, how many were written to the five-minute and to the one-hour cache. Only when the provider says. */
  cacheWrite5mTokens?: number
  cacheWrite1hTokens?: number
  /** How long the calls took, and how much of that was spent waiting for the model. Only when the provider says. */
  durationMs?: number
  apiDurationMs?: number
  /** What the first request of the first call read from the cache: whether it started warm. Never added up. */
  firstCacheReadTokens?: number
  /** Estimated USD. Undefined when no step had pricing; steps without pricing are left out of the sum. */
  costUsd?: number
}

/** One tool call a CLI provider asked permission for during a model step (`gate: 'command'`). The text is the tool's own, so untrusted. */
export interface ApprovalCommand {
  /** The tool the CLI wants to use, e.g. `Bash`. */
  tool: string
  /** What it wants to run: the whole shell command, or the other input. Never cut: one too long to show is refused instead (ADR-0034). */
  text: string
  /** The policy would remember an "always allow" answer for the rest of the run (ADR-0052): the UI offers the button. */
  canAlways?: boolean
}

/**
 * The kinds of approval gate. `condition` (ADR-0066) asks a person about a judged condition TypeSafe was unsure about or
 * could not answer: approving runs the step (or stops the loop), rejecting skips it (or lets the loop go on).
 */
export type ApprovalGateKind = 'before' | 'after' | 'command' | 'condition'

export interface LoopEnd {
  /** `items`: every slice of the ledger was built (ADR-0133). `held`: everything had passed and a last review disagreed, so a person decides (ADR-0176). */
  reason: 'stop-text' | 'judged' | 'verified' | 'limit' | 'completed' | 'items' | 'held'
  /** Passes that ran. */
  iterations: number
  /** The stop text the loop was set to wait for, when there was one. */
  stopText?: string
  /** The question a `judged` stop was set to wait for, when there was one. */
  stopQuestion?: string
  /** A `held` loop: what each check that did not agree said. Model text, capped: shown as plain text only. */
  held?: { category: VerificationCategory; findings: string[] }[]
}

export interface StepRun {
  /** Unique within a run: `stepId` or `loopId#2/stepId` (iteration number after #). */
  path: string
  stepId: string
  title: string
  kind: StepKind
  iteration?: number
  status: StepRunStatus
  /** Set while `status` is `awaiting-approval`. */
  gate?: ApprovalGateKind
  /** Set while a `command` gate is open: what the CLI provider asked to run (ADR-0034). */
  pendingCommand?: ApprovalCommand
  /** Set while an `after` gate waits for answers: the questions the model asked (ADR-0061). */
  questions?: StepQuestion[]
  /** Rounds of questions the person has answered in this step. */
  questionRounds?: number
  /**
   * What the model was last sent after the person answered its questions (their answers, and its own earlier text). Kept on the
   * step so a resumed run goes on from those answers instead of asking again (ADR-0074).
   */
  answeredReview?: { feedback: string; rejected: string }
  /** Work the model left out of this step and wrote down (ADR-0084), with what a person did with each. Only from the accepted answer. */
  followUps?: FollowUp[]
  /** The wrong base this step reported (ADR-0138): checked for shape only. The app checks it with git before anything uses it. */
  baseReport?: BaseReport
  /** A `changedSpecs` command step (ADR-0156): the spec files it was given, as checked before it ran. The pull request lists them. */
  specs?: string[]
  /** Set while a gate with choices waits (ADR-0145): what the person may pick. */
  choices?: GateChoice[]
  /** The choice a person made at this step's gate (ADR-0145): one of the step's `gateChoices` values. */
  gateAnswer?: string
  /** Route steps (ADR-0144): where the run went: a sibling step id, `end`, or `next`. A resume follows it instead of deciding again. */
  routedTo?: string
  /** The plan an ACP agent last reported for this step. */
  plan?: AgentPlanEntry[]
  /** An ACP agent's own id of the session this step used, so a resumed run can continue it (ADR-0055). */
  agentSessionId?: string
  /** Things the app could not set on the agent's session, or how the session started. Shown on the step. */
  agentNotes?: string[]
  /**
   * How full the agent's context window was at its last report. `compactWindow`: the context the Claude CLI may fill before it compacts
   * the conversation, for this model (ADR-0133); unset when the provider does not compact.
   */
  context?: { used: number; size: number; compactWindow?: number }
  /** Times the Claude CLI compacted this step's conversation (ADR-0133). */
  compactions?: number
  /** The tool calls of an ACP agent (ADR-0054) or of the Claude CLI (ADR-0180) in this step, last known state of each. */
  toolCalls?: AgentToolCall[]
  /** Files an ACP agent wrote through the app, kept as proposals: applied through the same path as answer files (ADR-0009). */
  staged?: StagedFile[]
  providerId?: string
  providerName?: string
  model?: string
  /** Model steps: which layer chose the provider and the model (step override, kind mapping, default…). */
  modelSource?: ModelSourceInfo
  /** Model steps: the effort the Claude CLI was asked for (ADR-0135); unset when none was. */
  effort?: EffortLevel
  /** Model steps: the turn limit the Claude CLI was asked for (ADR-0166); unset when none was. */
  maxTurns?: number
  /** The fully rendered prompt actually sent (audit trail). */
  prompt?: string
  /** Model steps: the instructions sent with `prompt`, rendered, with the skills and the app's own rules (audit trail, ADR-0180). Absent on a run from before it was kept. */
  systemPrompt?: string
  output: string
  error?: string
  startedAt?: number
  finishedAt?: number
  usage?: Usage
  /** Model steps: what filled the prompt, in estimated tokens (the step's words, files, memory, diff, skills…). */
  promptParts?: { source: 'instructions' | 'task' | 'files' | 'vault' | 'memory' | 'diff' | 'item' | 'previous' | 'earlier-steps' | 'feedback' | 'system' | 'skills'; tokens: number }[]
  /** Why a step was skipped (`when` was false, or it was disabled). */
  skipReason?: string
  /** Loops: why it stopped repeating. `limit` means the stop text never appeared, so the loop may not have converged. */
  loopEnd?: LoopEnd
  /**
   * Slice loops (`itemsFrom`, ADR-0133): the slices read from the plan and which are built. Model text, capped: shown as plain text only.
   * `failedChecks`: slices that ran out of passes with the project's checks still failing.
   */
  ledger?: { items: { title: string; text: string }[]; done: number[]; failedChecks: number[]; attempts: number[] }
  /** For-each steps: how many items the list had, how many finished, failed, and were left out by the cap. */
  forEach?: { total: number; done: number; failed: number; dropped: number }
  /** Command steps: the command that ran (audit trail). */
  command?: string
  /** Command steps: process exit code (null if killed). */
  exitCode?: number | null
  /** Command and device steps: the device the step ran on. */
  device?: DeviceUse
  /** "Run the app" steps: every device the step prepared (`device` is the first). */
  devices?: DeviceUse[]
  /** "Run the app" steps: the dev server the web part started or found. */
  web?: WebUse
  /** Device steps: what each action did, in order. */
  deviceActions?: DeviceActionResult[]
  /** Device steps: the screenshots saved with the run. */
  screenshots?: ScreenshotRef[]
  /** How many times a reviewer rejected the output and asked for a retry. */
  retries?: number
  /** Model steps: the skills inlined into this step's system prompt (name, source, content hash). */
  skills?: UsedSkill[]
  /** Model steps: the CLI provider was allowed to edit the project folder directly (ADR-0031). */
  cliEdits?: boolean
  /** Model steps: the CLI provider could also run commands: only the listed ones (`allowed`) or any (`all`), minus the ask-first list (ADR-0034). */
  cliCommands?: 'allowed' | 'all'
  /** Pull-request steps: what was shown for approval, and the pull request once it exists. */
  pullRequest?: { plan: PullRequestPlan; result?: PullRequestResult }
}

/** What a pull-request step is about to do. Computed in core from the run, never from what the UI sends back. */
export interface PullRequestPlan {
  /** `owner/name`. */
  repo: string
  head: string
  base: string
  title: string
  /** The description as it will be posted, footer included. */
  body: string
  draft: boolean
  /** Files that will be committed (`code` is the two-letter git status). Empty when nothing is committed. */
  files: { path: string; code: string }[]
  /** Commit `files` before pushing. False when an existing branch is pushed as it is. */
  commit: boolean
  /** `head` does not exist yet: create it from where the folder is now (the run is on the base branch). */
  createBranch: boolean
  /** Commits `head` is ahead of `base` (when git can tell). */
  commitsAhead?: number
  /** Fingerprint of the working tree when the plan was made; opening refuses when it no longer matches. */
  digest: string
  /** The commit's message when it says more than the title: the title, then the description's first paragraph (ADR-0153). */
  commitMessage?: string
}

export interface PullRequestResult {
  number: number
  url: string
  /** An open pull request for this branch already existed, so no second one was made. */
  existing: boolean
}

/** What opening a pull request did, in the order it happened. Each part becomes an audit event. */
export interface PullRequestOutcome {
  /** Set when the run's files were committed first. */
  commit?: { sha: string; files: string[]; message: string }
  push: { remote: string; branch: string; repo: string; sha: string }
  result: PullRequestResult
  /** Set when the pull request's checks are now followed (ADR-0039). */
  followed?: { autoFix: boolean; factoryId?: string }
}

/** The folder a run works in (ADR-0033). The frozen factory's project path points at `path`. */
export interface RunWorkspace {
  mode: 'branch' | 'worktree'
  /** The project folder the user chose. */
  sourcePath: string
  /** Where the run works: `sourcePath` itself (`branch`) or the new worktree. */
  path: string
  branch: string
  /** The branch the run started from, when it was on one. */
  base?: string
}

/** A device a command step ran on (audit trail; also shown in the UI). */
export interface DeviceUse {
  kind: DeviceKind
  /** Stable id: `browser:chromium`, `android:<avd>`, `ios:<udid or name>`. */
  id: string
  label: string
  /** Forgeloop started it (and so shuts it down) rather than finding it already running. */
  bootedByForgeloop: boolean
  /** Another step of the same run already had it ready. */
  reused: boolean
  bootMs: number
}

/** The dev server a "Run the app" step ran against (audit trail; also shown in the run view). */
export interface WebUse {
  url: string
  /** The server was already running (started by an earlier step or by the user), so this step did not start one. */
  reused: boolean
  keep: WebRunConfig['keep']
  /** How long the server took to answer, in milliseconds (0 when it was reused). */
  readyMs: number
}

/** Where the app a project runs stands, for the Run app button. One per project and platform. */
export interface AppRunStatus {
  projectId: string
  platform: AppPlatform
  state: 'starting' | 'ready' | 'stopped' | 'failed'
  /** Web: the address the server answers on. */
  url?: string
  /** Who started it: a run (it stops with the run, unless the step kept it) or the user (from the project). */
  startedBy: 'run' | 'user'
  runId?: string
  /** Why it failed or stopped, in words the user can act on. */
  detail?: string
  startedAt: number
}

/** What Settings and the step editor know about a device Forgeloop could run on. */
export interface DeviceInfo {
  kind: DeviceKind
  id: string
  label: string
  state: 'ready' | 'stopped' | 'running'
  available: boolean
  /** The name a step stores to pick this device: an AVD name, or an iOS simulator's name (portable between computers, unlike a UDID). */
  name?: string
  /** iOS simulators: the runtime that tells same-named simulators apart, like `iOS-18-2`. */
  runtime?: string
  /** Why it is not available, in words the user can act on. */
  reason?: string
  /** Extra information that does not block anything. */
  note?: string
}

/** A daily limit, in USD and / or tokens. */
export interface DailyLimitValues {
  maxCostUsd?: number
  maxTokens?: number
}

/** What `Run.dailyLimits` holds: the all-providers limit and the limits of every provider that has one. */
export interface RunDailyLimits {
  all?: DailyLimitValues
  providers?: Record<string, DailyLimitValues & { name: string }>
}

/** `acp`: started by an editor or another ACP client talking to Forgeloop as an agent (ADR-0057). Attended. */
export type RunTrigger = 'manual' | 'rerun' | 'resume' | 'schedule' | 'ci' | 'acp' | 'autopilot'

export interface Run {
  id: string
  factoryId: string
  factoryName: string
  input: string
  status: RunStatus
  startedAt: number
  finishedAt?: number
  stepRuns: StepRun[]
  error?: string
  usage: Usage
  /** Frozen copy of the factory at start so history stays reproducible. */
  factory: Factory
  trigger?: RunTrigger
  /** For `resume`: the run whose finished steps were reused. */
  resumedFrom?: string
  /** The GitHub / Notion item this run works on. Feeds `{{item}}` and is the default target for publishing. */
  origin?: WorkOrigin
  /** The branch or worktree made for this run, when the factory asks for one. */
  workspace?: RunWorkspace
  /** Caller-chosen idempotency key: starting twice with the same key returns the first run. */
  requestId?: string
  /**
   * The providers' tier tables (Settings) frozen when the run started, so a re-run resolves models the same
   * way. A resume reads Settings again (ADR-0074). The factory's own overrides are in the frozen `factory`. Absent = none.
   */
  providerTierModels?: ProviderTierModels
  /**
   * The daily limits (all providers, and each provider's own) frozen when the run started (ADR-0058). A run never spends
   * more than a whole day may, whatever its factory budget says. Absent = none set, or a run from before.
   */
  dailyLimits?: RunDailyLimits
  /**
   * The autonomy policy the run started under, frozen like the tier tables so a resume or re-run behaves the same (ADR-0052).
   * Absent = `supervised`, the behaviour before policies existed.
   */
  autonomy?: AutonomyPolicy
  /** For-each steps as the app allowed them when the run started (ADR-0072): on or off for this factory, and the caps. Absent = off. */
  forEach?: { enabled: boolean; maxItems: number; maxConcurrency: number }
  /** What an unattended run verifies: always the project's checks, plus what the task and its diff call for (ADR-0085). Only grows. */
  verification?: RunVerification
  /** Set when the user archived this run: it stays in History, marked, and is hidden from the default list (ADR-0044). */
  archivedAt?: number
  /** Set when a person started this run from a follow-up of another run (ADR-0084). */
  followUpOf?: { runId: string; followUpId: string }
  /** The commit the run's folder was at when it started (ADR-0148): full hash from `git rev-parse HEAD`. Absent outside a repository. */
  baseCommit?: string
  /** The folder had changes that were not committed when the run started, so `baseCommit` alone does not give the same code. */
  baseDirty?: boolean
  /** Set on a run a person started to compare another run with a different model preset, at the same commit (ADR-0148). */
  comparedWith?: { runId: string; preset: string }
}

export type RunSummary = Pick<
  Run,
  'id' | 'factoryId' | 'factoryName' | 'status' | 'startedAt' | 'finishedAt' | 'usage'
> & {
  input: string
  stepCount: number
  failedStep?: string
  /** Distinct `Provider · model` labels used by the run's steps (empty while nothing has started). */
  models: string[]
  trigger?: RunTrigger
  origin?: WorkOrigin
  requestId?: string
  /** The project the run's factory belonged to when it started, so the run keeps it after the factory is deleted. */
  projectId?: string
  archivedAt?: number
  /** Follow-ups nobody has acted on yet (ADR-0084). Absent = none. */
  openFollowUps?: number
}

/** Append-only audit trail entries. `seq` is gap-free per run; ephemeral `step.delta`s share the seq of the event before them. */
export type RunEvent = { seq: number; ts: number; runId: string } & (
  | { type: 'run.started'; run: Run }
  | { type: 'step.started'; step: StepRun }
  | { type: 'step.delta'; path: string; text: string }
  | { type: 'step.finished'; step: StepRun }
  /** A slice loop's ledger changed (ADR-0133): read from the plan, or a slice was built. Model text, capped; shown as plain text. */
  | { type: 'step.ledger'; path: string; ledger: NonNullable<StepRun['ledger']> }
  | { type: 'approval.requested'; path: string; gate: ApprovalGateKind; step: StepRun }
  /** TypeSafe's answer to a judged condition (ADR-0066). `unavailable` means no answer: switched off, no key, or the call failed. */
  | { type: 'condition.judged'; path: string; question: string; probability?: number; outcome: 'yes' | 'no' | 'unsure' | 'unavailable'; reason?: string }
  | { type: 'approval.resolved'; path: string; action: 'approve' | 'reject'; edited: boolean; reason?: string; retry?: boolean; command?: ApprovalCommand; choice?: string }
  /** The person (or, with nobody there, the model's own suggestions: `auto`) answered the questions a step asked. */
  | { type: 'questions.answered'; path: string; round: number; auto: boolean; answers: AnsweredQuestion[] }
  | { type: 'memory.saved'; entryId: string; path: string }
  | { type: 'skill.used'; path: string; name: string; source: SkillSource; sha256: string; files: number; truncated: boolean; trusted: boolean }
  /** A command step's device is ready (booted, or found already running). */
  | { type: 'device.ready'; path: string; device: DeviceUse }
  /** A Device step finished one of its actions. */
  | { type: 'device.action'; path: string; action: DeviceActionName | WebActionName; platform?: AppPlatform; ok: boolean; ms: number; detail?: string }
  /** A "Run the app" step's dev server answers (started now, or found already running). */
  | { type: 'web.ready'; path: string; web: WebUse }
  /** A device was released at the end of a step or run; `shutDown` is true when Forgeloop stopped it. */
  | { type: 'device.released'; id: string; label: string; shutDown: boolean }
  | { type: 'artifact.applied'; file: string; bytes: number }
  /** A proposed file was not written because its block never closed (the answer was cut short): the step must propose it again whole. */
  /** A file not written (`unclosed`: its block never closed) or put back to how the task found it (`protected`, ADR-0126; `detail` says why, in the app's own words). */
  | { type: 'artifact.refused'; file: string; reason: 'unclosed' | 'protected'; detail?: string }
  | { type: 'git.committed'; sha: string; files: string[]; message: string }
  /** The checked-out pull request branch was pushed to its repository after the user confirmed. */
  | { type: 'git.pushed'; remote: string; branch: string; repo: string; sha: string }
  /** A branch or worktree was made for the run before its first step. */
  | { type: 'workspace.created'; mode: 'branch' | 'worktree'; path: string; branch: string; base?: string }
  /** A pull-request step opened a pull request (or found the open one for its branch) after the user approved it. */
  | { type: 'pr.opened'; repo: string; number: number; url: string; head: string; base: string; draft: boolean; existing: boolean; path: string }
  | { type: 'ci.watch.added'; repo: string; number: number; autoFix: boolean; factoryId?: string; path: string }
  /** A step's output was sent to GitHub or Notion after the user confirmed the preview. */
  | { type: 'integration.published'; destination: string; url?: string; bytes: number; path: string }
  /** The autonomy policy answered a question without a person (ADR-0052). Rule ids and short text only; never a secret. */
  /** An agent's reasoning for a step (ACP), kept in the audit trail only. Capped; may be hostile text. */
  | { type: 'step.thought'; path: string; text: string }
  /** A step's accepted answer listed follow-ups (ADR-0084). */
  | { type: 'step.follow-ups'; path: string; items: FollowUp[] }
  /** A person started a run from a follow-up. */
  | { type: 'follow-up.started'; followUpId: string; startedRunId: string }
  /** A person dismissed a follow-up. It stays on the run. */
  | { type: 'follow-up.dismissed'; followUpId: string }
  /** An ACP agent reported or changed its plan (ADR-0056). */
  | { type: 'step.plan'; path: string; entries: AgentPlanEntry[] }
  /** An agent's tool call and where it stands (ACP), as the agent reported it. Raw and capped; never shown as trusted. */
  | { type: 'step.tool'; path: string; call: AgentToolCall }
  /** The verification categories a run decided on, and who asked for each (ADR-0085). Written again whenever one is added. */
  | { type: 'verification.planned'; categories: VerificationCategory[]; sources: Partial<Record<VerificationCategory, VerificationSource[]>> }
  /** One round of a verification loop: every selected suite's verdict (ADR-0085). */
  | { type: 'verification.round'; path: string; round: number; results: { category: VerificationCategory; verdict: 'pass' | 'fail'; /** The reviewer gave no usable answer (ADR-0122). */ unjudged?: true; /** Every failure of this category is a command that could not start on a taken address (ADR-0169): the machine, not the code. */ environment?: true; findings: string[]; warnings?: string[] }[] }
  | { type: 'policy.decision'; path: string; request: string; verdict: 'allow' | 'deny' | 'ask'; ruleId: string; /** The program of a refused command, as one plain word (never its arguments), so a person can tell what the agent keeps trying (ADR-0159). */ program?: string }
  /** A heads-up that a run has used another slice of tokens or time. Never a stop: it is for the person, who can steer or stop the run. */
  /** A person's message to the task: `queued` when it arrives, `applied` when a step started with it in its prompt (`path` says which). */
  | { type: 'run.steer'; state: 'queued' | 'applied'; text: string; path?: string }
  | { type: 'run.notice'; kind: 'tokens' | 'time'; message: string; tokens: number; elapsedMs: number; turns?: number }
  | { type: 'run.finished'; status: RunStatus; error?: string; usage: Usage }
)

/** A run event as the engine or run manager hands it over: the store adds `seq`, `ts` and `runId`. */
export type RunEventBody = RunEvent extends infer E ? (E extends RunEvent ? Omit<E, 'seq' | 'ts' | 'runId'> : never) : never

/** One tool call an agent made during a step, as it reported it (ACP, Claude CLI). Every string is capped and untrusted. */
export interface AgentToolCall {
  id: string
  title: string
  kind?: string
  status?: 'pending' | 'in_progress' | 'completed' | 'failed'
  /** Project-relative or absolute paths the agent said it touched. */
  locations?: string[]
  /** The command or input, capped: one line from ACP, the whole command from the Claude CLI. */
  input?: string
  /** Edits the call made, as the agent described them (capped). */
  diffs?: { path: string; oldText?: string; newText: string }[]
  /** The tail of what a command printed: when the app ran it (ADR-0054), or as the Claude CLI reported it, scrubbed (ADR-0180). */
  output?: string
}

/** One entry of the plan an agent reported (ACP). Text is the agent's own, capped. */
export interface AgentPlanEntry {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

/** A file an agent staged through the app during a step; it reaches the project the way the policy says (ADR-0054). */
export interface StagedFile {
  /** Project-relative path. */
  file: string
  content: string
}

/** A file the model proposed, extracted from fenced code blocks. */
export interface Artifact {
  /** Run + step path it came from. */
  runId: string
  path: string
  /** Relative file path inside the project. */
  file: string
  language: string
  content: string
  /** Whether it exists already in the project (UI shows "update" vs "create"). */
  exists?: boolean
  /** The answer ended before the block's closing fence: the file is probably cut short, so it is shown but never applied (ADR-0114). */
  incomplete?: 'unclosed'
}

/* -------------------------------------------------------------------------- */
/* Memory                                                                     */
/* -------------------------------------------------------------------------- */

export const MemoryEntrySchema = z.object({
  id: z.string(),
  /** `global` or a factory id. */
  scope: z.string(),
  title: z.string().default(''),
  text: z.string(),
  pinned: z.boolean().default(false),
  createdAt: z.number(),
  source: z.object({ runId: z.string(), path: z.string() }).optional()
})
export type MemoryEntry = z.infer<typeof MemoryEntrySchema>

/* -------------------------------------------------------------------------- */
/* Failure ledger (ADR-0118)                                                  */
/* -------------------------------------------------------------------------- */

export type FailureKind = 'step-failed' | 'budget' | 'verification-stalled' | 'verification-failed' | 'verification-unjudged' | 'blocked' | 'cancelled' | 'interrupted'

/** One failed run, as the ledger keeps it. Machine-local: never exported, never in a flow file. The message is the engine's error, scrubbed and capped. */
/** A score kept in `scores.json` (machine-local, never exported). A record without `label` is a run that was not scored, and why. */
export const ScoreRecordSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  factoryId: z.string().min(1),
  factoryName: z.string().max(200),
  projectId: z.string().optional(),
  scorerId: z.string(),
  scorerName: z.string().max(60),
  at: z.number(),
  label: z.string().optional(),
  score: z.number().min(0).max(1).optional(),
  passed: z.boolean().optional(),
  reason: z.string().max(MAX_SCORE_REASON_CHARS).optional(),
  skipped: z.enum(['limit', 'no-output', 'no-answer', 'error']).optional(),
  /** The model preset the run's factory used, to compare presets over time. */
  preset: z.string().optional(),
  providerId: z.string().optional(),
  model: z.string().optional(),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number(), costUsd: z.number().optional() }).optional()
})
export type ScoreRecord = z.infer<typeof ScoreRecordSchema>

export const FailureRecordSchema = z.object({
  id: z.string(),
  at: z.number(),
  projectId: z.string().optional(),
  factoryId: z.string(),
  runId: z.string(),
  stepPath: z.string().optional(),
  stepId: z.string().optional(),
  stepTitle: z.string().optional(),
  kind: z.enum(['step-failed', 'budget', 'verification-stalled', 'verification-failed', 'verification-unjudged', 'blocked', 'cancelled', 'interrupted']),
  /** Groups the same failure across runs (`failureSignature`). */
  signature: z.string(),
  message: z.string(),
  /** Why a verification loop went nowhere, in plain words, built from what the run recorded (`explainVerificationFailure`); no model. */
  explanation: z.string().optional(),
  /** What happened afterwards, written by a person or recorded from a fact. Absent = still open. */
  resolution: z.object({ at: z.number(), by: z.enum(['person', 'later-run']), note: z.string().default('') }).optional(),
  /** What the manager made of it (ADR-0119): a diagnosis from a fixed set of causes and actions, with cleaned, capped text. */
  diagnosis: z
    .object({
      at: z.number(),
      cause: z.enum(['transient', 'step-output', 'step-prompt', 'task-too-big', 'environment', 'limit', 'unknown']),
      action: z.enum(['fix-and-retry', 'change-the-step', 'retry', 'needs-person']),
      text: z.string(),
      fixInstructions: z.string().optional(),
      note: z.string().optional()
    })
    .optional(),
  /** The run a person (or, in the edition, the manager) started with the fix. At most one per failure. */
  fix: z.object({ at: z.number(), resumedRunId: z.string(), by: z.enum(['person', 'manager']).default('person') }).optional()
})
export type FailureRecord = z.infer<typeof FailureRecordSchema>
export type ManagerDiagnosis = NonNullable<FailureRecord['diagnosis']>

/** What a finished run offers the ledger, before it is scrubbed, signed and stored. */
export interface FailureCandidate {
  at: number
  projectId?: string
  factoryId: string
  runId: string
  stepPath?: string
  stepId?: string
  stepTitle?: string
  kind: FailureKind
  message: string
  explanation?: string
}

/* -------------------------------------------------------------------------- */
/* Integrations (GitHub, Notion, Linear, Slack, TypeSafe)                      */
/* -------------------------------------------------------------------------- */

export const IntegrationKindSchema = z.enum(['github', 'notion', 'typesafe', 'linear', 'slack', 'obsidian'])
export type IntegrationKind = z.infer<typeof IntegrationKindSchema>

/** Connection settings only. Tokens are NEVER stored here: they live in the secret store (`hasSecret` in the status). */
export const GithubSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** REST API root: `https://api.github.com`, or `https://<host>/api/v3` for GitHub Enterprise Server. Must be https (http only for localhost). */
  apiUrl: z.string().default('https://api.github.com'),
  /** `token`: a personal access token in the keychain. `gh`: ask the GitHub CLI for its token on every call (nothing is stored). */
  auth: z.enum(['token', 'gh']).default('token'),
  /** Show only items from these owners / organisations. Empty = everything the account can see. */
  owners: z.array(z.string()).default([]),
  /** Pull request checks: watching, automatic fixing, the fix factory. Optional so older files and literals stay valid. */
  ci: CiSettingsSchema.optional()
})
export type GithubSettings = z.infer<typeof GithubSettingsSchema>

export const NotionSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** REST API root. Must be https (http only for localhost). */
  apiUrl: z.string().default('https://api.notion.com/v1'),
  /** A shared database whose pages are listed in the Work inbox (a task board). */
  databaseId: z.string().optional(),
  /** Page under which "save to Notion" creates new pages. */
  parentPageId: z.string().optional()
})
export type NotionSettings = z.infer<typeof NotionSettingsSchema>

/** Linear issues as work items (ADR-0083). The personal API key lives in the secret store. */
export const LinearSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** GraphQL host. Must be https (http only for localhost). */
  apiUrl: z.string().default('https://api.linear.app'),
  /** Team keys (`ENG`) whose issues are listed. Empty = every team the key can see. */
  teamKeys: z.array(z.string()).default([])
})
export type LinearSettings = z.infer<typeof LinearSettingsSchema>

/** Slack is a place to post a run's result, nothing more (ADR-0083). The incoming-webhook URL is the secret and lives in the secret store. */
export const SlackSettingsSchema = z.object({
  enabled: z.boolean().default(false)
})
export type SlackSettings = z.infer<typeof SlackSettingsSchema>

/**
 * A folder of Markdown notes on this computer (ADR-0109). Nothing to log in to, so there is no secret and no network.
 * Folders are relative to the vault and checked in core (`obsidianFolderProblem`); `path` is absolute, so the whole
 * setting is machine-local and never exported.
 */
export const ObsidianVaultSchema = z.object({
  id: z.string().regex(OBSIDIAN_ID_PATTERN),
  name: z.string().trim().min(1).max(80),
  path: z.string().min(1).max(1000).refine((p) => !/[\0\r\n]/.test(p), 'No line breaks or NUL in a path.'),
  /** Where "Save to Obsidian" puts new notes. Unset = the vault's top folder. */
  publishFolder: z.string().max(OBSIDIAN_PATH_LIMIT).optional(),
  /** The folder whose notes are listed in the Work inbox. Unset = this vault is not listed there. */
  inboxFolder: z.string().max(OBSIDIAN_PATH_LIMIT).optional(),
  /** Values of a note's `status` field that mean "ready to work on", for the inbox. */
  /** Blanks are allowed here and dropped by `cleanObsidianVaults`, so a stray comma in the box is not an error. */
  readyValues: z.array(z.string().trim().max(80)).max(10).optional()
})
export type ObsidianVault = z.infer<typeof ObsidianVaultSchema>

export const ObsidianSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  vaults: z.array(ObsidianVaultSchema).max(OBSIDIAN_MAX_VAULTS).default([])
})
export type ObsidianSettings = z.infer<typeof ObsidianSettingsSchema>

/** TypeSafe answers yes/no questions for judged conditions (ADR-0066). Off by default; the key lives in the secret store. */
export const TypesafeSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** REST API root. Must be https (http only for localhost). */
  apiUrl: z.string().default('https://api.typesafe.ai'),
  /** The model the questions go to. */
  model: z.string().min(1).max(80).default('jev-latest'),
  /** Also lets the planner rate step difficulty and pick skills (ADR-0067). Sends the task and step texts, so it is its own switch. */
  planner: z.boolean().default(false),
  /** Also lets TypeSafe read the scrubbed logs of a failing pull request check and say if a re-run is likelier than a fix (ADR-0068). */
  ci: z.boolean().default(false)
})
export type TypesafeSettings = z.infer<typeof TypesafeSettingsSchema>
export const DEFAULT_TYPESAFE_SETTINGS: TypesafeSettings = { enabled: false, apiUrl: 'https://api.typesafe.ai', model: 'jev-latest', planner: false, ci: false }

/**
 * An installed skill scanner as an optional second opinion in a skill's review (ADR-0077). Off by default. The program runs
 * locally on a copy of the skill's text; `cloud` also lets it use its cloud analyzer, which sends that text to the vendor.
 * The key lives in the secret store, never here. Machine-local: never exported.
 */
export const SkillScannerSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** The program: a name on PATH or a path. Started with an argument vector, never through a shell. */
  command: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .refine((c) => !/[\0\r\n]/.test(c), 'No line breaks or NUL in a command.')
    .default('skill-scanner'),
  /** Also use the scanner's cloud analyzer: the skill's text leaves this computer. Needs the key. */
  cloud: z.boolean().default(false)
})
export type SkillScannerSettings = z.infer<typeof SkillScannerSettingsSchema>
export const DEFAULT_SKILL_SCANNER_SETTINGS: SkillScannerSettings = { enabled: false, command: 'skill-scanner', cloud: false }

export const IntegrationsSettingsSchema = z.object({
  github: GithubSettingsSchema.default({ enabled: false, apiUrl: 'https://api.github.com', auth: 'token', owners: [] }),
  notion: NotionSettingsSchema.default({ enabled: false, apiUrl: 'https://api.notion.com/v1' }),
  typesafe: TypesafeSettingsSchema.default(DEFAULT_TYPESAFE_SETTINGS),
  linear: LinearSettingsSchema.default({ enabled: false, apiUrl: 'https://api.linear.app', teamKeys: [] }),
  slack: SlackSettingsSchema.default({ enabled: false }),
  /** Machine-local, never exported: it holds folder paths. */
  obsidian: ObsidianSettingsSchema.default({ enabled: false, vaults: [] })
})
export type IntegrationsSettings = z.infer<typeof IntegrationsSettingsSchema>

/** Whether an integration can be used right now. Never contains token material. */
export interface IntegrationStatus {
  kind: IntegrationKind
  enabled: boolean
  /** A credential is available: a stored token, or (GitHub with `auth: 'gh'`) a CLI login. */
  configured: boolean
  hasSecret: boolean
  /** Who the credential belongs to; only known after a successful `test`. */
  account?: string
  detail: string
  /** Things worth fixing even though the connection works (for example a broad classic token). */
  warnings: string[]
  fix?: string
}

/** A Linear issue identifier: the team key, a dash, the number. */
export const LINEAR_IDENTIFIER = /^[A-Z][A-Z0-9]{0,9}-\d{1,7}$/

/** A reference to one thing in GitHub, Notion, Linear or an Obsidian vault. Validated again in core: the renderer is not trusted. */
export const WorkItemRefSchema = z.discriminatedUnion('source', [
  z.object({
    source: z.literal('github'),
    /** `owner/name`. No dots in the owner and no `.` / `..` repository: the value ends up in an API path, and dot segments would be normalised away by the URL parser. */
    repo: z.string().regex(/^[A-Za-z0-9_-]{1,100}\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/),
    number: z.number().int().positive().max(2_000_000_000),
    kind: z.enum(['issue', 'pr'])
  }),
  z.object({
    source: z.literal('notion'),
    /** A page id: 32 hex digits, with or without dashes. */
    pageId: z.string().regex(/^[0-9a-fA-F]{32}$|^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/)
  }),
  z.object({
    source: z.literal('linear'),
    /** The issue identifier, team key and number (`ENG-123`). It is sent as a GraphQL variable, never spliced into a query. */
    id: z.string().regex(LINEAR_IDENTIFIER)
  }),
  z.object({
    source: z.literal('obsidian'),
    /** A vault from Settings. Core looks it up again; an unknown id is refused. */
    vaultId: z.string().regex(OBSIDIAN_ID_PATTERN),
    /** The note, relative to the vault, with `/`. A Markdown file, never hidden, never `..` or absolute. Checked again when read. */
    path: z
      .string()
      .max(OBSIDIAN_PATH_LIMIT)
      .regex(/\.md$/i)
      .refine((p) => isSafeRelativePath(p) && !hasControlChar(p) && !p.split('/').some((part) => part.startsWith('.')), 'Not a note path inside the vault')
  })
])
export type WorkItemRef = z.infer<typeof WorkItemRefSchema>
export type WorkSource = WorkItemRef['source']

export type WorkReason = 'assigned' | 'review-requested' | 'authored' | 'mentioned' | 'board'

export interface WorkItem {
  ref: WorkItemRef
  title: string
  url: string
  /** `open`, `closed`, `merged`, or a Notion status text. */
  state: string
  reasons: WorkReason[]
  labels: string[]
  author?: string
  /** `owner/repo` or the Notion database / workspace name. */
  container?: string
  draft?: boolean
  updatedAt: number
}

export interface WorkListing {
  items: WorkItem[]
  /** One entry per source that failed, so a broken Notion token does not hide GitHub items. */
  errors: { source: WorkSource; message: string }[]
  fetchedAt: number
}

export interface WorkItemDetail {
  item: WorkItem
  /** Markdown-ish body (issue description, PR description, Notion page text). Untrusted. */
  body: string
  comments: { author: string; createdAt: number; body: string }[]
  /** Pull requests only. */
  pr?: {
    base: string
    head: string
    changedFiles: number
    additions: number
    deletions: number
    ci: 'success' | 'failure' | 'pending' | 'none'
    /** The head commit the checks and the diff belong to. */
    headSha?: string
    /** The check runs behind `ci`, when they were fetched. */
    checks?: CheckRun[]
    diff: string
    diffTruncated: boolean
  }
  /** Exactly what `{{item}}` expands to in prompts. */
  text: string
  truncated: boolean
}

/** Where a run came from. Stored on the run so history can link back and results can be published there. */
export interface WorkOrigin {
  ref: WorkItemRef
  title: string
  url: string
  /** Pull requests: the head commit when the run started, so a description written from this run says which commit it describes. */
  headSha?: string
}

export type PublishTarget =
  /** A comment on a GitHub issue or pull request. */
  | { kind: 'github-comment'; repo: string; number: number }
  /** The app's own section of a pull request's description (and nothing else in it). Goes through preview and digest like every target. */
  | { kind: 'github-pr-description'; repo: string; number: number }
  /** A new page in Notion under `parentPageId` (default: the one in settings). */
  | { kind: 'notion-page'; parentPageId?: string }
  /** Text appended to an existing Notion page. */
  | { kind: 'notion-append'; pageId: string }
  /** A comment on a Linear issue, by identifier (`ENG-123`). */
  | { kind: 'linear-comment'; issue: string }
  /** A message to the one Slack channel the saved incoming webhook posts to. */
  | { kind: 'slack-message' }
  /** A new GitHub issue for one follow-up of a run (ADR-0084). Title and body are re-derived from the stored run. */
  | { kind: 'github-issue'; repo: string; followUpId: string }
  /**
   * A new note in an Obsidian vault (ADR-0109). `vaultId` defaults to the run's project vault, `folder` to the vault's folder for new
   * notes. Both are checked in core; the note's name and text come from the stored run, never from here. Never replaces a note.
   */
  | { kind: 'obsidian-note'; vaultId?: string; folder?: string }
  /**
   * Text added to the end of the Obsidian note the run started from. It carries no path: core takes the note from the run's origin and
   * refuses a run that did not start from one. The note's current hash is part of the digest, so a note edited since the preview is refused.
   */
  | { kind: 'obsidian-append' }

export interface PublishRequest {
  runId: string
  /** `StepRun.path` whose output is published. Default: the last step that succeeded. */
  path?: string
  target: PublishTarget
}

/** Exactly what will be sent. The renderer shows it; `publish` must echo `digest` so a stale preview cannot be confirmed. */
export interface PublishPreview {
  target: PublishTarget
  /** Human-readable destination, e.g. `acme/api#42` or `Notion · Release notes`. */
  destination: string
  title?: string
  body: string
  bytes: number
  /** The body was cut to the destination's limit. */
  truncated: boolean
  digest: string
}

export interface PublishResult {
  url?: string
  destination: string
  bytes: number
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                   */
/* -------------------------------------------------------------------------- */

/** Answers sent back for a step's questions (ADR-0061). UI input: bounded here, then checked against the stored questions. */
export const QuestionAnswersSchema = z
  .array(
    z.object({
      id: z.string().min(1).max(60),
      option: z.number().int().min(0).max(MAX_OPTIONS - 1).optional(),
      other: z.string().max(MAX_OTHER_CHARS).optional()
    })
  )
  .min(1)
  .max(MAX_QUESTIONS)

/** A project folder the user worked with lately, remembered to be offered first (never exported). */
export const RecentProjectSchema = z.object({
  path: z.string().min(1).max(1000),
  lastUsedAt: z.number().int().nonnegative()
})
export type RecentProject = z.infer<typeof RecentProjectSchema>

/**
 * What a new factory starts with, chosen by the user (ADR-0042). Only choices: the safety switches (`trustCommands`,
 * command access, `afterOpen.autoFix`, `allowUserSkills`) are deliberately not here, so a new factory never starts
 * trusted. Unknown keys in a hand-edited settings file are dropped by the parse.
 */
export const FactoryDefaultsSchema = z.object({
  providerId: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  modelStrategy: ModelStrategySchema.optional(),
  modelPreset: ModelPresetIdSchema.optional(),
  workspace: WorkspaceConfigSchema.optional(),
  budget: BudgetSchema.optional(),
  skills: z.array(SkillNameSchema).max(MAX_SKILLS_PER_STEP).optional(),
  context: z
    .object({
      exclude: IgnorePatternsSchema.optional(),
      maxBytes: z.number().int().min(1024).max(2_000_000).optional(),
      includeTree: z.boolean().optional()
    })
    .optional()
})
export type FactoryDefaults = z.infer<typeof FactoryDefaultsSchema>

export const SettingsSchema = z.object({
  /** Provider used when a factory has none. */
  defaultProviderId: z.string().optional(),
  /** Each provider's model per difficulty tier (ADR-0051). Applies to every factory whose strategy is not `single`. */
  providerTierModels: ProviderTierModelsSchema.optional().catch(undefined),
  /** The built-in levels renamed, and the levels the user made (ADR-0060). Absent = the three built-in ones. Never exported. */
  modelLevels: z.array(ModelLevelSchema).max(MAX_MODEL_LEVELS).optional().catch(undefined),
  /** The provider and model each built-in preset uses for each level (ADR-0060). Absent = the provider's default model. */
  builtInPresetModels: z.partialRecord(z.enum(BUILT_IN_PRESETS), TierModelsSchema).optional().catch(undefined),
  /** Presets the user saved to reuse in other factories (ADR-0051). Never exported. */
  savedPresets: z.array(SavedPresetSchema).max(MAX_SAVED_PRESETS).optional().catch(undefined),
  /** Max characters of memory injected into prompts. */
  memoryBudgetChars: z.number().int().min(0).max(100_000).default(8_000),
  /** Runs kept in history (oldest pruned). 0 = unlimited. */
  maxRunsKept: z.number().int().min(0).default(500),
  uiScale: z.number().min(0.8).max(1.5).default(1),
  /** Master switch for scheduled runs (they only fire while the app is open). */
  schedulerEnabled: z.boolean().default(true),
  /** Let an editor or another ACP client start factory runs through `forgeloop-acp` (ADR-0057). Off by default; machine-local. */
  acpAgent: z.boolean().optional(),
  /** Look for a new Forgeloop release at launch and once a day while the app is open (ADR-0038). "Check now" works either way. */
  checkForUpdates: z.boolean().default(true),
  /** New runs are refused once today's estimated cost (local midnight to midnight) reaches this. Needs provider pricing. */
  dailyBudgetUsd: z.number().positive().optional(),
  /** New runs are refused once today's tokens, all providers together, reach this. Works without pricing. */
  dailyMaxTokens: z.number().int().positive().optional(),
  integrations: IntegrationsSettingsSchema.default({
    github: { enabled: false, apiUrl: 'https://api.github.com', auth: 'token', owners: [] },
    notion: { enabled: false, apiUrl: 'https://api.notion.com/v1' },
    typesafe: DEFAULT_TYPESAFE_SETTINGS,
    linear: { enabled: false, apiUrl: 'https://api.linear.app', teamKeys: [] },
    slack: { enabled: false },
    obsidian: { enabled: false, vaults: [] }
  }),
  /** Allow the user's own skills (`~/.claude/skills`) in every factory. Off by default; a factory can opt in on its own. */
  userSkillsEnabled: z.boolean().default(false),
  /** App-wide ignore list for the factory context. Unset = the built-in list, so a user who never edited it gets later additions (ADR-0030). */
  contextIgnore: IgnorePatternsSchema.optional(),
  /** The optional skill scanner (ADR-0077). */
  skillScanner: SkillScannerSettingsSchema.default(DEFAULT_SKILL_SCANNER_SETTINGS),
  /** Max characters of skill text inlined into one step's system prompt. */
  skillBudgetChars: z.number().int().min(MIN_SKILL_BUDGET_CHARS).max(MAX_SKILL_BUDGET_CHARS).default(DEFAULT_SKILL_BUDGET_CHARS),
  /** Project folders used lately, most recent first, at most 12. Machine-specific: never exported, never in templates or flow files. */
  recentProjects: z.array(RecentProjectSchema).max(12).optional(),
  /** What a new factory starts with (provider, model, where a run works, budget, skills, context). Machine-specific: never exported. */
  factoryDefaults: FactoryDefaultsSchema.optional(),
  /** The autonomy policy factories use unless they set their own (ADR-0052). Unset = `supervised`. Machine-specific: never exported. */
  autonomy: AutonomyPolicySchema.optional(),
  /** Keep an autonomy policy that arrives in an imported file. Off: imports always start `supervised`. Itself a safeguard the user may turn off. */
  acceptImportedAutonomy: z.boolean().default(false),
  /** For-each steps (ADR-0072): the default for factories that inherit it, and the caps every for-each step stays under. */
  forEach: z
    .object({
      enabled: z.boolean().default(false),
      maxItems: z.number().int().min(1).max(FOR_EACH_MAX_ITEMS).default(20),
      maxConcurrency: z.number().int().min(1).max(FOR_EACH_MAX_CONCURRENCY).default(3)
    })
    .default({ enabled: false, maxItems: 20, maxConcurrency: 3 })
})
export type Settings = z.infer<typeof SettingsSchema>

/* -------------------------------------------------------------------------- */
/* Misc                                                                       */
/* -------------------------------------------------------------------------- */

export interface TreeNode {
  name: string
  /** Path relative to the project root, `/`-separated. */
  path: string
  type: 'file' | 'dir'
  size?: number
  children?: TreeNode[]
  /** The ignore pattern that keeps this entry out of the context. Ignored folders are listed but not opened. */
  ignoredBy?: string
}

/** What a factory adds to the ignore rules; the tree and the search apply them like its context does. */
export const TreeScopeSchema = ContextConfigSchema.pick({ exclude: true, disabledDefaults: true }).partial()
export type TreeScope = z.infer<typeof TreeScopeSchema>

export interface TreeSearchMatch {
  path: string
  type: 'file' | 'dir'
  size?: number
}

export interface TreeSearchResult {
  matches: TreeSearchMatch[]
  /** More entries matched than were returned, or the project was too large to walk completely. */
  truncated: boolean
}

export interface ContextPreview {
  text: string
  bytes: number
  files: string[]
  truncated: boolean
  /** Included files whose name matches a credential pattern (`.env`, keys...). Empty unless the user let them in. */
  sensitive?: string[]
}

/** The project's remotes and their remote-tracking branches, from local refs. */
export interface GitBranches {
  isRepo: boolean
  /** The checked-out branch; absent when HEAD is detached. */
  current?: string
  /** What the current branch tracks, such as `origin/main`. */
  upstream?: string
  /** Remotes a fetch may use (https or ssh), with the `owner/name` their URL points at. */
  remotes: { name: string; repo: string }[]
  branches: { remote: string; branch: string }[]
}

export interface GitPullResult {
  remote: string
  branch: string
  /** Short hashes of HEAD before and after. Equal when the branch was already up to date. */
  before: string
  after: string
  commits: number
  files: number
}

export interface GitStatus {
  isRepo: boolean
  branch?: string
  /** Short commit hash of HEAD (absent in an empty repo). */
  head?: string
  /** Changed files (porcelain status code + path relative to the project root). */
  changes: { path: string; code: string }[]
  ahead?: number
  behind?: number
}

export interface FileContent {
  exists: boolean
  content?: string
  binary?: boolean
  truncated?: boolean
}

export interface RunSearchHit {
  run: RunSummary
  /** `input` or the step path whose prompt/output matched. */
  where: string
  title: string
  snippet: string
}

export interface DoctorCheck {
  id: string
  label: string
  status: 'ok' | 'warn' | 'fail'
  detail: string
  /** A short, actionable next step. */
  fix?: string
}

export interface ScheduleInfo {
  factoryId: string
  factoryName: string
  schedule: Schedule
  /** Epoch ms of the next planned run (absent when the scheduler or the schedule is off). */
  nextRunAt?: number
  lastRunAt?: number
  lastRunId?: string
}

export interface AppInfo {
  version: string
  platform: 'linux' | 'darwin' | 'win32' | string
  /** How provider secrets are protected on this machine. */
  secretBackend: 'os-keychain' | 'basic-text' | 'unavailable'
  dataDir: string
}

/**
 * The other Forgeloop app on this computer (ADR-0111): the assisted app sees Forgeloop Autopilot, and the other way round. The two
 * are separate installs, so `installed` is often false. The download page is fixed by the app, never taken from the window.
 */
export interface SiblingApp {
  /** Product name of the other app, for labels. */
  name: string
  installed: boolean
}

/**
 * Whether this copy of the app can replace itself with a new release (ADR-0038): `in-place` for the AppImage, the .deb
 * package and the macOS app; `unsupported` for a development build, an unpacked folder or a platform without releases.
 */
export type UpdateMode = 'in-place' | 'unsupported'

/** Where the app's own update stands. Pushed to the UI whenever it changes; never persisted. */
export type UpdateState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date' }
  | { kind: 'downloading'; version: string; percent?: number }
  /** Downloaded and verified: restarting the app installs it (it is also installed when the app next quits). */
  | { kind: 'ready'; version: string }
  /** Found but it could not be installed in place (an unsigned macOS app, a failed download): download it by hand. */
  | { kind: 'manual'; version: string; reason: string }
  | { kind: 'error'; message: string }

export interface UpdateStatus {
  mode: UpdateMode
  currentVersion: string
  state: UpdateState
  /** When the last check finished (ISO), if one has. */
  checkedAt?: string
  /** The page that lists every release, or this version's page once one is known. */
  releaseUrl: string
}

