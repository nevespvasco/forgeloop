import {
  costOf,
  estimateTokens,
  newId,
  priceFor,
  type ApprovalCommand,
  type AppPlatform,
  type AppRunConfig,
  type ApprovalGateKind,
  type StagedFile,
  type AutonomyPolicy,
  type CommandAccess,
  type Condition,
  type DeviceActionName,
  type DeviceStepConfig,
  type DeviceTarget,
  type Factory,
  type ModelTier,
  type ProviderTierModels,
  type MobileTarget,
  type ModelSourceInfo,
  type Price,
  type PullRequestOutcome,
  type PullRequestPlan,
  type Run,
  type RunEvent,
  type RunEventBody,
  type RunDailyLimits,
  type RunTrigger,
  type Step,
  type StepRun,
  type Usage,
  type WebActionName,
  type WebRunConfig,
  type WebUse,
  type WorkOrigin
} from '@shared/domain'
import type { ApprovalDecision } from '@shared/api'
import { appPlatformsOf, appRunOf, describeAppRun, describeTarget, isBuiltInTier, isUnattendedTrigger } from '@shared/domain-helpers'
import { VERIFICATION_ERROR_PREFIX } from '@shared/autopilot-helpers'
import {
  VERIFICATION_LABEL,
  addVerification,
  classifyByRules,
  commandVerdict,
  newVerification,
  parseVerificationPlan,
  parseVerificationVerdict,
  type RunVerification,
  type VerificationCategory,
  type VerificationSource
} from '@shared/verification'
import { DEFAULT_NO_BELOW, DEFAULT_YES_ABOVE, ConditionError, evaluateTextCondition, formatProbability, judgeOutcome, judgedConditionProblem } from '@shared/condition-helpers'
import { runLimitExceeded, type QuotaWindow } from '@shared/spend'
import { promptBreakdown } from '@shared/prompt-breakdown'
import { renderTemplate } from '@shared/template'
import { FOLLOW_UPS_RULE, acceptFollowUps, followUpsOf } from '@shared/follow-ups'
import { MAX_QUESTION_ROUNDS, QUESTIONS_RULE, formatAnswers, parseQuestions, recommendedAnswers, resolveAnswers, stripQuestions, type AnsweredQuestion, type StepQuestion } from '@shared/questions'
import { splitTitleAndBody } from '@shared/workspace-helpers'
import type { ResolvedSkill } from '@shared/skills'
import { AppError, errorMessage, isAbort } from '../errors'
import { LEAF_TRAITS, leafKindOf, leafProblem, type LeafKind } from './leaf-kinds'
import { WebStartError, type WebHandle } from '../app-run/types'
import { resolveDevicePaths, runDeviceActions } from '../devices/device-step'
import type { DeviceHandle } from '../devices/types'
import type { CommandRequest, CommandResult } from '../exec'
import type { GenerateRequest, ModelProvider, PermissionAnswer, PermissionAsk } from '../providers/types'
import { CONTEXT_WARNING } from '../providers/acp/limits'
import { buildSkillSection } from '../skills/render'
import { detectPreset, supervisedPolicy } from '@shared/autonomy-helpers'
import { effectiveLimits, forEachGateText, joinItemOutputs, parseItemList } from '@shared/for-each'
import { resolveRunAccess } from './run-access'
import { allowKey, decide, describeRequest, type PolicyRequest } from '../policy/decide'
import { toolKindOf } from '../policy/tool-kind'
import type { ForgeloopMcp, ToolHandler } from '../mcp/host'
import { createToolHandler } from '../mcp/tools'
import { StagingOverlay } from '../acp/overlay'
import { argvOf, TerminalManager } from '../acp/terminals'
import { createHash } from 'node:crypto'
import { commandOutputForPrompt } from '../prompt-output'
import { planSlots, readsAhead, stablePrefix, type PlanSlot } from './cache-plan'
import { writeArtifact } from '../artifacts'
import type { AgentWorkspace } from '../providers/types'

export interface ResolvedProvider {
  provider: ModelProvider
  providerId: string
  providerName: string
  model?: string
  /** Which layer of the model strategy chose the provider and the model. */
  source?: ModelSourceInfo
  /** USD per million tokens by model id (`*` = any model). Absent = unpriced, so no cost is computed. */
  pricing?: Record<string, Price>
  /** A CLI provider that has `editArgs`: on an attended run with a project folder it edits files directly (ADR-0031). */
  canEditProject?: boolean
  /** The provider can run commands as well (the Claude CLI that may edit): the factory's command access applies to it (ADR-0034). */
  supportsCommandAccess?: boolean
  /** The provider asks about each tool call itself (an ACP agent), so a question can come even without command access. */
  asksPermission?: boolean
  /** That provider's own default command access, used by factories that do not set theirs. */
  commandAccess?: CommandAccess
}

/** What the engine asks for when a model step starts. `providerId` / `model` are the step's own override. */
export interface ModelSelector {
  providerId?: string
  model?: string
  kind?: Step['kind']
  /** Run-level override. */
  override?: { providerId?: string; model?: string }
  /** The step's difficulty tier (ADR-0037). */
  tier?: ModelTier
  /** The step runs in a loop pass that escalates to the `strong` tier. */
  escalate?: boolean
  /** The providers' tier tables frozen on the run; `null` = the run has none. */
  providerTierModels?: ProviderTierModels | null
}

/**
 * Events the engine emits: the run's audit-trail events minus the ones only the run manager records (the run's own
 * start and end, a released device, the workspace it made, a published integration). Derived from `RunEvent`, so a
 * field added there reaches the engine without a second edit.
 */
export type EngineEvent = Exclude<
  RunEventBody,
  { type: 'run.started' | 'run.finished' | 'device.released' | 'workspace.created' | 'integration.published' | 'follow-up.started' | 'follow-up.dismissed' }
>

/** Everything the engine needs from the outside world. */
export interface EngineHost {
  resolveProvider(selector: ModelSelector, factory: Factory): Promise<ResolvedProvider>
  /** The `{{files}}` block. Called lazily, at most once per run. */
  buildFiles(factory: Factory): Promise<string>
  /** The `{{vault}}` block: notes of the project's Obsidian vault, read-only (ADR-0102). Says so in words when there is none. */
  buildVault?(factory: Factory): Promise<string>
  /** The `{{diff}}` block (capped working-tree diff; empty when there is no repository). Lazy, at most once per run. */
  buildDiff(factory: Factory): Promise<string>
  /** The `{{item}}` block for the GitHub / Notion item the run was started from. Lazy, at most once per run. */
  buildItem(origin: WorkOrigin): Promise<string>
  /** The paths the run has changed in its folder so far (empty when there is no repository). Used to widen verification (ADR-0085). */
  changedPaths?(factory: Factory): Promise<string[]>
  buildMemory(factory: Factory): Promise<string>
  /**
   * The skills a model step asked for: budgeted text, content hash and trust state. Optional so hosts without
   * skills keep working; a step that names skills then fails with a clear message.
   */
  resolveSkills?(factory: Factory, names: readonly string[]): Promise<ResolvedSkill[]>
  remember(factory: Factory, step: StepRun, text: string): Promise<string>
  /**
   * An edition's step after a generate or refine step succeeded (ADR-0093): the Autopilot edition writes the files the answer proposed
   * into the run's own worktree, so later checks and the pull request see them. Returns what it wrote. Absent in the assisted app,
   * where a person applies proposals.
   */
  applyProposals?(run: Run, step: StepRun): Promise<{ file: string; bytes: number }[]>
  /**
   * Resolves when a human decides. `signal` aborts just this wait (a parallel sibling failed);
   * the run-level cancellation must reject it too.
   */
  requestApproval(path: string, gate: ApprovalGateKind, signal?: AbortSignal): Promise<ApprovalDecision>
  /**
   * TypeSafe's answer to a yes/no question about an output: the probability of yes (ADR-0066). Optional so hosts without it keep
   * working; a judged condition then asks a person. Rejects when the service is off, has no key or cannot answer.
   */
  judge?: { noul(input: { question: string; text: string; signal: AbortSignal }): Promise<number> }
  /** Told what a provider says about its own limits (the Claude CLI's 5-hour and weekly windows) as it answers. Optional: without it the report is dropped. */
  quota?: { observe(providerId: string, windows: readonly QuotaWindow[]): void }
  /** Runs a shell command for a `command` step. The text is exactly what the user approved. */
  runCommand(command: string, options: CommandRequest): Promise<CommandResult>
  /**
   * Opening a pull request (ADR-0033). `prepare` works out what would be written; `open` writes it, and only after the
   * step's approval. Optional so hosts without GitHub keep working; a pull-request step then fails with a clear message.
   */
  pullRequests?: {
    prepare(input: { run: Run; step: Step; title: string; body: string }): Promise<PullRequestPlan>
    open(input: { run: Run; step?: Step; plan: PullRequestPlan; signal: AbortSignal }): Promise<PullRequestOutcome>
  }
  /**
   * Prepares the device a command step's `target` names (ADR-0035). Optional so hosts without devices keep working;
   * a step that has a target then fails with a clear message. Called only after the step's approval.
   */
  devices?: { acquire(target: DeviceTarget, signal: AbortSignal): Promise<DeviceHandle> }
  /**
   * The web part of a "Run the app" step (ADR-0065): starts the project's dev server (or finds it), opens the address in the
   * user's browser and takes a screenshot of the page. Optional: a step that has a web part then fails with a clear message.
   */
  web?: {
    start(input: { key: string; cwd: string; config: WebRunConfig; signal: AbortSignal }): Promise<WebHandle>
    open?(url: string): Promise<void>
    capture?(url: string, delayMs: number, signal: AbortSignal): Promise<Buffer | undefined>
  }
  /** Keeps a screenshot a Device step took with the run (ADR-0036). Optional; without it the screenshot action reports that it cannot. */
  screenshots?: { save(runId: string, name: string, png: Buffer): Promise<void>; read?(runId: string, name: string): Promise<Buffer | null> }
  /** Forgeloop's own MCP tools for ACP agents (ADR-0056). Optional: without it agents get none. */
  agentTools?: { start(handler: ToolHandler): Promise<ForgeloopMcp> }
  /** The autonomy policy's outside world (ADR-0052). Optional: without it a policy decides with the kill switch off and runs no checks. */
  autonomy?: {
    /** The kill switch is on: the policy decides nothing by itself. Read at every question. */
    paused(): boolean
    /** Runs the policy's check commands in the project folder; true when every one succeeded. */
    runChecks?(commands: readonly string[], cwd: string | undefined, signal: AbortSignal): Promise<boolean>
  }
  emit(event: EngineEvent): void | Promise<void>
}

export interface ExecuteOptions {
  run: Run
  host: EngineHost
  signal: AbortSignal
  /** Run-level provider/model override. */
  override?: { providerId?: string; model?: string }
  /** Retries for transient provider failures that happen before any output was produced. */
  maxRetries?: number
  retryDelayMs?: number
  /** Characters of one model step's output to keep. Defaults to `MAX_STEP_OUTPUT_CHARS`. */
  maxOutputChars?: number
  /**
   * Resume: step runs of an earlier run. A top-level step recorded there as succeeded (or skipped)
   * is copied into this run as-is and not executed again; execution continues at the first step
   * without a seed. Loops and parallel groups are reused whole (with their children) or not at all,
   * so a loop that failed mid-way restarts from iteration 1.
   */
  seed?: StepRun[]
}

/** Reviewer "reject with feedback" re-runs of one step. */
export const MAX_REJECT_RETRIES = 5

/** A model step's output is kept (and sent to the UI) up to this many characters; a runaway stream cannot grow without bound. */
export const MAX_STEP_OUTPUT_CHARS = 2_000_000
/** Longest agent reasoning kept in one event. */
const MAX_TOOL_CALLS = 200
const MAX_IMAGES = 3
const MAX_IMAGE_BYTES = 1_500_000
const MAX_EVENT_TEXT = 20_000
const OUTPUT_TRUNCATED_NOTE = '\n\n[Output truncated: the model produced more than the limit kept for one step.]'

const FEEDBACK_SUFFIX = '\n\nReviewer feedback on the previous attempt:\n{{feedback}}\n\nPrevious attempt:\n{{rejected}}'
const DEFAULT_COMMAND_TIMEOUT_SEC = 300
/** UI tests on an emulator take far longer than a unit test: a device step's tests get this long unless the step says otherwise. */
const DEFAULT_DEVICE_TEST_TIMEOUT_SEC = 1200

class Stop extends Error {
  constructor(
    readonly status: 'failed' | 'cancelled',
    message: string
  ) {
    super(message)
  }
}

/**
 * Output tokens a model step may use on the Anthropic API. Steps that write whole files get room for them: a reply that hits
 * the limit now fails the step (it used to be accepted half written), so the limit has to fit real answers. Short kinds keep the
 * old limit. Nothing is spent unless the model writes that much.
 */
const OUTPUT_TOKENS_DEFAULT = 8192
const OUTPUT_TOKENS_CODE = 16384
const outputTokensFor = (kind: Step['kind']): number =>
  kind === 'generate' || kind === 'refine' || kind === 'test' || kind === 'custom' ? OUTPUT_TOKENS_CODE : OUTPUT_TOKENS_DEFAULT

const ZERO: Usage = { inputTokens: 0, outputTokens: 0 }

const addUsage = (a: Usage, b: Partial<Usage>): Usage => {
  const cost = a.costUsd === undefined && b.costUsd === undefined ? undefined : (a.costUsd ?? 0) + (b.costUsd ?? 0)
  const sum = (x: number | undefined, y: number | undefined): number | undefined => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0))
  const cacheRead = sum(a.cacheReadTokens, b.cacheReadTokens)
  const cacheWrite = sum(a.cacheWriteTokens, b.cacheWriteTokens)
  return {
    inputTokens: a.inputTokens + (b.inputTokens ?? 0),
    outputTokens: a.outputTokens + (b.outputTokens ?? 0),
    ...(cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
    ...(cost !== undefined ? { costUsd: cost } : {})
  }
}

/** "$0.52" / "$0.50"; adds digits when two different amounts would otherwise print the same. */
function formatBudgetPair(spent: number, max: number): [string, string] {
  for (const digits of [2, 3, 4, 6]) {
    const a = spent.toFixed(digits)
    const b = max.toFixed(digits)
    if (a !== b) return [`$${a}`, `$${b}`]
  }
  return [`$${spent}`, `$${max}`]
}

/* ------------------------------ conditions ------------------------------- */

const clip = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n)}…` : s)

/** Evaluate a step's text `when`. A source with no output is "not met" (with a reason). An unusable regex throws a failing `Stop`. */
function evaluateCondition(when: Condition, previous: string, outputs: ReadonlyMap<string, string>): { pass: boolean; reason?: string } {
  try {
    return evaluateTextCondition(when, previous, outputs)
  } catch (error) {
    if (error instanceof ConditionError) throw new Stop('failed', error.message)
    throw error
  }
}

/** Whether `{{name}}` appears in `text`: the lazily computed blocks are only built when something uses them. */
const mentionsText = (text: string, name: string): boolean => new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}`).test(text)

/* --------------------------------- engine -------------------------------- */

/** Per-call execution context: which signal governs a step, and whether it belongs to a parallel group. */
interface Ctx {
  signal: AbortSignal
  group?: { siblingStopped: boolean }
  /** Inside a loop pass past the loop's `escalateAfter`: model steps resolve as `strong` (ADR-0037). */
  escalate?: boolean
  /** Inside one copy of a for-each step (ADR-0072): the item, as plain text for `{{each}}`. */
  each?: { text: string; index: number; total: number }
  /** Inside one copy of a for-each step: the outputs of this copy's steps, read before the run's, so copies never see each other's. */
  scope?: Map<string, string>
}

/**
 * Execute a run to completion, mutating `run` (stepRuns, status, usage) and emitting events.
 * Never throws for workflow-level failures: the outcome is in `run.status` / `run.error`.
 */
export async function executeRun(options: ExecuteOptions): Promise<Run> {
  const { run, host } = options
  const factory = run.factory
  const outputs = new Map<string, string>()
  /** What a step in this context reads as `steps.<id>.output`: a for-each copy's own outputs over the run's. */
  const outputsOf = (ctx: Ctx): ReadonlyMap<string, string> => (ctx.scope ? new Map([...outputs, ...ctx.scope]) : outputs)
  let pendingGates = 0
  // The policy the run froze at its start. Absent means `supervised`: the original behaviour, untouched (ADR-0052).
  const policy = run.autonomy
  const attended = !isUnattendedTrigger(run.trigger)
  const allowAlways = new Set<string>()
  /** Providers that may hold sessions open for this run; they are closed when it ends (ADR-0055). */
  const usedProviders = new Set<ModelProvider>()
  /** What a step's agent tools may reveal: the trusted skills it resolved and the output before it (ADR-0056). */
  const stepScope = new Map<string, { skills: ResolvedSkill[]; previous: string }>()
  /** Forgeloop's MCP server per scope (the whole run when sessions are shared, else one call), closed when the scope ends. */
  const mcpServers = new Map<string, { mcp: ForgeloopMcp; current: { stepRun: StepRun; ctx: Ctx; access: { commandAccess?: CommandAccess; allowEdits: boolean } } }>()

  /** The MCP servers made for one step's own session end with the step; the shared one lasts for the run. */
  const closeStepMcp = async (path: string): Promise<void> => {
    for (const [key, entry] of [...mcpServers]) {
      if (!key.startsWith(`${path}:`)) continue
      mcpServers.delete(key)
      await entry.mcp.close().catch(() => undefined)
    }
  }

  /** A question for the person, through the usual gate. Nobody there (a scheduled or CI run) means no answer, unless the policy waits. */
  const askHuman = async (stepRun: StepRun, ctx: Ctx, question: string): Promise<string | undefined> => {
    if (!attended && policy?.unattended.whenNobody !== 'wait') return undefined
    const command: ApprovalCommand = { tool: 'ask', text: question.slice(0, 2000) }
    const decision = await awaitDecision(stepRun, 'command', ctx, command)
    await emit({ type: 'approval.resolved', path: stepRun.path, action: decision.action === 'approve' ? 'approve' : 'reject', edited: false, command })
    return decision.action === 'approve' ? (decision.editedOutput ?? '') : undefined
  }

  const lazy = <T>(load: () => Promise<T>): (() => Promise<T>) => {
    let cached: Promise<T> | undefined
    return () => (cached ??= load())
  }
  const filesBlock = lazy(() =>
    host.buildFiles(factory).catch((e) => {
      throw new Stop('failed', errorMessage(e))
    })
  )
  const vaultBlock = lazy(() => (host.buildVault ? host.buildVault(factory) : Promise.resolve('(No Obsidian vault is linked to this project.)')).catch((e) => `(The Obsidian vault could not be read: ${errorMessage(e)})`))
  const memoryBlock = lazy(() => host.buildMemory(factory))
  const diffBlock = lazy(() => host.buildDiff(factory).catch(() => ''))
  const itemBlock = lazy(() => {
    const origin = run.origin
    if (!origin) return Promise.resolve('(No issue, pull request, page or note is attached to this run.)')
    return host.buildItem(origin).catch((e) => {
      throw new Stop('failed', `Could not load ${origin.title ? `"${origin.title}"` : 'the linked item'}: ${errorMessage(e)}`)
    })
  })

  const emit = async (event: EngineEvent) => {
    await host.emit(event)
  }

  /**
   * What this run verifies (ADR-0085). Made the first time a verification suite, a classifier or a verified loop asks, from the
   * task's words; it only ever grows, and every change is one persisted `verification.planned` event.
   */
  let verification: RunVerification | undefined = run.verification
  const planVerification = async (): Promise<RunVerification> => {
    if (verification) return verification
    const text = `${run.input}\n${run.origin ? await itemBlock().catch(() => '') : ''}`
    verification = addVerification(newVerification(), classifyByRules(text).map((hit) => hit.category), 'rules').plan
    run.verification = verification
    await emit({ type: 'verification.planned', categories: [...verification.categories], sources: structuredClone(verification.sources) })
    return verification
  }
  const widenVerification = async (categories: Iterable<VerificationCategory>, source: VerificationSource): Promise<void> => {
    const current = await planVerification()
    const next = addVerification(current, categories, source).plan
    if (JSON.stringify(next) === JSON.stringify(current)) return
    verification = next
    run.verification = next
    await emit({ type: 'verification.planned', categories: [...next.categories], sources: structuredClone(next.sources) })
  }
  const sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      const onAbort = (): void => (clearTimeout(t), resolve())
      const t = setTimeout(() => (signal.removeEventListener('abort', onAbort), resolve()), ms)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  const cancelStop = (ctx: Ctx) =>
    new Stop('cancelled', ctx.group?.siblingStopped && !options.signal.aborted ? 'Cancelled: another step in the parallel group stopped' : 'Cancelled by user')
  const checkAbort = (ctx: Ctx) => {
    if (ctx.signal.aborted) throw cancelStop(ctx)
  }

  /** Enforce `factory.budget`, and the daily limits frozen on the run, which no run budget can loosen (ADR-0058). Called before each leaf step and after it finishes. */
  const checkBudget = () => {
    const daily = runLimitExceeded(run)
    if (daily) throw new Stop('failed', daily)
    const budget = factory.budget
    if (!budget) return
    if (budget.maxCostUsd !== undefined && run.usage.costUsd !== undefined && run.usage.costUsd > budget.maxCostUsd) {
      const [spent, max] = formatBudgetPair(run.usage.costUsd, budget.maxCostUsd)
      throw new Stop('failed', `Budget exceeded: ${spent} of ${max}`)
    }
    const tokens = run.usage.inputTokens + run.usage.outputTokens
    if (budget.maxTokens !== undefined && tokens > budget.maxTokens)
      throw new Stop('failed', `Budget exceeded: ${tokens.toLocaleString('en-US')} of ${budget.maxTokens.toLocaleString('en-US')} tokens`)
  }

  const upsert = (step: StepRun) => {
    const index = run.stepRuns.findIndex((s) => s.path === step.path)
    if (index === -1) run.stepRuns.push(step)
    else run.stepRuns[index] = step
  }

  /** Opens a gate and waits for the human's decision. Several gates can be open at once (parallel steps), so the run is "awaiting" until the last one closes. */
  const awaitDecision = async (step: StepRun, which: ApprovalGateKind, ctx: Ctx, command?: ApprovalCommand, questions?: StepQuestion[]): Promise<ApprovalDecision> => {
    step.status = 'awaiting-approval'
    step.gate = which
    step.pendingCommand = command
    step.questions = questions
    pendingGates++
    run.status = 'awaiting-approval'
    let decision: ApprovalDecision
    try {
      await emit({ type: 'approval.requested', path: step.path, gate: which, step: { ...step } })
      let onAbort: (() => void) | undefined
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(new AppError('Cancelled', 'cancelled'))
        if (ctx.signal.aborted) onAbort()
        else ctx.signal.addEventListener('abort', onAbort, { once: true })
      })
      aborted.catch(() => undefined)
      try {
        decision = await Promise.race([host.requestApproval(step.path, which, ctx.signal), aborted])
      } finally {
        if (onAbort) ctx.signal.removeEventListener('abort', onAbort)
      }
    } finally {
      step.pendingCommand = undefined
      step.questions = undefined
      if (--pendingGates === 0) run.status = 'running'
    }
    step.status = 'running'
    step.gate = undefined
    return decision
  }

  /**
   * A CLI provider asked whether it may run something during a model step (ADR-0034). The step waits, the user answers,
   * and the answer goes back to the tool: a refusal is told to the model and the step carries on, it does not stop the run.
   */
  const commandGate = async (step: StepRun, ask: PermissionAsk, ctx: Ctx, access?: { commandAccess?: CommandAccess; allowEdits: boolean }): Promise<PermissionAnswer> => {
    const request: PolicyRequest = { kind: 'tool', tool: ask.tool, toolKind: ask.toolKind ?? toolKindOf(ask.tool), text: ask.text }
    const command: ApprovalCommand = { tool: ask.tool, text: ask.text }
    // An ACP agent names what each call does and asks about all of them, so it is always judged: by the run's policy, or by
    // `supervised` when there is none. The Claude CLI only asks what its own rules leave open, and keeps its legacy path.
    const effective = policy ?? (ask.toolKind ? supervisedPolicy() : undefined)
    if (effective) {
      const d = decide(request, { policy: effective, commandAccess: access?.commandAccess, attended, allowEdits: access?.allowEdits ?? true, allowAlways, paused: host.autonomy?.paused() === true })
      if (d.verdict === 'allow' || d.verdict === 'deny') {
        await emit({ type: 'policy.decision', path: step.path, request: describeRequest(request), verdict: d.verdict, ruleId: d.ruleId })
        return d.verdict === 'allow' ? { allow: true } : { allow: false, reason: `Refused by the autonomy policy (${d.ruleId}).` }
      }
    }
    if (effective?.permissions.allowAlways === 'run' && allowKey(request)) command.canAlways = true
    const decision = await awaitDecision(step, 'command', ctx, command)
    if (decision.action === 'approve') {
      const key = allowKey(request)
      if (effective?.permissions.allowAlways === 'run' && decision.always === true && key) allowAlways.add(key)
      await emit({ type: 'approval.resolved', path: step.path, action: 'approve', edited: false, command })
      return { allow: true }
    }
    // Answers only fit a gate that asked questions; here they count as a refusal.
    const refusal = decision.action === 'reject' ? decision.reason : undefined
    await emit({ type: 'approval.resolved', path: step.path, action: 'reject', edited: false, reason: refusal, command })
    return { allow: false, ...(refusal ? { reason: refusal } : {}) }
  }

  /** Wait for a human at a step's before or after gate. A rejection ends the step (or retries it, for an after gate). */
  const gate = async (
    step: StepRun,
    which: 'before' | 'after',
    ctx: Ctx,
    retriesSoFar = 0,
    /** What the policy is asked. A pull-request step's approval is `pull-request`, never an ordinary gate (ADR-0033). */
    request: PolicyRequest = { kind: 'gate', gate: which },
    /** False for gates the policy must not settle (a skill whose content is not trusted, ADR-0020). */
    policyMayDecide = true,
    /** Questions the model asked (ADR-0061): the gate then waits for answers, and the autonomy policy never settles it. */
    questions?: StepQuestion[]
  ): Promise<{ retry: false; decision: Extract<ApprovalDecision, { action: 'approve' }>; answered?: AnsweredQuestion[] } | { retry: true; reason: string }> => {
    if (policy && policyMayDecide && !questions) {
      const needsChecks = (request.kind === 'gate' && policy.gates.steps === 'auto-when-checks-pass') || (request.kind === 'pull-request' && policy.gates.pullRequest === 'auto-when-checks-pass')
      let checksPassed: boolean | undefined
      if (needsChecks) checksPassed = policy.gates.checks.length > 0 && host.autonomy?.runChecks ? await host.autonomy.runChecks(policy.gates.checks, factory.context.projectPath, ctx.signal) : false
      const d = decide(request, { policy, attended, allowEdits: true, allowAlways, paused: host.autonomy?.paused() === true, checksPassed })
      if (d.verdict !== 'inherit')
        await emit({ type: 'policy.decision', path: step.path, request: describeRequest(request), verdict: d.verdict, ruleId: d.ruleId })
      if (d.verdict === 'allow') return { retry: false, decision: { action: 'approve' } }
      if (d.verdict === 'deny') {
        const message = `Stopped by the autonomy policy (${d.ruleId}) at "${step.title}"`
        step.status = 'failed'
        step.error = message
        step.finishedAt = Date.now()
        await emit({ type: 'step.finished', step: { ...step } })
        throw new Stop('failed', message)
      }
    }
    let decision = await awaitDecision(step, which, ctx, undefined, questions)
    // The manager checks answers before it hands them over; a wrong one that still gets here asks again instead of guessing.
    while (decision.action === 'answer') {
      const checked = questions ? resolveAnswers(questions, decision.answers) : undefined
      if (checked?.ok) {
        await emit({ type: 'approval.resolved', path: step.path, action: 'approve', edited: false })
        return { retry: false, decision: { action: 'approve' }, answered: checked.answered }
      }
      decision = await awaitDecision(step, which, ctx, undefined, questions)
    }

    if (decision.action === 'approve') {
      await emit({
        type: 'approval.resolved',
        path: step.path,
        action: 'approve',
        edited: decision.editedOutput !== undefined && decision.editedOutput !== step.output
      })
      return { retry: false, decision }
    }

    const wantsRetry = decision.retry === true && which === 'after'
    const retryAllowed = wantsRetry && retriesSoFar < MAX_REJECT_RETRIES
    await emit({ type: 'approval.resolved', path: step.path, action: 'reject', edited: false, reason: decision.reason, retry: retryAllowed })
    if (retryAllowed) return { retry: true, reason: decision.reason ?? '' }

    step.finishedAt = Date.now()
    const reason = decision.reason ? `: ${decision.reason}` : ''
    if (wantsRetry) {
      const message = `"${step.title}" was rejected ${MAX_REJECT_RETRIES + 1} times (${MAX_REJECT_RETRIES} retries used)${reason}`
      step.status = 'failed'
      step.error = message
      await emit({ type: 'step.finished', step: { ...step } })
      throw new Stop('failed', message)
    }
    step.status = 'cancelled'
    step.error = `Rejected at ${which} gate${reason}`
    await emit({ type: 'step.finished', step: { ...step } })
    throw new Stop('cancelled', `Rejected at "${step.title}"${reason}`)
  }

  /* ---------------------------- judged conditions ---------------------------- */

  interface Judgement {
    outcome: 'yes' | 'no' | 'unsure' | 'unavailable'
    probability?: number
    reason?: string
  }

  /** Answers already received in this run, by question and text: asking the same thing about the same text again costs a request and changes nothing. */
  const judged = new Map<string, number>()

  /** Asks TypeSafe and records the answer. A failure is not an error here: it becomes `unavailable`, which asks a person (ADR-0066). */
  const judge = async (path: string, question: string, text: string, limits: { yesAbove: number; noBelow: number }, ctx: Ctx): Promise<Judgement> => {
    let judgement: Judgement
    if (!host.judge) judgement = { outcome: 'unavailable', reason: 'TypeSafe is not available here.' }
    else {
      try {
        const memoKey = createHash('sha256').update(question).update('\0').update(text).digest('hex')
        let probability = judged.get(memoKey)
        if (probability === undefined) {
          probability = await host.judge.noul({ question, text, signal: ctx.signal })
          // Only a real answer is kept: a failure or a nonsense number is asked again next time.
          if (Number.isFinite(probability) && probability >= 0 && probability <= 1) judged.set(memoKey, probability)
        }
        // Only a number between 0 and 1 counts; anything else is "no answer", never a yes or a no.
        judgement =
          Number.isFinite(probability) && probability >= 0 && probability <= 1
            ? { outcome: judgeOutcome(probability, limits.yesAbove, limits.noBelow), probability }
            : { outcome: 'unavailable', reason: 'TypeSafe sent an answer that is not a probability.' }
      } catch (error) {
        checkAbort(ctx)
        judgement = { outcome: 'unavailable', reason: errorMessage(error) }
      }
    }
    await emit({
      type: 'condition.judged',
      path,
      question,
      outcome: judgement.outcome,
      ...(judgement.probability !== undefined ? { probability: judgement.probability } : {}),
      ...(judgement.reason ? { reason: judgement.reason } : {})
    })
    return judgement
  }

  /** Why a judgement needs a person, in the words of the gate. */
  const doubtText = (question: string, j: Judgement, what: string): string =>
    `${j.outcome === 'unsure' ? `TypeSafe is not sure (${formatProbability(j.probability ?? 0.5)} yes)` : `TypeSafe could not answer${j.reason ? ` (${clip(j.reason, 160)})` : ''}`}.\nQuestion: ${clip(question, 300)}\n${what}`

  /**
   * Opens the `condition` gate for a judgement nobody could settle. `undefined` means nobody was there to answer (a scheduled or
   * CI run, unless the policy waits); otherwise whether the person approved.
   */
  const askAboutCondition = async (stepRun: StepRun, ctx: Ctx, question: string, j: Judgement, what: string): Promise<boolean | undefined> => {
    if (!attended && policy?.unattended.whenNobody !== 'wait') return undefined
    upsert(stepRun)
    const decision = await awaitDecision(stepRun, 'condition', ctx, { tool: 'condition', text: doubtText(question, j, what) })
    const approved = decision.action === 'approve'
    await emit({ type: 'approval.resolved', path: stepRun.path, action: approved ? 'approve' : 'reject', edited: false, ...(decision.action === 'reject' && decision.reason ? { reason: decision.reason } : {}) })
    return approved
  }

  const judgedLimits = (limits: { question?: string; yesAbove?: number; noBelow?: number }): { question: string; yesAbove: number; noBelow: number } => {
    const yesAbove = limits.yesAbove ?? DEFAULT_YES_ABOVE
    const noBelow = limits.noBelow ?? DEFAULT_NO_BELOW
    const problem = judgedConditionProblem(limits.question, yesAbove, noBelow)
    if (problem) throw new Stop('failed', problem)
    return { question: (limits.question ?? '').trim(), yesAbove, noBelow }
  }

  /** A step's judged `when`. Yes runs the step, no skips it, doubt asks a person; with nobody there the step is skipped. */
  const evaluateJudged = async (step: Step, when: Condition, path: string, iteration: number | undefined, previous: string, ctx: Ctx): Promise<{ pass: boolean; reason?: string }> => {
    const source = when.source || 'previous'
    const text = source === 'previous' ? previous : outputsOf(ctx).get(source)
    if (text === undefined) return { pass: false, reason: `Condition not met: step "${source}" has no output.` }
    const { question, yesAbove, noBelow } = judgedLimits(when)
    const j = await judge(path, question, text, { yesAbove, noBelow }, ctx)
    if (j.outcome === 'yes') return { pass: true }
    if (j.outcome === 'no') return { pass: false, reason: `Condition not met: the AI answered no to "${clip(question)}" (${formatProbability(j.probability ?? 0)} yes).` }
    const waiting: StepRun = { path, stepId: step.id, title: step.title, kind: step.kind, iteration, status: 'running', output: '', startedAt: Date.now() }
    const approved = await askAboutCondition(waiting, ctx, question, j, 'Run this step?')
    if (approved === undefined) return { pass: false, reason: `Skipped: ${j.outcome === 'unsure' ? 'the AI was not sure' : 'the AI could not answer'} about "${clip(question)}" and nobody was there to decide.` }
    return approved ? { pass: true } : { pass: false, reason: `Skipped by you: the AI ${j.outcome === 'unsure' ? 'was not sure' : 'could not answer'} about "${clip(question)}".` }
  }

  /** Record a skipped step. */
  const skip = async (step: Step, path: string, iteration: number | undefined, reason: string) => {
    const skipped: StepRun = {
      path, stepId: step.id, title: step.title, kind: step.kind, iteration, status: 'skipped', output: '', skipReason: reason
    }
    upsert(skipped)
    await emit({ type: 'step.finished', step: { ...skipped } })
  }

  /** `disabled` and `when`. Returns true when the step must not run (and has been recorded as skipped). */
  const skipIfNeeded = async (step: Step, path: string, iteration: number | undefined, previous: string, ctx: Ctx): Promise<boolean> => {
    if (step.disabled) {
      await skip(step, path, iteration, 'Step is disabled.')
      return true
    }
    if (step.verifies && !(await planVerification()).categories.includes(step.verifies)) {
      await skip(step, path, iteration, `Not needed for this task: ${VERIFICATION_LABEL[step.verifies]} was not chosen.`)
      return true
    }
    if (!step.when) return false
    let verdict: { pass: boolean; reason?: string }
    try {
      verdict = step.when.op === 'judged' ? await evaluateJudged(step, step.when, path, iteration, previous, ctx) : evaluateCondition(step.when, previous, outputsOf(ctx))
    } catch (error) {
      if (error instanceof Stop && error.status === 'cancelled') throw error
      const message = errorMessage(error)
      const failed: StepRun = {
        path, stepId: step.id, title: step.title, kind: step.kind, iteration, status: 'failed', output: '',
        error: message, startedAt: Date.now(), finishedAt: Date.now()
      }
      upsert(failed)
      await emit({ type: 'step.finished', step: { ...failed } })
      throw error
    }
    if (verdict.pass) return false
    await skip(step, path, iteration, verdict.reason ?? 'Condition not met.')
    return true
  }

  /** Runs one model or command step (including reviewer retries). Returns the new `previous`. */
  /** What `runLeaf` has by the time a step is produced. */
  interface ProduceCall {
    step: Step
    stepRun: StepRun
    /** The literal command of a command step (never rendered). */
    command: string | undefined
    resolved: ResolvedProvider | undefined
    system: string
    skills: ResolvedSkill[]
    previous: string
    iteration: number | undefined
    ctx: Ctx
  }

  /** One way of producing a step's output per leaf kind: a new kind does not compile until it is listed here. */
  const producers: Record<LeafKind, (call: ProduceCall) => Promise<void>> = {
    command: ({ step, stepRun, command, ctx }) => produceCommand(step, stepRun, command as string, ctx),
    device: ({ step, stepRun, ctx }) => produceDevice(step, stepRun, ctx),
    'pull-request': ({ step, stepRun, resolved, system, previous, iteration, ctx }) =>
      producePullRequest(step, stepRun, LEAF_TRAITS['pull-request'].usesModel(step) ? resolved : undefined, system, previous, iteration, ctx),
    model: async ({ stepRun, resolved, system, skills, previous, ctx }) => {
      stepScope.set(stepRun.path, { skills, previous })
      try {
        await produceText(stepRun, resolved as ResolvedProvider, system, ctx)
      } finally {
        await closeStepMcp(stepRun.path)
      }
    }
  }

  /**
   * Reads the `followups` block of a finished step's answer, takes it out of the output (so later steps, artifacts and
   * published text never see it) and keeps the new items on the step (ADR-0084). Ids and the run-wide cap are worked out in
   * one synchronous stretch, so copies of a for-each that finish together cannot take the same id.
   */
  const recordFollowUps = async (stepRun: StepRun): Promise<void> => {
    const accepted = acceptFollowUps(stepRun.output, followUpsOf(run)) // synchronous, so concurrent copies never take the same id
    if (!accepted) return // none, or a block that did not hold up: the text stays as it is
    stepRun.output = accepted.output
    if (accepted.items.length === 0) return
    stepRun.followUps = accepted.items
    await emit({ type: 'step.follow-ups', path: stepRun.path, items: structuredClone(accepted.items) })
  }

  const runLeaf = async (step: Step, path: string, iteration: number | undefined, ctx: Ctx, previous: string, resumeFrom?: StepRun): Promise<string> => {
    checkAbort(ctx)
    checkBudget()
    const leaf = leafKindOf(step)
    const traits = LEAF_TRAITS[leaf]
    /** What later steps read of this one: the output itself, or for a command its failure-focused version. */
    let promptText: string | undefined
    // A pull-request step either renders its text from templates or has a model write it (ADR-0033).
    const usesModel = traits.usesModel(step)
    const stepRun: StepRun = {
      path,
      stepId: step.id,
      title: step.title,
      kind: step.kind,
      iteration,
      status: 'running',
      output: '',
      startedAt: Date.now()
    }
    upsert(stepRun)

    try {
      const mentions = (name: string) => mentionsText(`${step.prompt}\n${step.system}`, name)
      const mentionsFeedback = mentions('feedback') || mentions('rejected')
      let retries = 0
      let review: { feedback: string; rejected: string } | undefined
      // Resume: this step stopped after the person answered its questions, so it goes on from those answers instead of asking again.
      if (resumeFrom?.answeredReview && (resumeFrom.questionRounds ?? 0) > 0 && usesModel) {
        review = structuredClone(resumeFrom.answeredReview)
        stepRun.questionRounds = resumeFrom.questionRounds
        stepRun.answeredReview = structuredClone(resumeFrom.answeredReview)
      }

      // Half-filled steps and builds that lack what the step needs fail now, before any approval is asked and before anything boots.
      const problem = leafProblem(step, factory, { pullRequests: Boolean(host.pullRequests), devices: Boolean(host.devices), web: Boolean(host.web) })
      if (problem) throw new Stop('failed', problem)
      // Command text is never rendered: it is exactly what was written (and approved), whatever earlier steps produced.
      const command = leaf === 'command' ? step.command : undefined
      if (command !== undefined) {
        stepRun.command = command
        stepRun.prompt = command
      }
      if (leaf === 'device') stepRun.prompt = describeAppRun(appRunOf(step) as AppRunConfig).join('\n')

      let promptPrefixChars = 0
      /** Render prompt + system for the current attempt (files/memory/diff are computed lazily and cached). */
      const render = async (): Promise<string> => {
        const vars: Record<string, string> = {
          input: run.input,
          files: mentions('files') ? await filesBlock() : '',
          vault: mentions('vault') ? await vaultBlock() : '',
          memory: mentions('memory') ? await memoryBlock() : '',
          diff: mentions('diff') ? await diffBlock() : '',
          item: mentions('item') ? await itemBlock() : '',
          previous,
          iteration: String(iteration ?? 1),
          feedback: review?.feedback ?? '',
          rejected: review?.rejected ?? '',
          // The item of a for-each copy: model output from an earlier step, used as a value only (rendering is single-pass).
          each: ctx.each?.text ?? '',
          'each.index': ctx.each ? String(ctx.each.index) : '',
          'each.total': ctx.each ? String(ctx.each.total) : ''
        }
        for (const [id, text] of outputsOf(ctx)) vars[`steps.${id}.output`] = text
        const template = review && !mentionsFeedback ? step.prompt + FEEDBACK_SUFFIX : step.prompt
        stepRun.prompt = renderTemplate(template, vars).text
        stepRun.promptParts = promptBreakdown(template, vars, step.system)
        // How much of the prompt is the same for the whole run: where a cache breakpoint may go.
        const sp = stablePrefix(step.prompt)
        const head = sp.hasBlock ? renderTemplate(sp.template, vars).text : ''
        promptPrefixChars = head && stepRun.prompt.startsWith(head) ? head.length : 0
        return renderTemplate(step.system, vars).text
      }

      // Skills: model steps only. Resolved once per step (so a skill changing on disk mid-step cannot swap content),
      // and their text is appended to the system prompt AFTER template rendering, so it is never re-expanded.
      let skills: ResolvedSkill[] = []
      if (usesModel) {
        const names = step.skills ?? factory.skills ?? []
        if (names.length > 0) {
          if (!host.resolveSkills) throw new Stop('failed', 'This build cannot load skills.')
          try {
            skills = await host.resolveSkills(factory, names)
          } catch (e) {
            throw new Stop('failed', errorMessage(e))
          }
          stepRun.skills = skills.map(({ name, source, sha256, trusted }) => ({ name, source, sha256, trusted }))
        }
      }
      /** Questions with suggested answers: a model step only, and never a pull request's own text (ADR-0061). */
      const asking = step.askQuestions === true && usesModel && leaf !== 'pull-request'
      /** Work the model noticed but left out: it is asked to write it down, and the run keeps it for a person (ADR-0084). */
      const reporting = step.reportFollowUps === true && usesModel && leaf !== 'pull-request'
      const withSkills = (rendered: string): string => {
        const section = [buildSkillSection(skills), asking ? QUESTIONS_RULE : '', reporting ? FOLLOW_UPS_RULE : ''].filter(Boolean).join('\n\n')
        if (section && stepRun.promptParts) stepRun.promptParts = [...stepRun.promptParts.filter((p) => p.source !== 'skills'), { source: 'skills', tokens: estimateTokens(section) }]
        return section ? (rendered ? `${rendered}\n\n${section}` : section) : rendered
      }

      let system = ''
      if (usesModel) system = withSkills(await render())

      let resolved: ResolvedProvider | undefined
      if (usesModel) {
        try {
          resolved = await host.resolveProvider(selectorOf(step, ctx.escalate), factory)
        } catch (e) {
          throw new Stop('failed', errorMessage(e))
        }
        stepRun.providerId = resolved.providerId
        stepRun.providerName = resolved.providerName
        stepRun.model = resolved.model
        if (resolved.source) stepRun.modelSource = resolved.source
      }

      await emit({ type: 'step.started', step: { ...stepRun } })

      // Shell commands always need a human yes, unless the factory is explicitly trusted.
      // A skill whose exact content is not trusted yet also waits for a human, like an untrusted command.
      // A device step installs and runs the project's own code, so it asks like a command does.
      const gateBefore = step.gate === 'before' || (traits.asksBeforeUnlessTrusted && factory.trustCommands !== true) || skills.some((k) => !k.trusted)
      if (gateBefore) await gate(stepRun, 'before', ctx, 0, { kind: 'gate', gate: 'before' }, !skills.some((k) => !k.trusted))
      for (const skill of skills)
        await emit({ type: 'skill.used', path, name: skill.name, source: skill.source, sha256: skill.sha256, files: skill.fileCount, truncated: skill.truncated, trusted: skill.trusted })

      let redo = false
      for (;;) {
        checkAbort(ctx)
        if (redo) {
          redo = false
          checkBudget()
          system = usesModel ? withSkills(await render()) : ''
          stepRun.output = ''
          stepRun.error = undefined
          await emit({ type: 'step.started', step: { ...stepRun } }) // lets viewers reset the streamed text
        }

        if (usesModel && resolved) await planCache(step, stepRun, resolved, promptPrefixChars)
        await producers[leaf]({ step, stepRun, command, resolved, system, skills, previous, iteration, ctx })

        // Questions the model asked come first: the answers go back to the model, which asks more or finishes (ADR-0061).
        const rounds = stepRun.questionRounds ?? 0
        const asked = asking && rounds < MAX_QUESTION_ROUNDS ? parseQuestions(stepRun.output) : []
        if (asked.length > 0) {
          // Nobody there (a scheduled or CI run) takes the model's suggestions, unless the step says to wait.
          const auto = !attended && step.whenNobodyAnswers !== 'wait'
          let answered: AnsweredQuestion[] | undefined
          if (auto) {
            const checked = resolveAnswers(asked, recommendedAnswers(asked))
            if (checked.ok) answered = checked.answered
          } else {
            const verdict = await gate(stepRun, 'after', ctx, retries, { kind: 'gate', gate: 'after' }, false, asked)
            if (verdict.retry) {
              retries++
              stepRun.retries = retries
              review = { feedback: verdict.reason, rejected: stepRun.output }
              redo = true
              continue
            }
            if (verdict.answered) answered = verdict.answered
            else stepRun.output = stripQuestions(verdict.decision.editedOutput ?? stepRun.output)
          }
          if (answered) {
            stepRun.questionRounds = rounds + 1
            stepRun.answeredReview = { feedback: formatAnswers(answered), rejected: stepRun.output }
            await emit({ type: 'questions.answered', path, round: rounds + 1, auto, answers: answered })
            review = { feedback: formatAnswers(answered), rejected: stepRun.output }
            redo = true
            continue
          }
        }

        // A pull request is always shown before anything is written, whatever the step's gate or the factory's trust say.
        if (traits.alwaysAsksAfter || (step.gate === 'after' && asked.length === 0)) {
          const verdict = await gate(stepRun, 'after', ctx, retries, leaf === 'pull-request' ? { kind: 'pull-request' } : { kind: 'gate', gate: 'after' })
          if (verdict.retry) {
            retries++
            stepRun.retries = retries
            review = { feedback: verdict.reason, rejected: stepRun.output }
            redo = true
            continue
          }
          // What gets written is the plan core worked out, never text sent back with the approval.
          if (traits.outputEditable && verdict.decision.editedOutput !== undefined) stepRun.output = verdict.decision.editedOutput
        }
        break
      }
      // Only the answer the step finished with counts: attempts a reviewer rejected, and rounds of questions, leave nothing behind.
      if (reporting) await recordFollowUps(stepRun)
      if (leaf === 'pull-request') await openPullRequest(step, stepRun, ctx)

      stepRun.status = 'succeeded'
      stepRun.finishedAt = Date.now()
      if (host.applyProposals && (step.kind === 'generate' || step.kind === 'refine'))
        for (const written of await host.applyProposals(run, stepRun)) await emit({ type: 'artifact.applied', file: written.file, bytes: written.bytes })
      // A command's whole output stays on the step; what later prompts and conditions read is the failure-focused version.
      promptText = leaf === 'command' ? commandOutputForPrompt(stepRun.output) : stepRun.output
      ;(ctx.scope ?? outputs).set(step.id, promptText)
      if (step.remember && stepRun.output.trim()) {
        const entryId = await host.remember(factory, stepRun, stepRun.output)
        await emit({ type: 'memory.saved', entryId, path })
      }
      await emit({ type: 'step.finished', step: { ...stepRun } })
    } catch (raw) {
      const error =
        raw instanceof Stop
          ? raw
          : ctx.signal.aborted || isAbort(raw)
            ? cancelStop(ctx)
            : new Stop('failed', errorMessage(raw))
      if (stepRun.finishedAt === undefined) {
        stepRun.status = error.status === 'cancelled' ? 'cancelled' : 'failed'
        stepRun.error = errorMessage(error)
        stepRun.finishedAt = Date.now()
        await emit({ type: 'step.finished', step: { ...stepRun } })
      }
      throw error
    }
    checkBudget()
    return promptText ?? stepRun.output
  }


  /**
   * Files and terminals an ACP agent may use through the app (ADR-0054), only under a policy that asks for it: a write is
   * judged by the policy, then staged (a diff to apply, or applied at the end of the step) or written at once.
   * Without such a policy nothing is offered, the client declares neither capability and the agent uses its own tools.
   */
  let overlay: StagingOverlay | undefined
  const buildWorkspace = (
    stepRun: StepRun, ctx: Ctx, projectPath: string | undefined, access: { commandAccess?: CommandAccess; allowEdits: boolean }
  ): { workspace?: AgentWorkspace; finish: (succeeded: boolean) => Promise<void> } => {
    const wantsFiles = policy && projectPath && (policy.files.writes !== 'direct' || policy.terminals.via === 'app')
    if (!policy || !projectPath || !wantsFiles) return { finish: async () => undefined }
    const ov = (overlay ??= new StagingOverlay(projectPath))
    const stagedHere = new Set<string>()
    let stepBytes = 0
    const writeMode = policy.files.writes
    const terminals = policy.terminals.via === 'app' ? new TerminalManager(projectPath, policy.terminals) : undefined

    const askWrite = async (rel: string): Promise<void> => {
      const request: PolicyRequest = { kind: 'fs.write', path: rel }
      const d = decide(request, { policy, attended, allowEdits: access.allowEdits, allowAlways, paused: host.autonomy?.paused() === true })
      if (d.verdict === 'allow' || d.verdict === 'deny') {
        await emit({ type: 'policy.decision', path: stepRun.path, request: describeRequest(request), verdict: d.verdict, ruleId: d.ruleId })
        if (d.verdict === 'deny') throw new AppError(`Refused by the autonomy policy (${d.ruleId}).`, 'invalid')
        return
      }
      const decision = await awaitDecision(stepRun, 'command', ctx, { tool: 'write', text: rel })
      await emit({ type: 'approval.resolved', path: stepRun.path, action: decision.action === 'approve' ? 'approve' : 'reject', edited: false, command: { tool: 'write', text: rel } })
      if (decision.action !== 'approve') throw new AppError('You refused that file change.', 'invalid')
    }

    const workspace: AgentWorkspace = {
      readFile: (path, opts) => ov.read(path, opts),
      writeFile: async (path, content) => {
        const rel = ov.toRelative(path)
        await askWrite(rel)
        if (writeMode === 'direct') {
          const written = await writeArtifact(projectPath, { file: rel, content })
          await emit({ type: 'artifact.applied', file: written.file, bytes: written.bytes })
          return
        }
        ov.stage(rel, content, { maxFilesPerStep: policy.files.maxFilesPerStep, alreadyStaged: stagedHere, stepBytes })
        stepBytes += Buffer.byteLength(content)
        stagedHere.add(rel)
      },
      ...(terminals
        ? {
            terminals: {
              create: async (req: { command: string; args?: string[]; cwd?: string | null; outputByteLimit?: number | null }) => {
                const argv = argvOf(req)
                const answer = await commandGate(stepRun, { tool: 'terminal', text: argv.join(' '), toolKind: 'execute' }, ctx, access)
                if (!answer.allow) throw new AppError(answer.reason ?? 'Refused.', 'invalid')
                return terminals.create(req, ctx.signal)
              },
              output: (id: string) => terminals.output(id),
              waitForExit: (id: string) => terminals.waitForExit(id),
              kill: (id: string) => terminals.kill(id),
              release: (id: string) => terminals.release(id)
            }
          }
        : {})
    }

    return {
      workspace,
      finish: async (succeeded) => {
        await terminals?.dispose()
        if (stagedHere.size === 0) return
        const files: StagedFile[] = ov.snapshot(stagedHere)
        stepRun.staged = files
        if (writeMode === 'overlay-auto' && succeeded) {
          for (const f of files) {
            const written = await writeArtifact(projectPath, f)
            await emit({ type: 'artifact.applied', file: written.file, bytes: written.bytes })
          }
        }
      }
    }
  }

  const selectorOf = (step: Step, escalate: boolean | undefined) => ({
    providerId: step.providerId,
    model: step.model,
    kind: step.kind,
    ...(step.tier ? { tier: step.tier } : {}),
    ...(escalate ? { escalate: true } : {}),
    ...(options.override ? { override: options.override } : {}),
    providerTierModels: run.providerTierModels ?? null
  })

  /** Where a provider that takes cache hints may cache for each step, decided just before its call (see `cache-plan.ts`). */
  const cacheHints = new Map<string, NonNullable<GenerateRequest['cache']>>()
  const stableChars = new Map<string, number>()
  let plannedSlots: PlanSlot[] | undefined
  const planCache = async (step: Step, stepRun: StepRun, resolved: ResolvedProvider, promptChars: number): Promise<void> => {
    cacheHints.delete(stepRun.path)
    stableChars.set(stepRun.path, promptChars)
    if (!resolved.provider.supportsPromptCache) return
    const modelKey = (r: Pick<ResolvedProvider, 'providerId' | 'model'>): string => `${r.providerId}\u0000${r.model ?? ''}`
    plannedSlots ??= planSlots(factory.steps)
    const later = await readsAhead(stepRun.path, modelKey(resolved), {
      slots: plannedSlots,
      attended,
      trustCommands: factory.trustCommands === true,
      factorySkills: factory.skills,
      modelOf: async (slot) => {
        try {
          return modelKey(await host.resolveProvider(selectorOf(slot.step, slot.escalate), factory))
        } catch {
          return undefined
        }
      }
    }).catch(() => false)
    if (!later) return
    const hasBlock = stablePrefix(step.prompt).hasBlock
    cacheHints.set(stepRun.path, hasBlock && promptChars > 0 ? { promptChars } : { system: true })
  }

  /** One model call with transient-error retries; adds usage and cost to the step and the run. */
  const produceText = async (stepRun: StepRun, resolved: ResolvedProvider, system: string, ctx: Ctx): Promise<void> => {
    const maxRetries = options.maxRetries ?? 2
    const maxOutput = options.maxOutputChars ?? MAX_STEP_OUTPUT_CHARS
    let attempt = 0
    const price = priceFor(resolved.pricing, resolved.model)
    // Edits and commands only where a person can see them happen: never on scheduled or CI-started runs, unless the
    // factory opted in (ADR-0031, ADR-0022, ADR-0034).
    const projectPath = factory.context.projectPath
    const { allowEdits, commandAccess } = resolveRunAccess({
      factory,
      providerAccess: resolved.commandAccess,
      supported: resolved.supportsCommandAccess === true,
      trigger: options.run.trigger,
      hasProject: !!projectPath
    })
    if (allowEdits && resolved.canEditProject) stepRun.cliEdits = true
    if (allowEdits && resolved.canEditProject && commandAccess) stepRun.cliCommands = commandAccess.level === 'all' ? 'all' : 'allowed'
    // Usage is added as it arrives, so cost the provider reports while an answer streams is counted at once (ADR-0053).
    // Whether the budget is also checked then is the policy's call: without one it stays a step-boundary check (ADR-0011).
    // ACP agents may keep one session across steps (ADR-0055): shared for the run, or shared except for steps that should look fresh.
    usedProviders.add(resolved.provider)
    const sharing = resolved.asksPermission && (factory.sessions === 'shared' || (factory.sessions === 'by-kind' && stepRun.kind !== 'review' && stepRun.kind !== 'test'))
    const resumeId = sharing ? [...run.stepRuns].reverse().find((s) => s.agentSessionId && s.providerId === resolved.providerId)?.agentSessionId : undefined
    // Agents know the three built-in levels only; a level the user made says nothing to them.
    const tier = stepRun.modelSource?.tier
    const thoughtLevel = isBuiltInTier(tier) ? tier : undefined
    const sessionConfig = {
      ...(resolved.model ? { model: resolved.model } : {}),
      ...(thoughtLevel ? { thoughtLevel } : {}),
      mode: stepRun.kind
    }
    // Forgeloop's own tools and the person's answers, for agents (ADR-0056).
    let mcpScope: string | undefined
    let mcpSpec: ForgeloopMcp['server'] | undefined
    if (resolved.asksPermission && host.agentTools) {
      mcpScope = sharing ? 'run' : `${stepRun.path}:${Math.random().toString(36).slice(2)}`
      const access = { commandAccess, allowEdits }
      let entry = mcpServers.get(mcpScope)
      if (entry) entry.current = { stepRun, ctx, access }
      else {
        const current = { stepRun, ctx, access }
        const handler = createToolHandler({
          context: () => {
            const c = mcpServers.get(mcpScope as string)?.current ?? current
            return { task: run.input, factory: factory.name, step: c.stepRun.title, kind: c.stepRun.kind, previous: stepScope.get(c.stepRun.path)?.previous ?? '' }
          },
          memoryRead: async () => host.buildMemory(factory),
          memorySave: async (text) => {
            const c = mcpServers.get(mcpScope as string)?.current ?? current
            const answer = await commandGate(c.stepRun, { tool: 'forgeloop memory_save', text, toolKind: 'edit' }, c.ctx, c.access)
            if (!answer.allow) return { saved: false, reason: answer.reason ?? 'Not allowed.' }
            await host.remember(factory, c.stepRun, text)
            return { saved: true }
          },
          skills: () => {
            const c = mcpServers.get(mcpScope as string)?.current ?? current
            return (stepScope.get(c.stepRun.path)?.skills ?? []).filter((k) => k.trusted).map((k) => ({ name: k.name, description: `${k.source} skill`, text: k.text }))
          },
          ask: (question) => {
            const c = mcpServers.get(mcpScope as string)?.current ?? current
            return askHuman(c.stepRun, c.ctx, question)
          }
        })
        const mcp = await host.agentTools.start(handler).catch(() => undefined)
        if (mcp) {
          entry = { mcp, current }
          mcpServers.set(mcpScope, entry)
        }
      }
      mcpSpec = entry?.mcp.server
    }
    const images: { mimeType: string; data: string }[] = []
    if (resolved.asksPermission && factory.attachScreenshots === true && host.screenshots?.read) {
      const shots = [...run.stepRuns].reverse().find((s) => s.screenshots?.length)?.screenshots ?? []
      for (const ref of shots.slice(0, MAX_IMAGES)) {
        const png = await host.screenshots.read(run.id, ref.name).catch(() => null)
        if (png && png.length <= MAX_IMAGE_BYTES) images.push({ mimeType: 'image/png', data: png.toString('base64') })
      }
    }
    const files = resolved.asksPermission ? buildWorkspace(stepRun, ctx, projectPath, { commandAccess, allowEdits }) : { workspace: undefined, finish: async (_ok: boolean) => undefined }
    const watchBudget = policy?.budget.midStream === true || policy?.budget.perStepUsd !== undefined
    const stepStartCost = stepRun.usage?.costUsd
    let anyReported = false
    let contextWarned = false
    const addLive = (delta: Partial<Usage>): void => {
      const tokens: Usage = {
        inputTokens: delta.inputTokens ?? 0,
        outputTokens: delta.outputTokens ?? 0,
        ...(delta.cacheReadTokens ? { cacheReadTokens: delta.cacheReadTokens } : {}),
        ...(delta.cacheWriteTokens ? { cacheWriteTokens: delta.cacheWriteTokens } : {})
      }
      const cost = delta.costUsd ?? costOf(tokens, price)
      const priced: Usage = cost === undefined ? tokens : { ...tokens, costUsd: cost }
      stepRun.usage = addUsage(stepRun.usage ?? ZERO, priced)
      run.usage = addUsage(run.usage, priced)
    }
    const liveBudget = (): Stop | undefined => {
      try {
        if (policy?.budget.perStepUsd !== undefined) {
          const spent = (stepRun.usage?.costUsd ?? 0) - (stepStartCost ?? 0)
          if (spent > policy.budget.perStepUsd) {
            const [s, m] = formatBudgetPair(spent, policy.budget.perStepUsd)
            throw new Stop('failed', `Budget exceeded: ${s} of ${m} for this step`)
          }
        }
        checkBudget()
        return undefined
      } catch (error) {
        if (error instanceof Stop) return error
        throw error
      }
    }
    for (;;) {
      checkAbort(ctx)
      stepRun.output = ''
      let truncated = false
      // The provider is told to stop through its own signal, so a budget stop reaches it without looking like a user's cancel.
      const call = new AbortController()
      const relay = (): void => call.abort()
      ctx.signal.addEventListener('abort', relay, { once: true })
      if (ctx.signal.aborted) call.abort()
      let stopped: Stop | undefined
      try {
        for await (const chunk of resolved.provider.generate({
          system: system || undefined,
          prompt: stepRun.prompt as string,
          model: resolved.model,
          maxOutputTokens: outputTokensFor(stepRun.kind),
          ...(cacheHints.get(stepRun.path) ? { cache: cacheHints.get(stepRun.path) } : {}),
          ...(stableChars.get(stepRun.path) ? { stablePromptChars: stableChars.get(stepRun.path) } : {}),
          cwd: projectPath,
          allowEdits,
          ...(files.workspace ? { workspace: files.workspace } : {}),
          ...(mcpSpec ? { mcpServers: [mcpSpec] } : {}),
          ...(images.length ? { images } : {}),
          ...(resolved.asksPermission ? { onElicit: async (q: { message: string; field: string }) => askHuman(stepRun, ctx, q.message) } : {}),
          ...(resolved.asksPermission ? { session: { ...(sharing ? { key: `${run.id}:${resolved.providerId}` } : {}), ...(resumeId ? { resume: resumeId } : {}), config: sessionConfig } } : {}),
          ...(commandAccess || resolved.asksPermission
            ? { ...(commandAccess ? { commandAccess } : {}), onPermission: (ask: PermissionAsk) => commandGate(stepRun, ask, ctx, { commandAccess, allowEdits }) }
            : {}),
          signal: call.signal
        })) {
          if (chunk.type === 'text') {
            if (truncated) continue
            const room = maxOutput - stepRun.output.length
            const text = chunk.text.length <= room ? chunk.text : chunk.text.slice(0, Math.max(room, 0)) + OUTPUT_TRUNCATED_NOTE
            truncated = chunk.text.length > room
            stepRun.output += text
            await emit({ type: 'step.delta', path: stepRun.path, text })
          } else if (chunk.type === 'usage') {
            anyReported = true
            addLive(chunk.usage)
            if (watchBudget) {
              stopped = liveBudget()
              if (stopped) {
                call.abort()
                break
              }
            }
          } else if (chunk.type === 'session') {
            stepRun.agentSessionId = chunk.sessionId
            const notes = [...chunk.notes]
            if (chunk.how !== 'new') notes.unshift(chunk.how === 'resume' ? 'Continued the agent\'s earlier session.' : 'Loaded the agent\'s earlier session.')
            if (notes.length) stepRun.agentNotes = notes
          } else if (chunk.type === 'plan') {
            stepRun.plan = chunk.entries
            await emit({ type: 'step.plan', path: stepRun.path, entries: chunk.entries })
          } else if (chunk.type === 'context') {
            stepRun.context = { used: chunk.used, size: chunk.size }
            if (chunk.size > 0 && chunk.used / chunk.size >= CONTEXT_WARNING && !contextWarned) {
              contextWarned = true
              stepRun.agentNotes = [...(stepRun.agentNotes ?? []), `The agent's context is ${Math.round((chunk.used / chunk.size) * 100)}% full: it may start forgetting earlier work.`]
            }
          } else if (chunk.type === 'thought') {
            await emit({ type: 'step.thought', path: stepRun.path, text: chunk.text.slice(0, MAX_EVENT_TEXT) })
          } else if (chunk.type === 'quota') {
            host.quota?.observe(resolved.providerId, chunk.windows)
          } else {
            const calls = (stepRun.toolCalls ??= [])
            const at = calls.findIndex((c) => c.id === chunk.call.id)
            if (at >= 0) calls[at] = chunk.call
            else if (calls.length < MAX_TOOL_CALLS) calls.push(chunk.call)
            await emit({ type: 'step.tool', path: stepRun.path, call: chunk.call })
          }
        }
        await files.finish(!stopped)
        if (stopped) throw stopped
        if (!anyReported) {
          anyReported = true
          addLive({ inputTokens: estimateTokens(stepRun.prompt ?? ''), outputTokens: estimateTokens(stepRun.output) })
        }
        break
      } catch (error) {
        await files.finish(false).catch(() => undefined)
        if (error instanceof Stop) throw error
        if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
        const retryable = error instanceof AppError && error.retryable && stepRun.output === ''
        if (retryable && attempt < maxRetries) {
          attempt++
          await sleep((options.retryDelayMs ?? 1500) * attempt, ctx.signal)
          continue
        }
        throw new Stop('failed', errorMessage(error))
      } finally {
        ctx.signal.removeEventListener('abort', relay)
      }
    }
  }

  /**
   * A pull-request step, up to the approval: the text (rendered from templates, or written by the model), then the plan
   * core works out from it. The output is what the user is asked to approve; nothing has been written yet.
   */
  const producePullRequest = async (
    step: Step, stepRun: StepRun, resolved: ResolvedProvider | undefined, system: string, previous: string, iteration: number | undefined, ctx: Ctx
  ): Promise<void> => {
    let title: string
    let body: string
    if (resolved) {
      await produceText(stepRun, resolved, system, ctx)
      ;({ title, body } = splitTitleAndBody(stepRun.output))
    } else {
      const titleTemplate = step.pullRequest?.title?.trim() ?? ''
      const bodyTemplate = step.pullRequest?.body ?? '{{previous}}'
      const scan = `${titleTemplate}\n${bodyTemplate}`
      const vars: Record<string, string> = {
        input: run.input,
        files: mentionsText(scan, 'files') ? await filesBlock() : '',
        vault: mentionsText(scan, 'vault') ? await vaultBlock() : '',
        memory: mentionsText(scan, 'memory') ? await memoryBlock() : '',
        diff: mentionsText(scan, 'diff') ? await diffBlock() : '',
        item: mentionsText(scan, 'item') ? await itemBlock() : '',
        previous,
        iteration: String(iteration ?? 1),
        feedback: '',
        rejected: ''
      }
      for (const [id, text] of outputs) vars[`steps.${id}.output`] = text
      title = titleTemplate ? renderTemplate(titleTemplate, vars).text : (run.origin?.title ?? factory.name)
      body = renderTemplate(bodyTemplate, vars).text
      stepRun.prompt = `${title}\n\n${body}`
    }
    let plan: PullRequestPlan
    try {
      plan = await (host.pullRequests as NonNullable<EngineHost['pullRequests']>).prepare({ run, step, title, body })
    } catch (error) {
      if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
      throw new Stop('failed', errorMessage(error))
    }
    stepRun.pullRequest = { plan }
    const shown = `${plan.title}\n\n${plan.body}`
    if (!resolved) await emit({ type: 'step.delta', path: stepRun.path, text: shown })
    stepRun.output = shown
  }

  /** After the approval: commit, push and open the pull request exactly as planned, recording each part. */
  const openPullRequest = async (step: Step, stepRun: StepRun, ctx: Ctx): Promise<void> => {
    const plan = stepRun.pullRequest?.plan
    if (!plan) throw new Stop('failed', 'The pull request was approved without a plan.')
    let outcome: PullRequestOutcome
    try {
      outcome = await (host.pullRequests as NonNullable<EngineHost['pullRequests']>).open({ run, step, plan, signal: ctx.signal })
    } catch (error) {
      if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
      throw new Stop('failed', errorMessage(error))
    }
    stepRun.pullRequest = { plan, result: outcome.result }
    if (outcome.commit) await emit({ type: 'git.committed', ...outcome.commit })
    await emit({ type: 'git.pushed', ...outcome.push })
    await emit({
      type: 'pr.opened', repo: plan.repo, number: outcome.result.number, url: outcome.result.url,
      head: plan.head, base: plan.base, draft: plan.draft, existing: outcome.result.existing, path: stepRun.path
    })
    if (outcome.followed)
      await emit({
        type: 'ci.watch.added', repo: plan.repo, number: outcome.result.number, autoFix: outcome.followed.autoFix,
        ...(outcome.followed.factoryId ? { factoryId: outcome.followed.factoryId } : {}), path: stepRun.path
      })
    stepRun.output = outcome.result.url
  }

  /** One shell command in the project folder. Output is `<captured output>\nexit code: N`. */
  const produceCommand = async (step: Step, stepRun: StepRun, command: string, ctx: Ctx): Promise<void> => {
    const cwd = factory.context.projectPath
    if (!cwd) throw new Stop('failed', 'This command step needs a project folder. Choose one in Setup → Project.')
    const timeoutSec = step.timeoutSec ?? DEFAULT_COMMAND_TIMEOUT_SEC
    stepRun.output = ''
    stepRun.exitCode = undefined

    let streamed = ''
    let deltas: Promise<void> = Promise.resolve()
    const queue = (text: string) => {
      deltas = deltas.then(() => emit({ type: 'step.delta', path: stepRun.path, text }))
      deltas.catch(() => undefined) // surfaced when awaited below
    }

    // The device is prepared after the approval gate, so nothing boots before a human said yes. A device that fails to
    // start fails the step even with `allowFailure`: that flag is about the command's exit code, not about the setup.
    let device: DeviceHandle | undefined
    if (step.target) {
      if (!host.devices) throw new Stop('failed', `This build cannot run steps on ${describeTarget(step.target)}.`)
      try {
        device = await host.devices.acquire(step.target, ctx.signal)
      } catch (error) {
        if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
        throw new Stop('failed', `Could not prepare ${describeTarget(step.target)}: ${errorMessage(error)}`)
      }
      stepRun.device = device.device
      await emit({ type: 'device.ready', path: stepRun.path, device: device.device })
    }

    let result: CommandResult
    try {
      result = await host.runCommand(command, {
        cwd,
        timeoutMs: timeoutSec * 1000,
        signal: ctx.signal,
        onData: (text) => {
          streamed += text
          stepRun.output = streamed
          queue(text)
        },
        ...(device ? { extraEnv: device.env, extraPath: device.pathDirs, ...(device.wrap ? { wrap: device.wrap } : {}) } : {})
      })
    } catch (error) {
      if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
      throw new Stop('failed', errorMessage(error))
    } finally {
      await device?.release().catch(() => undefined)
    }
    await deltas
    if (ctx.signal.aborted) {
      stepRun.output = result.output
      throw cancelStop(ctx)
    }

    const exitLine = result.timedOut ? `timed out after ${timeoutSec}s` : `exit code: ${result.exitCode ?? 'none (terminated)'}`
    const deviceLine = device ? `device: ${device.device.label}\n` : ''
    const text = `${result.output}${result.output && !result.output.endsWith('\n') ? '\n' : ''}${deviceLine}${exitLine}`
    if (text.startsWith(streamed) && text.length > streamed.length) await emit({ type: 'step.delta', path: stepRun.path, text: text.slice(streamed.length) })
    stepRun.output = text
    stepRun.exitCode = result.exitCode
    if (!step.allowFailure && (result.timedOut || result.exitCode !== 0))
      throw new Stop('failed', result.timedOut ? `Command timed out after ${timeoutSec}s` : `Command exited with code ${result.exitCode ?? 'none (terminated)'}`)
  }

  /**
   * A "Run the app" step (a device step, ADR-0036 and ADR-0065): for each platform it has on (web, then Android, then iOS)
   * it gets the app running and does what the user switched on. Like a command it runs only after the approval; the project
   * files it needs are found before anything starts. One platform failing does not stop the others: the step fails at the
   * end with every reason.
   */
  const produceDevice = async (step: Step, stepRun: StepRun, ctx: Ctx): Promise<void> => {
    const app = appRunOf(step) as AppRunConfig
    const platforms = appPlatformsOf(app)
    // A step with one platform reports exactly what it always did; with several, each action says which platform it ran on.
    const several = platforms.length > 1
    const timeoutSec = step.timeoutSec ?? DEFAULT_DEVICE_TEST_TIMEOUT_SEC
    stepRun.output = ''
    stepRun.exitCode = undefined
    stepRun.deviceActions = []
    stepRun.screenshots = []
    if (several) stepRun.devices = []

    let deltas: Promise<void> = Promise.resolve()
    const write = (text: string) => {
      stepRun.output += text
      deltas = deltas.then(() => emit({ type: 'step.delta', path: stepRun.path, text }))
      deltas.catch(() => undefined) // surfaced when awaited below
    }
    const saveShot = async (png: Buffer) => {
      if (!host.screenshots) return undefined
      const taken = (stepRun.screenshots ?? []).length + 1
      const name = `${stepRun.path.replace(/[^\w-]+/g, '_').replace(/^_+/, '') || 'step'}-${taken}.png`
      await host.screenshots.save(run.id, name, png)
      const ref = { name, bytes: png.length }
      stepRun.screenshots = [...(stepRun.screenshots ?? []), ref]
      return ref
    }
    const record = async (platform: AppPlatform, result: { action: DeviceActionName | WebActionName; ok: boolean; ms: number; detail?: string }) => {
      const full = { ...result, ...(several ? { platform } : {}) }
      stepRun.deviceActions = [...(stepRun.deviceActions ?? []), full]
      await emit({ type: 'device.action', path: stepRun.path, ...full })
    }
    const failures: string[] = []
    const heading = (title: string) => {
      if (several) write(`── ${title} ──\n`)
    }

    // Web: the dev server, then the address in the browser, then a picture of the page.
    const runWeb = async (config: WebRunConfig): Promise<void> => {
      heading('Web')
      const web = host.web as NonNullable<EngineHost['web']>
      const cwd = factory.context.projectPath as string
      // Nobody is there to stop a server a scheduled or CI run started, so it goes with the run.
      const keep = !attended && config.keep === 'until-stopped' ? 'run' : config.keep
      const line = async (action: DeviceActionName | WebActionName, label: string, ok: boolean, ms: number, detail?: string) => {
        const first = detail?.split('\n')[0]
        write(`${ok ? '✓' : '✗'} ${label} (${(ms / 1000).toFixed(1)}s)${first ? ` — ${first}` : ''}\n`)
        const rest = ok ? [] : (detail ?? '').split('\n').slice(1).filter(Boolean)
        if (rest.length > 0) write(rest.map((text) => `    ${text}\n`).join(''))
        await record('web', { action, ok, ms, ...(detail ? { detail } : {}) })
      }
      let handle: WebHandle
      try {
        handle = await web.start({ key: factory.projectId ?? cwd, cwd, config: { ...config, keep }, signal: ctx.signal })
      } catch (error) {
        if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
        const message = errorMessage(error)
        await line(error instanceof WebStartError ? error.phase : 'start-server', error instanceof WebStartError && error.phase === 'wait-ready' ? 'Wait for the server' : 'Start the server', false, 0, message)
        failures.push(`Web: ${message.split('\n')[0]}`)
        return
      }
      try {
        const info: WebUse = { url: handle.url, reused: handle.reused, keep: handle.keep, readyMs: handle.readyMs }
        stepRun.web = info
        await emit({ type: 'web.ready', path: stepRun.path, web: info })
        write(`web: ${handle.url} (${handle.reused ? 'already running' : `started in ${((handle.startMs + handle.readyMs) / 1000).toFixed(1)}s`}${handle.keep === 'until-stopped' ? ', stays up until you stop it' : ''})\n`)
        await line('start-server', 'Start the server', true, handle.startMs, handle.reused ? 'It was already running.' : undefined)
        await line('wait-ready', 'Wait for the server', true, handle.readyMs)
        if (config.open) {
          if (!attended || !web.open) await line('open-browser', 'Open in the browser', true, 0, 'Skipped: nobody is watching this run.')
          else {
            const started = Date.now()
            try {
              await web.open(handle.url)
              await line('open-browser', 'Open in the browser', true, Date.now() - started)
            } catch (error) {
              // Not being able to open a window does not make the app any less up.
              await line('open-browser', 'Open in the browser', false, Date.now() - started, errorMessage(error))
            }
          }
        }
        if (config.screenshot) {
          const started = Date.now()
          try {
            if (!web.capture) throw new Error('This build cannot take a screenshot of a page.')
            const png = await web.capture(handle.url, (config.screenshotDelaySec ?? 0) * 1000, ctx.signal)
            if (ctx.signal.aborted) throw cancelStop(ctx)
            const saved = png ? await saveShot(png) : undefined
            if (!saved) throw new Error(png ? 'This build cannot keep screenshots.' : 'This build cannot take a screenshot of a page.')
            await line('screenshot', 'Screenshot', true, Date.now() - started, `Saved ${saved.name}`)
          } catch (error) {
            if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
            await line('screenshot', 'Screenshot', false, Date.now() - started, errorMessage(error))
            failures.push(`Web: screenshot failed: ${errorMessage(error).split('\n')[0]}`)
          }
        }
      } finally {
        await handle.release().catch(() => undefined)
      }
    }

    // Android and iOS: the emulator or simulator, then the actions switched on (ADR-0036).
    const runMobile = async (platform: 'android' | 'ios', mobileConfig: DeviceStepConfig): Promise<void> => {
      const config: DeviceStepConfig = { ...mobileConfig, platform }
      const target = config.target as MobileTarget
      heading(platform === 'ios' ? 'iOS' : 'Android')
      let paths
      try {
        paths = await resolveDevicePaths(config, factory.context.projectPath)
      } catch (error) {
        if (several) return void failures.push(errorMessage(error))
        throw new Stop('failed', errorMessage(error))
      }

      let device: DeviceHandle
      try {
        device = await (host.devices as NonNullable<EngineHost['devices']>).acquire(target, ctx.signal)
      } catch (error) {
        if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
        const message = `Could not prepare ${describeTarget(target)}: ${errorMessage(error)}`
        if (several) return void failures.push(message)
        throw new Stop('failed', message)
      }
      stepRun.device ??= device.device
      if (several) stepRun.devices = [...(stepRun.devices ?? []), device.device]
      await emit({ type: 'device.ready', path: stepRun.path, device: device.device })
      write(`device: ${device.device.label} (${device.device.reused ? 'already prepared by an earlier step' : device.device.bootedByForgeloop ? `started in ${(device.device.bootMs / 1000).toFixed(1)}s` : 'was already running'})\n`)

      const cwd = factory.context.projectPath
      let outcome
      try {
        outcome = await runDeviceActions({
          config,
          device,
          paths,
          signal: ctx.signal,
          allowFailure: step.allowFailure === true,
          testTimeoutSec: timeoutSec,
          runTests: (display, argv, onData) =>
            host.runCommand(display, { cwd: cwd as string, timeoutMs: timeoutSec * 1000, signal: ctx.signal, onData, argv, extraEnv: device.env, extraPath: device.pathDirs }),
          saveScreenshot: saveShot,
          record: (result) => record(platform, result),
          write
        })
      } catch (error) {
        if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
        if (several) return void failures.push(errorMessage(error))
        throw new Stop('failed', errorMessage(error))
      } finally {
        await device.release().catch(() => undefined)
      }
      await deltas
      if (ctx.signal.aborted) throw cancelStop(ctx)

      if (outcome.exitCode !== undefined) {
        stepRun.exitCode = outcome.exitCode
        write(`exit code: ${outcome.exitCode ?? 'none (terminated)'}\n`)
        await deltas
      }
      if (outcome.failure) failures.push(outcome.failure)
    }

    if (app.web) await runWeb(app.web)
    if (app.android) await runMobile('android', app.android)
    if (app.ios) await runMobile('ios', app.ios)
    await deltas
    if (ctx.signal.aborted) throw cancelStop(ctx)
    if (failures.length > 0) throw new Stop('failed', failures.join('\n'))
  }

  /** The verification suites of a loop body, with their path below the pass (a parallel group's children are `group/child`). */
  const verificationSuites = (steps: readonly Step[], base: string): { step: Step; rel: string }[] =>
    steps.flatMap((s) => [
      ...(s.verifies && !s.disabled ? [{ step: s, rel: `${base}${s.id}` }] : []),
      ...(s.kind === 'parallel' ? verificationSuites(s.steps ?? [], `${base}${s.id}/`) : [])
    ])

  /** Before a pass of a verified loop: widen the plan from what the run changed so far, and refuse a plan the factory cannot check. */
  const prepareVerificationRound = async (suites: { step: Step }[]): Promise<void> => {
    const paths = (await host.changedPaths?.(factory).catch(() => [] as string[])) ?? []
    if (paths.length > 0) await widenVerification(classifyByRules('', paths).map((hit) => hit.category), 'diff')
    const missing = (await planVerification()).categories.filter((c) => !suites.some((s) => s.step.verifies === c))
    if (missing.length > 0) throw new Stop('failed', `${VERIFICATION_ERROR_PREFIX}: this factory has no check for ${missing.map((c) => VERIFICATION_LABEL[c]).join(', ')}, which this task needs.`)
  }

  /** What every selected category came to in one pass. A category with no suite that ran, or a verdict not clearly pass, is a failure. */
  const verificationResults = (suites: { step: Step; rel: string }[], prefix: string): { category: VerificationCategory; verdict: 'pass' | 'fail'; findings: string[] }[] =>
    (verification?.categories ?? []).map((category) => {
      const ran = suites
        .filter((s) => s.step.verifies === category)
        .map((s) => ({ step: s.step, stepRun: run.stepRuns.find((r) => r.path === `${prefix}${s.rel}`) }))
        .filter((x) => x.stepRun && x.stepRun.status !== 'skipped')
      if (ran.length === 0) return { category, verdict: 'fail' as const, findings: [`No check for ${VERIFICATION_LABEL[category]} ran in this round.`] }
      const failed = ran.flatMap(({ step: s, stepRun }) => {
        const sr = stepRun as StepRun
        if (sr.status !== 'succeeded') return [{ verdict: 'fail' as const, findings: [`${s.title} did not finish${sr.error ? `: ${sr.error}` : ''}.`] }]
        // A device step that finished succeeded in every action it was asked to do (a failed one stops the step), so finishing is the pass.
        const v = s.kind === 'command' ? commandVerdict(sr.output, category) : s.kind === 'device' ? { verdict: 'pass' as const, findings: [] as string[] } : parseVerificationVerdict(sr.output, category)
        return v.verdict === 'fail' ? [v] : []
      })
      return { category, verdict: failed.length > 0 ? ('fail' as const) : ('pass' as const), findings: failed.flatMap((v) => v.findings).slice(0, 20) }
    })

  /** A loop: its body, in order, up to `maxIterations` times or until `stopWhen` appears. */
  const runLoop = async (step: Step, path: string, iteration: number | undefined, ctx: Ctx, previousIn: string): Promise<string> => {
    let previous = previousIn
    const loopRun: StepRun = { path, stepId: step.id, title: step.title, kind: 'loop', iteration, status: 'running', output: '', startedAt: Date.now() }
    upsert(loopRun)
    await emit({ type: 'step.started', step: { ...loopRun } })
    const max = step.maxIterations ?? 3
    const body = step.steps ?? []
    const stopLabel = step.stopWhen?.trim()
    const stopText = stopLabel?.toLowerCase()
    const judgedStop = step.stopWhenJudged
    const verified = step.stopWhenVerified === true
    const suites = verified ? verificationSuites(body, '') : []
    let stoppedVerified = false
    let failing: VerificationCategory[] = []
    let ran = 0
    let stoppedOnText = false
    let stoppedJudged = false
    try {
      for (let i = 1; i <= max; i++) {
        const prefix = `${path}#${i}/`
        if (verified) await prepareVerificationRound(suites)
        // Later passes mean the earlier ones did not settle it: from `escalateAfter + 1` on, ask for the strong tier.
        const passCtx = step.escalateAfter !== undefined && i > step.escalateAfter ? { ...ctx, escalate: true } : ctx
        previous = await runSteps(body, prefix, passCtx, previous, i)
        ran = i
        const produced = body
          .map((s) => run.stepRuns.find((r) => r.path === `${prefix}${s.id}` && r.status === 'succeeded')?.output)
          .filter((o): o is string => o !== undefined)
        loopRun.output = produced[produced.length - 1] ?? ''
        if (verified) {
          const results = verificationResults(suites, prefix)
          await emit({ type: 'verification.round', path, round: i, results })
          failing = results.filter((r) => r.verdict === 'fail').map((r) => r.category)
          if (failing.length === 0) {
            stoppedVerified = true
            break
          }
          continue
        }
        if (stopText && produced.some((o) => o.toLowerCase().includes(stopText))) {
          stoppedOnText = true
          break
        }
        // The text check is free, so it goes first. Then TypeSafe is asked about the pass's last output; doubt asks a person, and
        // with nobody there the loop simply goes on (`maxIterations` still ends it).
        if (judgedStop && loopRun.output) {
          const { question, yesAbove, noBelow } = judgedLimits(judgedStop)
          const j = await judge(path, question, loopRun.output, { yesAbove, noBelow }, ctx)
          if (j.outcome === 'yes') stoppedJudged = true
          else if (j.outcome !== 'no') stoppedJudged = (await askAboutCondition(loopRun, ctx, question, j, `Stop the loop after pass ${i}?`)) === true
          if (stoppedJudged) break
        }
      }
      if (verified && !stoppedVerified)
        throw new Stop('failed', `${VERIFICATION_ERROR_PREFIX}: ${failing.map((c) => VERIFICATION_LABEL[c]).join(', ')} still failing after ${ran} ${ran === 1 ? 'round' : 'rounds'}.`)
      const judgedQuestion = judgedStop?.question.trim() || undefined
      loopRun.loopEnd = stoppedVerified
        ? { reason: 'verified', iterations: ran }
        : stoppedOnText
        ? { reason: 'stop-text', iterations: ran, stopText: stopLabel }
        : stoppedJudged
          ? { reason: 'judged', iterations: ran, ...(judgedQuestion ? { stopQuestion: judgedQuestion } : {}) }
          : stopLabel || judgedQuestion
            ? { reason: 'limit', iterations: ran, ...(stopLabel ? { stopText: stopLabel } : {}), ...(judgedQuestion ? { stopQuestion: judgedQuestion } : {}) }
            : { reason: 'completed', iterations: ran }
      loopRun.status = 'succeeded'
    } catch (error) {
      loopRun.status = error instanceof Stop && error.status === 'cancelled' ? 'cancelled' : 'failed'
      loopRun.error = errorMessage(error)
      throw error
    } finally {
      loopRun.finishedAt = Date.now()
      await emit({ type: 'step.finished', step: { ...loopRun } })
    }
    return previous
  }

  /**
   * Children run concurrently and all see `previous` as it was when the group started. The first
   * failure aborts the siblings through a shared controller. The group's output is the children's
   * outputs as `### <title>` sections in declaration order.
   */
  const runParallel = async (step: Step, path: string, iteration: number | undefined, ctx: Ctx, previous: string): Promise<string> => {
    const groupRun: StepRun = { path, stepId: step.id, title: step.title, kind: 'parallel', iteration, status: 'running', output: '', startedAt: Date.now() }
    upsert(groupRun)
    await emit({ type: 'step.started', step: { ...groupRun } })

    const controller = new AbortController()
    const group = { siblingStopped: false }
    const childCtx: Ctx = { signal: controller.signal, group, ...(ctx.escalate ? { escalate: true } : {}) }
    const onParentAbort = () => controller.abort()
    if (ctx.signal.aborted) controller.abort()
    else ctx.signal.addEventListener('abort', onParentAbort, { once: true })

    const children = step.steps ?? []
    const ran: (string | undefined)[] = new Array(children.length).fill(undefined)
    let firstError: unknown
    let failed = false

    await Promise.all(
      children.map(async (child, index) => {
        try {
          const childPath = `${path}/${child.id}`
          if (child.kind === 'loop' || child.kind === 'parallel') {
            await skip(child, childPath, iteration, 'Loops and parallel groups cannot be nested inside a parallel step.')
            return
          }
          if (child.kind === 'pull-request') {
            await skip(child, childPath, iteration, 'A pull request changes the repository, so it cannot run next to other steps in a parallel group.')
            return
          }
          checkAbort(childCtx)
          if (await skipIfNeeded(child, childPath, iteration, previous, childCtx)) return
          ran[index] = await runLeaf(child, childPath, iteration, childCtx, previous)
        } catch (error) {
          if (!failed) {
            failed = true
            firstError = error
            group.siblingStopped = !ctx.signal.aborted
            controller.abort()
          }
        }
      })
    )
    ctx.signal.removeEventListener('abort', onParentAbort)

    // Aggregate what the children spent, whether or not the group succeeded.
    const childRuns = children.map((c) => run.stepRuns.find((r) => r.path === `${path}/${c.id}`)).filter((r): r is StepRun => r !== undefined)
    for (const r of childRuns) if (r.usage) groupRun.usage = addUsage(groupRun.usage ?? ZERO, r.usage)

    groupRun.finishedAt = Date.now()
    if (failed) {
      const error = firstError instanceof Stop ? firstError : new Stop('failed', errorMessage(firstError))
      groupRun.status = error.status === 'cancelled' ? 'cancelled' : 'failed'
      groupRun.error = error.message
      await emit({ type: 'step.finished', step: { ...groupRun } })
      throw error
    }

    const sections = children.flatMap((c, i) => (ran[i] === undefined ? [] : [`### ${c.title}\n${ran[i]}`]))
    groupRun.output = sections.join('\n\n')
    groupRun.status = 'succeeded'
    outputs.set(step.id, groupRun.output)
    await emit({ type: 'step.finished', step: { ...groupRun } })
    return sections.length > 0 ? groupRun.output : previous
  }

  /**
   * For each item (ADR-0072). Reads a list from an earlier output and runs the body once per item, `concurrency` copies at
   * a time. Copies use the loop's `path#i/` prefix, so the UI groups them like passes. Each copy has its own outputs scope,
   * and the item reaches prompts only as `{{each}}`, a value rendered once. Before anything starts, the autonomy policy is
   * asked (a person by default), with the items listed. Nested containers, pull requests and devices are not allowed inside.
   */
  const runForEach = async (step: Step, path: string, ctx: Ctx, previous: string): Promise<string> => {
    const eachRun: StepRun = { path, stepId: step.id, title: step.title, kind: 'for-each', status: 'running', output: '', startedAt: Date.now() }
    upsert(eachRun)
    await emit({ type: 'step.started', step: { ...eachRun } })
    const finish = async (status: StepRun['status'], error?: string): Promise<void> => {
      eachRun.status = status
      if (error) eachRun.error = error
      eachRun.finishedAt = Date.now()
      await emit({ type: 'step.finished', step: { ...eachRun } })
    }

    if (!run.forEach?.enabled) {
      const message = `"${step.title}" runs steps for each item, which is switched off for this factory. Turn it on in the factory settings or in Settings → General.`
      await finish('failed', message)
      throw new Stop('failed', message)
    }
    const limits = effectiveLimits(step.forEach, { forEach: { enabled: true, maxItems: run.forEach.maxItems, maxConcurrency: run.forEach.maxConcurrency } })
    const source = step.forEach?.source ?? 'previous'
    const sourceText = source === 'previous' ? previous : outputsOf(ctx).get(source)
    if (sourceText === undefined) {
      const message = `"${step.title}" reads its list from step "${source}", which has no output.`
      await finish('failed', message)
      throw new Stop('failed', message)
    }
    const { items, dropped } = parseItemList(sourceText, limits.maxItems)
    const counts = { total: items.length, done: 0, failed: 0, dropped }
    eachRun.forEach = { ...counts }
    if (items.length === 0) {
      eachRun.skipReason = 'The list was empty, so nothing ran.'
      await finish('skipped')
      return previous
    }

    // How many copies may start is a policy question: `supervised` (the default) asks a person, with the list in front of them.
    const request: PolicyRequest = { kind: 'for-each', count: items.length, concurrency: limits.concurrency }
    const d = decide(request, { policy: policy ?? supervisedPolicy(), attended, allowEdits: true, allowAlways, paused: host.autonomy?.paused() === true })
    if (d.verdict !== 'inherit') await emit({ type: 'policy.decision', path, request: describeRequest(request), verdict: d.verdict, ruleId: d.ruleId })
    if (d.verdict === 'deny') {
      const message = `Stopped by the autonomy policy (${d.ruleId}) at "${step.title}"`
      await finish('failed', message)
      throw new Stop('failed', message)
    }
    if (d.verdict === 'ask') {
      eachRun.prompt = forEachGateText(items, limits.concurrency, dropped)
      const decision = await awaitDecision(eachRun, 'before', ctx)
      if (decision.action !== 'approve') {
        const why = decision.action === 'reject' ? decision.reason : undefined
        const reason = why ? `: ${why}` : ''
        await emit({ type: 'approval.resolved', path, action: 'reject', edited: false, ...(why ? { reason: why } : {}) })
        await finish('cancelled', `Rejected at before gate${reason}`)
        throw new Stop('cancelled', `Rejected at "${step.title}"${reason}`)
      }
      await emit({ type: 'approval.resolved', path, action: 'approve', edited: false })
    }

    const body = step.steps ?? []
    const stopOnFail = (step.forEach?.onItemFail ?? 'continue') === 'stop'
    const controller = new AbortController()
    const group = { siblingStopped: false }
    const onParentAbort = () => controller.abort()
    if (ctx.signal.aborted) controller.abort()
    else ctx.signal.addEventListener('abort', onParentAbort, { once: true })

    const results: { item: string; output: string; failed: boolean }[] = items.map((item) => ({ item, output: '', failed: false }))
    let stopError: unknown
    let next = 0
    const capUsd = step.forEach?.perItemMaxUsd

    const runItem = async (index: number): Promise<void> => {
      const i = index + 1
      const prefix = `${path}#${i}/`
      const item = items[index] as string
      const itemCtx: Ctx = {
        signal: controller.signal,
        ...(stopOnFail ? { group } : {}),
        ...(ctx.escalate ? { escalate: true } : {}),
        each: { text: item, index: i, total: items.length },
        scope: new Map()
      }
      let itemPrevious = previous
      const spent = (): number => run.stepRuns.filter((r) => r.path.startsWith(prefix)).reduce((sum, r) => sum + (r.usage?.costUsd ?? 0), 0)
      try {
        // The run's own budget first: once it is spent, no further copy starts.
        checkBudget()
        for (const child of body) {
          const childPath = `${prefix}${child.id}`
          if (child.kind === 'loop' || child.kind === 'parallel' || child.kind === 'for-each') {
            await skip(child, childPath, i, 'Loops, parallel groups and for-each steps cannot be nested inside a for-each step.')
            continue
          }
          if (child.kind === 'pull-request' || child.kind === 'device') {
            await skip(child, childPath, i, 'Pull requests and devices change shared things, so they cannot run once per item.')
            continue
          }
          checkAbort(itemCtx)
          if (await skipIfNeeded(child, childPath, i, itemPrevious, itemCtx)) continue
          itemPrevious = await runLeaf(child, childPath, i, itemCtx, itemPrevious)
          if (capUsd !== undefined && spent() > capUsd) throw new Stop('failed', `Item ${i} went over its cost limit of $${capUsd}.`)
        }
        results[index] = { item, output: itemPrevious === previous ? '' : itemPrevious, failed: false }
        counts.done++
      } catch (error) {
        if (ctx.signal.aborted) throw error
        results[index] = { item, output: errorMessage(error), failed: true }
        counts.failed++
        if (stopOnFail && stopError === undefined) {
          stopError = error
          group.siblingStopped = true
          controller.abort()
        }
      }
    }

    const workers = Array.from({ length: Math.min(limits.concurrency, items.length) }, async () => {
      while (next < items.length && !controller.signal.aborted) {
        const index = next++
        await runItem(index)
      }
    })
    try {
      await Promise.all(workers)
    } finally {
      ctx.signal.removeEventListener('abort', onParentAbort)
    }

    for (const r of run.stepRuns) if (r.path.startsWith(`${path}#`) && r.usage) eachRun.usage = addUsage(eachRun.usage ?? ZERO, r.usage)
    eachRun.forEach = { ...counts }
    if (ctx.signal.aborted) {
      await finish('cancelled', 'Cancelled')
      throw new Stop('cancelled', 'Cancelled')
    }
    eachRun.output = joinItemOutputs(results)
    if (stopError !== undefined || counts.done === 0) {
      const error = stopError instanceof Stop ? stopError : new Stop('failed', stopError !== undefined ? errorMessage(stopError) : `Every item of "${step.title}" failed.`)
      await finish(error.status === 'cancelled' ? 'cancelled' : 'failed', error.message)
      throw error
    }
    if (counts.failed > 0) eachRun.error = `${counts.failed} of ${counts.total} items failed.`
    outputs.set(step.id, eachRun.output)
    await finish('succeeded')
    return eachRun.output
  }

  /**
   * Copy a seeded top-level step (and the children it owns) into this run, restoring `outputs`.
   * Returns the `previous` to continue with, or undefined when there is no usable seed for this step.
   */
  const reuseSeed = async (step: Step, path: string, previous: string, seeds: StepRun[]): Promise<string | undefined> => {
    const self = seeds.find((s) => s.path === path && s.stepId === step.id && (s.status === 'succeeded' || s.status === 'skipped'))
    if (!self) return undefined
    let lastChildOutput: string | undefined
    for (const original of seeds) {
      if (original.path !== path && !original.path.startsWith(`${path}#`) && !original.path.startsWith(`${path}/`)) continue
      const copy = structuredClone(original)
      upsert(copy)
      if (copy.status === 'succeeded') {
        if (copy.path !== path) lastChildOutput = copy.output
        if (!(copy.path === path && copy.kind === 'loop')) outputs.set(copy.stepId, copy.kind === 'command' ? commandOutputForPrompt(copy.output) : copy.output)
      }
      await emit({ type: 'step.finished', step: { ...copy } })
    }
    if (self.status !== 'succeeded') return previous
    if (self.kind === 'loop') return lastChildOutput ?? previous
    if (self.kind === 'parallel' || self.kind === 'for-each') return self.output || previous
    return self.output
  }

  const runSteps = async (steps: Step[], prefix: string, ctx: Ctx, previousIn: string, iteration?: number, seeds?: StepRun[]): Promise<string> => {
    let previous = previousIn
    let seeding = seeds !== undefined && seeds.length > 0
    let resumeFrom: StepRun | undefined
    for (const step of steps) {
      checkAbort(ctx)
      const path = `${prefix}${step.id}`
      if (seeding && seeds) {
        const restored = await reuseSeed(step, path, previous, seeds)
        if (restored !== undefined) {
          previous = restored
          continue
        }
        seeding = false // everything from the first unfinished step on runs for real
        resumeFrom = seeds.find((s) => s.path === path && s.stepId === step.id && (s.status === 'failed' || s.status === 'cancelled'))
      }
      if (await skipIfNeeded(step, path, iteration, previous, ctx)) continue
      if (step.kind === 'loop') previous = await runLoop(step, path, iteration, ctx, previous)
      else if (step.kind === 'parallel') previous = await runParallel(step, path, iteration, ctx, previous)
      else if (step.kind === 'for-each') previous = await runForEach(step, path, ctx, previous)
      else previous = await runLeaf(step, path, iteration, ctx, previous, resumeFrom)
      if (step.classifies) await widenVerification(parseVerificationPlan(previous), 'model')
      resumeFrom = undefined
    }
    return previous
  }

  try {
    if (factory.steps.every((s) => s.disabled)) throw new Stop('failed', 'This factory has no enabled steps.')
    await runSteps(factory.steps, '', { signal: options.signal }, '', undefined, options.seed)
    run.status = 'succeeded'
  } catch (error) {
    if (error instanceof Stop) {
      run.status = error.status
      run.error = error.message
    } else {
      run.status = 'failed'
      run.error = errorMessage(error)
    }
  }
  await Promise.allSettled([...usedProviders].map((p) => p.closeSessions?.(`${run.id}:`)))
  await Promise.allSettled([...mcpServers.values()].map((e) => e.mcp.close()))
  // Anything still pending after a stop was never reached.
  for (const step of run.stepRuns) if (step.status === 'running' || step.status === 'awaiting-approval') step.status = run.status === 'cancelled' ? 'cancelled' : 'failed'
  run.finishedAt = Date.now()
  return run
}

export function createRun(
  factory: Factory,
  input: string,
  extra: { trigger?: RunTrigger; resumedFrom?: string; origin?: WorkOrigin; requestId?: string; providerTierModels?: ProviderTierModels; dailyLimits?: RunDailyLimits; autonomy?: AutonomyPolicy; forEach?: Run['forEach']; followUpOf?: Run['followUpOf'] } = {}
): Run {
  return {
    id: newId('run'),
    factoryId: factory.id,
    factoryName: factory.name,
    input,
    status: 'running',
    startedAt: Date.now(),
    stepRuns: [],
    usage: { inputTokens: 0, outputTokens: 0 },
    factory: structuredClone(factory),
    ...(extra.trigger ? { trigger: extra.trigger } : {}),
    ...(extra.resumedFrom ? { resumedFrom: extra.resumedFrom } : {}),
    ...(extra.origin ? { origin: extra.origin } : {}),
    ...(extra.requestId ? { requestId: extra.requestId } : {}),
    ...(extra.providerTierModels && Object.keys(extra.providerTierModels).length ? { providerTierModels: structuredClone(extra.providerTierModels) } : {}),
    ...(extra.dailyLimits ? { dailyLimits: structuredClone(extra.dailyLimits) } : {}),
    // A run under `supervised` stores nothing, so it is byte-for-byte what it was before policies (ADR-0052).
    ...(extra.autonomy && detectPreset(extra.autonomy) !== 'supervised' ? { autonomy: structuredClone(extra.autonomy) } : {}),
    // Only stored when switched on, so a run without for-each steps is unchanged.
    ...(extra.forEach?.enabled ? { forEach: { ...extra.forEach } } : {}),
    ...(extra.followUpOf ? { followUpOf: { ...extra.followUpOf } } : {})
  }
}

export type { RunEvent }
