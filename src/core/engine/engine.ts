import { applyRoles } from '@shared/roles-helpers'
import { costOf, estimateTokens, newId, priceFor } from '@shared/domain-helpers'
import type {
  ApprovalCommand,
  AppPlatform,
  AppRunConfig,
  ApprovalGateKind,
  StagedFile,
  AutonomyPolicy,
  CommandAccess,
  Condition,
  DeviceActionName,
  DeviceStepConfig,
  DeviceTarget,
  Factory,
  ModelTier,
  ProviderTierModels,
  MobileTarget,
  ModelSourceInfo,
  Price,
  PullRequestOutcome,
  PullRequestPlan,
  Run,
  RunEvent,
  RunEventBody,
  RunDailyLimits,
  RunTrigger,
  Step,
  StepRun,
  Usage,
  WebActionName,
  WebRunConfig,
  WebUse,
  WorkOrigin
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
import type { StagingOverlay } from '../acp/overlay'
import type { argvOf, TerminalManager } from '../acp/terminals'
import type { writeArtifact } from '../artifacts'
import type { resolveDevicePaths } from '../devices/device-paths'
import { createToolHandler } from '../mcp/tools'
import { commandOutputForPrompt } from '../prompt-output'
import { planSlots, readsAhead, stablePrefix, type PlanSlot } from './cache-plan'
import type { AgentWorkspace } from '../providers/types'

/**
 * The few things only a machine with a disk and processes can do for an agent's files and terminals (ADR-0054). The engine asks
 * for them through the host, so it has no `fs` or `child_process` of its own; `node-workspace.ts` is the app's implementation.
 */
export interface WorkspaceKit {
  overlay(projectPath: string): StagingOverlay
  terminals(projectPath: string, policy: ConstructorParameters<typeof TerminalManager>[1]): TerminalManager
  writeArtifact: typeof writeArtifact
  argvOf: typeof argvOf
  /** Finds the project files a device step hands to its tools, confined to the project folder (ADR-0036). */
  resolveDevicePaths: typeof resolveDevicePaths
}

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
  /** The provider can continue its own conversation from step to step without being an ACP agent (the Claude CLI, ADR-0132). */
  continuesSessions?: boolean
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
/** What an edition did with the files a step proposed: those it wrote, and those it refused because their block never closed (ADR-0114). */
export interface ProposalsResult {
  written: { file: string; bytes: number }[]
  refused: { file: string; reason: 'unclosed' }[]
}

export interface EngineHost {
  resolveProvider(selector: ModelSelector, factory: Factory): Promise<ResolvedProvider>
  /** The `{{files}}` block. Called lazily, at most once per run. */
  buildFiles(factory: Factory): Promise<string>
  /** The `{{vault}}` block: notes of the project's Obsidian vault, read-only (ADR-0109). Says so in words when there is none. */
  buildVault?(factory: Factory): Promise<string>
  /** The `{{diff}}` block (capped working-tree diff; empty when there is no repository). Lazy, at most once per run. */
  buildDiff(factory: Factory, budget?: number): Promise<string>
  /** The `{{item}}` block for the GitHub / Notion item the run was started from. Lazy, at most once per run. */
  buildItem(origin: WorkOrigin): Promise<string>
  /** The paths the run has changed in its folder so far (empty when there is no repository). Used to widen verification (ADR-0085). */
  changedPaths?(factory: Factory): Promise<string[]>
  /**
   * A stamp of each path the run has changed so far: a content hash, or `null` when the file could not be read safely (a link, a path
   * outside the folder), which never matches. Taken after each round of a verified loop, so the last round reruns only what a fix
   * touched since it passed (ADR-0155). Absent, or a throw: every remembered category runs again, as ADR-0116 did.
   */
  changeStamps?(factory: Factory): Promise<Record<string, string | null>>
  /**
   * The end-to-end specs the run's change adds or changes since it left `base` (ADR-0156), for a `changedSpecs` command step: checked
   * paths of files that exist inside the folder, never a link. Optional: without it such a step fails and says so.
   */
  changedSpecs?(factory: Factory, base: string | undefined, planned?: readonly string[]): Promise<string[]>
  /**
   * Before a verification suite reads the project: puts back what the task was not allowed to change (ADR-0126) and says which files it
   * put back and why. Nothing here may throw into the run; an error means nothing was put back.
   */
  guardChanges?(factory: Factory): Promise<{ file: string; reason: string }[]>
  buildMemory(factory: Factory): Promise<string>
  /**
   * The skills a model step asked for: budgeted text, content hash and trust state. Optional so hosts without
   * skills keep working; a step that names skills then fails with a clear message.
   */
  resolveSkills?(factory: Factory, names: readonly string[]): Promise<ResolvedSkill[]>
  remember(factory: Factory, step: StepRun, text: string): Promise<string>
  /**
   * An edition's step after a generate or refine step succeeded (ADR-0093): the Autopilot edition writes the files the answer proposed
   * into the run's own worktree, so later checks and the pull request see them. Returns what it wrote and what it refused. Absent in the assisted app,
   * where a person applies proposals.
   */
  applyProposals?(run: Run, step: StepRun): Promise<ProposalsResult>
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
   * The local code quality server (ADR-0137): scans the project folder and returns the report as plain text. Optional; a quality step
   * then fails with a clear message. It never starts the server: when it is not ready the step fails and says so.
   */
  quality?: { analyse(input: { projectPath: string }): Promise<{ text: string; clean: boolean }> }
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
    capture?(url: string, delayMs: number, signal: AbortSignal): Promise<Uint8Array | undefined>
  }
  /** Keeps a screenshot a Device step took with the run (ADR-0036). Optional; without it the screenshot action reports that it cannot. */
  screenshots?: { save(runId: string, name: string, png: Uint8Array): Promise<void>; read?(runId: string, name: string): Promise<Uint8Array | null> }
  /** Forgeloop's own MCP tools for ACP agents (ADR-0056). Optional: without it agents get none. */
  agentTools?: { start(handler: ToolHandler): Promise<ForgeloopMcp> }
  /** What gives an agent staged files and terminals through the app (ADR-0054). Only the app has it; with none, a run that asks for them fails closed. */
  workspace?: WorkspaceKit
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
   * without a seed. A loop or parallel group that finished is reused whole; one that did not goes on from its
   * records (ADR-0113): a loop at its first unfinished round, a group at the children that did not finish.
   * For-each steps start again whole.
   */
  seed?: StepRun[]
  /** Messages a person sent while the run goes on: handed out (and forgotten) when a model step starts, so each is read once. */
  takeSteer?: () => string[]
}

import { makeBase } from './base'
import { makeGate } from './gate'
import { makeConditions } from './conditions'
import { makeLeaf } from './leaf'
import { makeWorkspace } from './workspace'
import { makeText } from './text'
import { makePullRequest } from './pull-request'
import { makeCommand } from './command'
import { makeDevice } from './device'
import { makeQuality } from './quality'
import { makeLoop } from './loop'
import { makeParallel } from './parallel'
import { makeForEach } from './for-each'
import { makeSteps } from './steps'
import { createRunContext } from './context'
import { Stop } from './common'
import { startNoticeWatch } from './notice'
export { MAX_REJECT_RETRIES, MAX_STEP_OUTPUT_CHARS } from './common'

/**
 * Execute a run to completion, mutating `run` (stepRuns, status, usage) and emitting events.
 * Never throws for workflow-level failures: the outcome is in `run.status` / `run.error`.
 */
export async function executeRun(options: ExecuteOptions): Promise<Run> {
  // (the notice watcher is started below, once the context exists)
  const c = createRunContext(options)
  const { run, factory, usedProviders, mcpServers } = c
  c.fns = {
    ...makeBase(c),
    ...makeGate(c),
    ...makeConditions(c),
    ...makeLeaf(c),
    ...makeWorkspace(c),
    ...makeText(c),
    ...makePullRequest(c),
    ...makeCommand(c),
    ...makeDevice(c),
    ...makeQuality(c),
    ...makeLoop(c),
    ...makeParallel(c),
    ...makeForEach(c),
    ...makeSteps(c),
  }
  const { runSteps } = c.fns

  const watch = startNoticeWatch(c)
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
  watch.stop()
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
    // Roles are applied once, here, so the run keeps the steps as they ran (ADR-0146).
    factory: applyRoles(structuredClone(factory)),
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
