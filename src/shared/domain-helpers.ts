/**
 * The runtime helpers of the domain model that do not need Zod: constants, formatting, ids, price maths.
 *
 * They live apart from `domain.ts` (which builds ~100 schemas when it is evaluated) so the renderer, which never
 * parses with those schemas, can import them without loading Zod. `domain.ts` re-exports everything here, so core
 * and main keep importing from one place. Types come from `domain.ts` with `import type`, which is erased.
 */
import { isSafeRelativePath } from './paths'
import type { AppRunConfig, DeviceStepConfig, DeviceTarget, Price, Step, StepKind, Usage, WebRunConfig } from './domain'

export const SCHEMA_VERSION = 1

/** For-each steps (ADR-0072): at most this many items and this many copies at once, whatever the settings say. */
export const FOR_EACH_MAX_ITEMS = 50
export const FOR_EACH_MAX_CONCURRENCY = 8

/** In the user's list (every custom provider, and the shipped presets the user has added). */
export const isProviderAdded = (provider: { added?: boolean }): boolean => provider.added !== false

/** The providers shown in Settings → Providers and offered as the default provider. */
export const listedProviders = <T extends { added?: boolean }>(providers: readonly T[]): T[] => providers.filter(isProviderAdded)

/** Step kinds that call a model, and so can be mapped to a provider and model by a model strategy. */
/**
 * A run nobody is watching: scheduled, started by a followed pull request's checks, or by a project's autopilot (ADR-0085).
 * Questions take the suggested answer, gates go through the policy with `attended: false`, and edits need the factory's opt-in.
 */
export function isUnattendedTrigger(trigger: string | undefined): boolean {
  return trigger === 'schedule' || trigger === 'ci' || trigger === 'autopilot'
}

export const MODEL_STEP_KINDS = ['plan', 'generate', 'review', 'refine', 'test', 'document', 'custom'] as const satisfies readonly StepKind[]

/** The levels every install has, most capable first. Their ids never change; their names and descriptions can (ADR-0060). */
export const BUILT_IN_TIERS = ['strong', 'balanced', 'fast'] as const
export type BuiltInTier = (typeof BUILT_IN_TIERS)[number]
/** The built-in levels (the old name, kept for the code that means exactly these three). */
export const MODEL_TIERS = BUILT_IN_TIERS
/**
 * How hard a model step is (ADR-0037): a built-in id (`strong`, `balanced`, `fast`) or the id of a level the user made
 * (`level-…`, local to this machine). The tier mapping turns a level into a provider and model.
 */
export type ModelTier = string
/** Most levels in all (built-in included), and the longest name and description of one. */
export const MAX_MODEL_LEVELS = 8
export const MAX_LEVEL_LABEL_CHARS = 40
export const MAX_LEVEL_DESCRIPTION_CHARS = 120
/** Ids of the levels a user makes start with this; they are local to the machine and never leave it in an export. */
export const LOCAL_LEVEL_PREFIX = 'level-'

export const isBuiltInTier = (tier: string | undefined): tier is BuiltInTier => !!tier && (BUILT_IN_TIERS as readonly string[]).includes(tier)
export const isLocalLevel = (tier: string | undefined): boolean => !!tier && tier.startsWith(LOCAL_LEVEL_PREFIX)

/** A level as it is stored and shown. */
export interface ModelLevel {
  id: string
  label: string
  description?: string | undefined
}

/** What the built-in levels are called, and what they are for, until the user renames them. */
export const BUILT_IN_LEVELS: Record<BuiltInTier, { label: string; description: string }> = {
  strong: { label: 'Most capable', description: 'Plans, specs, hard reviews; loops escalate here' },
  balanced: { label: 'Balanced', description: 'Code that follows a plan, tests, fixes' },
  fast: { label: 'Fast and cheap', description: 'Docs, summaries, mechanical edits' }
}

/**
 * Every level in order: the three built-in ones (with the name and description the user gave them, if any), then the ones
 * the user made. `saved` is `settings.modelLevels`; an entry of it whose id is neither built-in nor a local level is ignored.
 */
export function modelLevels(saved?: readonly ModelLevel[]): ModelLevel[] {
  const own = new Map((saved ?? []).map((l) => [l.id, l]))
  const builtIn = BUILT_IN_TIERS.map((id): ModelLevel => {
    const set = own.get(id)
    const base = BUILT_IN_LEVELS[id]
    return { id, label: set?.label.trim() || base.label, description: set?.description?.trim() || base.description }
  })
  const mine = (saved ?? []).filter((l) => isLocalLevel(l.id)).map((l): ModelLevel => ({ id: l.id, label: l.label, ...(l.description ? { description: l.description } : {}) }))
  return [...builtIn, ...mine].slice(0, MAX_MODEL_LEVELS)
}

/** The name of a level (as written); an id nobody knows shows as it is. */
export function levelLabel(tier: string, levels?: readonly ModelLevel[]): string {
  return levels?.find((l) => l.id === tier)?.label ?? (isBuiltInTier(tier) ? BUILT_IN_LEVELS[tier].label : tier)
}

/** Longest `Step.tierReason`: one or two sentences, shown as plain text. */
export const MAX_TIER_REASON_CHARS = 300
/** Highest `escalateAfter` on a loop (a loop runs at most 10 passes). */
export const MAX_ESCALATE_AFTER = 9

/** The model presets every install has (ADR-0051). A preset gives each kind of model step a tier. */
export const BUILT_IN_PRESETS = ['economy', 'balanced', 'quality'] as const
export type BuiltInPreset = (typeof BUILT_IN_PRESETS)[number]
/** Most presets a user can save, and the longest name one can have. */
export const MAX_SAVED_PRESETS = 20
export const MAX_PRESET_NAME_CHARS = 40

/** The `format` tag written into workflow exports and project flow files. */
export const WORKFLOW_FORMAT = 'forgeloop.workflow'

export const TEMPLATE_CATEGORIES = ['build', 'fix', 'quality', 'docs'] as const

/** What a cache write costs when the price table does not say: Anthropic's and OpenAI's default write rate. */
const CACHE_WRITE_FACTOR = 1.25

/**
 * Cost of one call. `inputTokens` is the whole input; cached parts are priced at their own rate and the rest at the input
 * rate. With no cache tokens this is exactly `input × in + output × out`, so runs saved before the cache fields still total the same.
 */
export function costOf(
  usage: Pick<Usage, 'inputTokens' | 'outputTokens'> & Partial<Pick<Usage, 'cacheReadTokens' | 'cacheWriteTokens'>>,
  price: Price | undefined
): number | undefined {
  if (!price) return undefined
  const read = Math.min(usage.cacheReadTokens ?? 0, usage.inputTokens)
  const write = Math.min(usage.cacheWriteTokens ?? 0, usage.inputTokens - read)
  const plain = usage.inputTokens - read - write
  const readRate = price.cacheReadPerMTok ?? price.inputPerMTok
  const writeRate = price.cacheWritePerMTok ?? price.inputPerMTok * CACHE_WRITE_FACTOR
  return (plain * price.inputPerMTok + read * readRate + write * writeRate + usage.outputTokens * price.outputPerMTok) / 1_000_000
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

/** Two factory names are the same when they differ only in case or in the spaces around them. */
export function normalizeFactoryName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

interface NamedFactory {
  id: string
  name: string
  projectId?: string | undefined
}

/** Is `name` already used by another factory of the project? Names are unique per project (ADR-0047). */
export function isFactoryNameTaken(name: string, factories: readonly NamedFactory[], projectId: string | undefined, excludeId?: string): boolean {
  const wanted = normalizeFactoryName(name)
  return factories.some((f) => f.id !== excludeId && f.projectId === projectId && normalizeFactoryName(f.name) === wanted)
}

/** `base` when it is free, else `base (copy)`, `base (copy 2)`, and so on, until the project has no factory by that name. */
export function uniqueFactoryName(base: string, factories: readonly NamedFactory[], projectId: string | undefined, excludeId?: string): string {
  if (!isFactoryNameTaken(base, factories, projectId, excludeId)) return base
  const stem = base.replace(/ \(copy(?: \d+)?\)$/, '')
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${stem} (copy)` : `${stem} (copy ${n})`
    if (!isFactoryNameTaken(candidate, factories, projectId, excludeId)) return candidate
  }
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

/** A provider that runs a local program the user installed (no endpoint, no key): a command-line model or an ACP agent. */
export function isCommandProvider(config: { kind: string }): boolean {
  return config.kind === 'cli' || config.kind === 'acp'
}

/** The autonomy presets (ADR-0052). `custom` is what a preset becomes once a switch is changed. */
export const AUTONOMY_PRESET_IDS = ['supervised', 'guarded', 'autonomous', 'custom'] as const
export type AutonomyPresetId = (typeof AUTONOMY_PRESET_IDS)[number]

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
      return `iOS simulator ${target.device}${target.runtime ? ` (${runtimeLabel(target.runtime)})` : ''}`
  }
}

/** `iOS-18-2`, `18.2` and `iOS 18.2` all read as `iOS 18.2`, the way Xcode writes it. Anything else is shown as written. */
function runtimeLabel(runtime: string): string {
  const digits = /^(?:iOS[-\s]?)?(\d+(?:[.-]\d+)*)$/i.exec(runtime)?.[1]
  return digits ? `iOS ${digits.replace(/-/g, '.')}` : runtime
}

/** Whether a kind of target can run on this operating system (iOS simulators need macOS). */
export function targetAvailableOn(kind: DeviceTarget['kind'], platform: string): boolean {
  return kind === 'ios' ? platform === 'darwin' : platform === 'linux' || platform === 'darwin'
}

/* -------------------------------------------------------------------------- */
/* Device steps (ADR-0036)                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Patterns for the values a Device step passes to `adb`, `xcrun` and Gradle. Strict on purpose: none can start with `-`
 * (so none can be read as an option) and none holds a space or shell character that matters (the Android ones go
 * through a device-side shell). Checked again in core before any process sees a value.
 */
export const APP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/
export const ACTIVITY_PATTERN = /^\.?[A-Za-z_][A-Za-z0-9_.]{0,199}$/
/** A Gradle project path without its leading colon: `app` or `feature:login`. */
export const GRADLE_MODULE_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}){0,5}$/
export const GRADLE_TASK_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,99}$/
/** An Xcode scheme or test plan name (they may hold spaces). */
export const XCODE_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9 ._()-]{0,99}$/
/** `https://…`, `myapp://…`, `geo:…`: a scheme, then anything without whitespace, NUL or a single quote. */
export const DEVICE_URL_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]{0,30}:[^\s\0']{1,2000}$/

/** What a Device step can do once the device is ready, in the fixed order it does them. */
export const DEVICE_ACTION_NAMES = ['uninstall', 'install', 'clear-data', 'launch', 'open-url', 'test', 'screenshot'] as const

/** The actions this step has switched on, in execution order. An action is on when its setting is present. */
export function deviceActionsOf(config: DeviceStepConfig): (typeof DEVICE_ACTION_NAMES)[number][] {
  const out: (typeof DEVICE_ACTION_NAMES)[number][] = []
  const install = config.install
  // iOS has no "clear data": an uninstall before the install does the same, so both settings mean one uninstall there.
  if (install && (install.reinstall || (install.clearData && config.platform === 'ios'))) out.push('uninstall')
  if (install) out.push('install')
  // Android clears after the install (the app exists by then), so the launch starts from a clean slate.
  if (install?.clearData && config.platform === 'android') out.push('clear-data')
  if (config.launch) out.push('launch')
  if (config.openUrl) out.push('open-url')
  if (config.platform === 'android' ? config.test?.android : config.test?.ios) out.push('test')
  if (config.screenshot) out.push('screenshot')
  return out
}

/** Install and tests work on files in the project, so they need a project folder. */
export function deviceStepNeedsProject(config: DeviceStepConfig): boolean {
  return Boolean(config.install || (config.platform === 'android' ? config.test?.android : config.test?.ios))
}

/** Launching, reinstalling and clearing data all need to know which app. */
export function deviceStepNeedsAppId(config: DeviceStepConfig): boolean {
  return Boolean(config.launch || config.install?.reinstall || config.install?.clearData)
}

/** The test command a Device step runs, as text for the approval and the run (the real run passes the parts as an argument list). */
export function describeDeviceTest(config: DeviceStepConfig): string | undefined {
  if (config.platform === 'android') {
    const test = config.test?.android
    return test ? `./gradlew :${test.module.replace(/^:/, '')}:${test.task}` : undefined
  }
  const test = config.test?.ios
  if (!test) return undefined
  const kind = /\.xcworkspace$/i.test(test.container) ? '-workspace' : '-project'
  return `xcodebuild test ${kind} ${test.container} -scheme ${test.scheme}${test.testPlan ? ` -testPlan ${test.testPlan}` : ''} -destination <simulator>`
}

/** One plain-language line per thing the step will do, for the approval panel and the step card. */
export function describeDeviceStep(config: DeviceStepConfig): string[] {
  const lines = [config.target ? `Start ${describeTarget(config.target)} (or use it if it is already running)` : 'No emulator or simulator chosen yet']
  for (const action of deviceActionsOf(config)) {
    switch (action) {
      case 'clear-data':
        lines.push(`Clear the data of ${config.appId ?? 'the app'}`)
        break
      case 'uninstall':
        lines.push(`Uninstall ${config.appId ?? 'the app'} first`)
        break
      case 'install':
        lines.push(`Install ${config.install?.path ?? 'the app'}`)
        break
      case 'launch':
        lines.push(`Launch ${config.appId ?? 'the app'}${config.launch?.activity ? ` (${config.launch.activity})` : ''}`)
        break
      case 'open-url':
        lines.push(`Open ${config.openUrl?.url ?? 'a link'}`)
        break
      case 'test':
        lines.push(`Run the tests: ${describeDeviceTest(config) ?? ''}`)
        break
      case 'screenshot':
        lines.push(config.screenshotDelaySec ? `Wait ${config.screenshotDelaySec} second${config.screenshotDelaySec === 1 ? '' : 's'}, then take a screenshot` : 'Take a screenshot')
        break
    }
  }
  return lines
}

/**
 * What is wrong with the values typed into a Device step, one message per field (`appId`, `installPath`, `activity`, `url`,
 * `module`, `task`, `container`, `scheme`, `testPlan`). The same patterns the schema and core use, so the editor flags a
 * value before a run would refuse it. An empty field in an action that is switched on counts as a problem; one that is off is not looked at.
 */
export function deviceConfigIssues(config: DeviceStepConfig): Record<string, string> {
  const issues: Record<string, string> = {}
  if (config.appId !== undefined && !APP_ID_PATTERN.test(config.appId)) issues.appId = 'Use letters, digits, dots, dashes and underscores, like com.example.app.'
  else if (!config.appId && deviceStepNeedsAppId(config)) issues.appId = config.platform === 'ios' ? 'Enter the bundle id of the app.' : 'Enter the package name of the app.'
  if (config.install) {
    const path = config.install.path
    const want = config.platform === 'android' ? /\.apk$/i : /\.app$/i
    if (!path.trim()) issues.installPath = 'Enter the path of the app inside the project folder.'
    else if (!isSafeRelativePath(path)) issues.installPath = 'Use a path inside the project folder, like app/build/outputs/apk/debug/app-debug.apk.'
    else if (!want.test(path)) issues.installPath = config.platform === 'android' ? 'This needs an .apk file.' : 'This needs a built .app folder.'
  }
  const activity = config.launch?.activity
  if (activity !== undefined && activity !== '' && !ACTIVITY_PATTERN.test(activity)) issues.activity = 'Use the activity class name, like .MainActivity.'
  if (config.openUrl) {
    if (!config.openUrl.url.trim()) issues.url = 'Enter a link, like https://example.com or myapp://home.'
    else if (!DEVICE_URL_PATTERN.test(config.openUrl.url)) issues.url = 'A link starts with a scheme (https:, myapp:) and has no spaces or quotes.'
  }
  const android = config.test?.android
  if (config.platform === 'android' && android) {
    if (!GRADLE_MODULE_PATTERN.test(android.module)) issues.module = 'Use the Gradle module name, like app or feature:login.'
    if (!GRADLE_TASK_PATTERN.test(android.task)) issues.task = 'Use a Gradle task name, like connectedDebugAndroidTest.'
  }
  const ios = config.test?.ios
  if (config.platform === 'ios' && ios) {
    if (!ios.container.trim()) issues.container = 'Enter the .xcworkspace or .xcodeproj inside the project folder.'
    else if (!isSafeRelativePath(ios.container) || !/\.(xcworkspace|xcodeproj)$/i.test(ios.container)) issues.container = 'Use a path inside the project folder that ends in .xcworkspace or .xcodeproj.'
    if (!ios.scheme.trim()) issues.scheme = 'Enter the Xcode scheme to test.'
    else if (!XCODE_NAME_PATTERN.test(ios.scheme)) issues.scheme = 'That scheme name has characters Forgeloop will not pass on.'
    if (ios.testPlan && !XCODE_NAME_PATTERN.test(ios.testPlan)) issues.testPlan = 'That test plan name has characters Forgeloop will not pass on.'
  }
  return issues
}

/* -------------------------------------------------------------------------- */
/* Running the app: web, Android, iOS (ADR-0065)                              */
/* -------------------------------------------------------------------------- */

/** The platforms a "Run the app" step (or a project's Run app action) can start, in the order they run. */
export const APP_PLATFORMS = ['web', 'android', 'ios'] as const
export type AppPlatform = (typeof APP_PLATFORMS)[number]

/** What the web part of a "Run the app" step reports, besides the `screenshot` it shares with devices. */
export const WEB_ACTION_NAMES = ['start-server', 'wait-ready', 'open-browser'] as const
export type WebActionName = (typeof WEB_ACTION_NAMES)[number]

/** Where a web app's dev server answers: `http(s)` on this computer only, no user name, no password. */
export function isLoopbackHttpUrl(value: string): boolean {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  const host = url.hostname.toLowerCase()
  return host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]'
}

/**
 * Splits `npm run dev -- --port 4000` into words. Single and double quotes group words; there is no escaping and no
 * expansion, so nothing in the text can become shell syntax. `null` for an empty line or an unclosed quote.
 */
export function splitCommandLine(line: string): string[] | null {
  const words: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  let started = false
  for (const ch of line.trim()) {
    if (quote) {
      if (ch === quote) quote = undefined
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      started = true
    } else if (/\s/.test(ch)) {
      if (started || current) words.push(current)
      current = ''
      started = false
    } else current += ch
  }
  if (quote) return null // an unclosed quote is a mistake, not something to guess at
  if (started || current) words.push(current)
  return words.length > 0 ? words : null
}

/** The platforms a step or project has switched on, in running order. */
export function appPlatformsOf(config: AppRunConfig | undefined): AppPlatform[] {
  if (!config) return []
  return APP_PLATFORMS.filter((platform) => config[platform] !== undefined)
}

/**
 * What a step runs. `step.app` when it has one; an older Device step (`step.device`) reads as the same thing with its one
 * platform switched on, so a saved factory keeps working. The mobile blocks always carry their own platform.
 */
export function appRunOf(step: Pick<Step, 'app' | 'device'>): AppRunConfig | undefined {
  if (step.app) {
    return {
      ...(step.app.web ? { web: step.app.web } : {}),
      ...(step.app.android ? { android: { ...step.app.android, platform: 'android' as const } } : {}),
      ...(step.app.ios ? { ios: { ...step.app.ios, platform: 'ios' as const } } : {})
    }
  }
  if (step.device) return { [step.device.platform]: step.device }
  return undefined
}

/** The seconds a screenshot waits, as written in the plan lines. */
const waitText = (seconds: number | undefined) => (seconds ? `Wait ${seconds} second${seconds === 1 ? '' : 's'}, then take a screenshot` : 'Take a screenshot')

/** One plain-language line per thing the web part will do, for the approval panel and the step card. */
export function describeWebRun(config: WebRunConfig): string[] {
  const lines = [`Start the dev server: ${config.command.trim() || 'no command yet'}`, `Wait until ${config.url} answers (up to ${config.readyTimeoutSec} seconds)`]
  if (config.open) lines.push(`Open ${config.url} in the browser`)
  if (config.screenshot) lines.push(waitText(config.screenshotDelaySec))
  lines.push(config.keep === 'step' ? 'Stop the server when this step ends' : config.keep === 'run' ? 'Stop the server when the run ends' : 'Keep the server running until you stop it')
  return lines
}

/** The lines for every platform a step runs. With several on, each block is headed by its platform; with one there is no heading. */
export function describeAppRun(config: AppRunConfig): string[] {
  const lines: string[] = []
  const several = appPlatformsOf(config).length > 1
  const heading = (text: string) => {
    if (several) lines.push(`— ${text}`)
  }
  if (config.web) {
    heading('Web')
    lines.push(...describeWebRun(config.web))
  }
  if (config.android) {
    heading('Android')
    lines.push(...describeDeviceStep({ ...config.android, platform: 'android' }))
  }
  if (config.ios) {
    heading('iOS')
    lines.push(...describeDeviceStep({ ...config.ios, platform: 'ios' }))
  }
  return lines
}

/** What is wrong with the web part, one message per field (`command`, `url`, `readyTimeoutSec`). */
export function webConfigIssues(config: WebRunConfig): Record<string, string> {
  const issues: Record<string, string> = {}
  const command = config.command
  if (!command.trim()) issues.command = 'Enter the command that starts the dev server, like npm run dev.'
  else if (/[\0\r\n]/.test(command)) issues.command = 'Use one line, with no line breaks.'
  else if (!splitCommandLine(command)) issues.command = 'Close the quote in the command.'
  if (!config.url.trim()) issues.url = 'Enter the address the app answers on, like http://localhost:5173.'
  else if (!isLoopbackHttpUrl(config.url)) issues.url = 'The address must be http:// or https:// on this computer (localhost or 127.0.0.1).'
  return issues
}

/**
 * Everything wrong in a step's or project's settings, keyed `web.command`, `android.appId`, `ios.scheme`…, so one list
 * serves the editor, the approval and the engine. An empty config (no platform on) has its own key, `app`.
 */
export function appRunIssues(config: AppRunConfig): Record<string, string> {
  const issues: Record<string, string> = {}
  if (appPlatformsOf(config).length === 0) issues.app = 'Choose where to run the app: web, Android or iOS.'
  if (config.web) for (const [key, text] of Object.entries(webConfigIssues(config.web))) issues[`web.${key}`] = text
  for (const platform of ['android', 'ios'] as const) {
    const block = config[platform]
    if (block) for (const [key, text] of Object.entries(deviceConfigIssues({ ...block, platform }))) issues[`${platform}.${key}`] = text
  }
  return issues
}
