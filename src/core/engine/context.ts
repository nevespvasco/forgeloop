import type { ApprovalCommand, ApprovalGateKind, AutonomyPolicy, CommandAccess, Condition, Factory, Run, Step, StepRun, GateChoice } from '@shared/domain'
import type { ApprovalDecision } from '@shared/api'
import { type RunVerification, type VerificationCategory, type VerificationSource } from '@shared/verification'
import { type AnsweredQuestion, type StepQuestion } from '@shared/questions'
import type { ResolvedSkill } from '@shared/skills'
import type { GenerateRequest, ModelProvider, PermissionAnswer, PermissionAsk } from '../providers/types'
import { type PolicyRequest } from '../policy/decide'
import type { ForgeloopMcp } from '../mcp/host'
import type { StagingOverlay } from '../acp/overlay'
import { type PlanSlot } from './cache-plan'
import type { AgentWorkspace } from '../providers/types'
import type { EngineEvent, EngineHost, ExecuteOptions, ModelSelector, ResolvedProvider } from './engine'
import { isUnattendedTrigger } from '@shared/domain-helpers'
import type { Ctx, Judgement, Stop } from './common'

/**
 * Everything the step executors of one run share: the run itself, what it reads and the few things that change while it
 * goes (open gates, what it verifies, the staging overlay, the cache plan). Each executor module builds its functions from
 * this one object; `fns` is how they call each other, filled in once all of them are made.
 */
export interface RunContext {
  options: ExecuteOptions
  run: Run
  host: EngineHost
  factory: Factory
  /** The outputs of the run's steps, by step id (a for-each copy reads its own scope first). */
  outputs: Map<string, string>
  /** The policy the run froze at its start. Absent means `supervised`: the original behaviour, untouched (ADR-0052). */
  policy: AutonomyPolicy | undefined
  attended: boolean
  allowAlways: Set<string>
  /** Providers that may hold sessions open for this run; they are closed when it ends (ADR-0055). */
  usedProviders: Set<ModelProvider>
  /** What a step's agent tools may reveal: the trusted skills it resolved and the output before it (ADR-0056). */
  stepScope: Map<string, { skills: ResolvedSkill[]; previous: string }>
  /** Forgeloop's MCP server per scope (the whole run when sessions are shared, else one call), closed when the scope ends. */
  mcpServers: Map<string, { mcp: ForgeloopMcp; current: { stepRun: StepRun; ctx: Ctx; access: { commandAccess?: CommandAccess; allowEdits: boolean } } }>
  /** Answers already received in this run, by question and text: asking the same thing about the same text again costs a request and changes nothing. */
  judged: Map<string, number>
  cacheHints: Map<string, NonNullable<GenerateRequest['cache']>>
  stableChars: Map<string, number>
  /** The pool key of the conversation each scope continues (ADR-0132): a scope whose conversation grew too large moves to a new key. */
  sessionKeys: Map<string, string>
  /** Gates open at the same time (parallel steps): the run is "awaiting" until the last one closes. */
  pendingGates: number
  /** What this run verifies (ADR-0085); it only ever grows. */
  verification: RunVerification | undefined
  /** What a verified loop remembers between its rounds (ADR-0116): the categories that passed and are not run again until the last round. */
  verifyMemory: VerifyMemory | undefined
  overlay: StagingOverlay | undefined
  plannedSlots: PlanSlot[] | undefined
  /** The executors of the run, by name: how they call one another. */
  fns: Fns
}

export interface VerifyMemory {
  skip: Set<VerificationCategory>
  passedRound: Map<VerificationCategory, number>
  /** This round only confirms: the one before had no failure, and nothing is fixed in it. */
  confirming: boolean
  /** By step id, what the changed files held just before a command of the project's checks (ADR-0172) or the task coverage (ADR-0176) last ran, and in which round. */
  checkedOn: Map<string, { round: number; stamps: Record<string, string | null> | undefined }>
  /** What the project's checks warned about in the last round: a round that does not run them again still says it. */
  checkWarnings: string[]
}

export interface Fns {
  outputsOf: (ctx: Ctx) => ReadonlyMap<string, string>
  closeStepMcp: (path: string) => Promise<void>
  askHuman: (stepRun: StepRun, ctx: Ctx, question: string) => Promise<string | undefined>
  filesBlock: () => Promise<string>
  /** Forget the cached project files so the next `{{files}}` reads the project again. */
  resetFiles: () => void
  vaultBlock: () => Promise<string>
  memoryBlock: () => Promise<string>
  diffBlock: (budget?: number) => Promise<string>
  /** Forget the cached diff so the next `{{diff}}` reads the project again. */
  resetDiff: () => void
  itemBlock: () => Promise<string>
  emit: (event: EngineEvent) => Promise<void>
  planVerification: () => Promise<RunVerification>
  widenVerification: (categories: Iterable<VerificationCategory>, source: VerificationSource) => Promise<void>
  sleep: (ms: number, signal: AbortSignal) => Promise<void>
  cancelStop: (ctx: Ctx) => Stop
  checkAbort: (ctx: Ctx) => void
  checkBudget: () => void
  upsert: (step: StepRun) => void
  awaitDecision: (step: StepRun, which: ApprovalGateKind, ctx: Ctx, command?: ApprovalCommand, questions?: StepQuestion[], choices?: GateChoice[]) => Promise<ApprovalDecision>
  commandGate: (step: StepRun, ask: PermissionAsk, ctx: Ctx, access?: { commandAccess?: CommandAccess; allowEdits: boolean }) => Promise<PermissionAnswer>
  gate: (
    step: StepRun,
    which: 'before' | 'after',
    ctx: Ctx,
    retriesSoFar?: number,
    /** What the policy is asked. A pull-request step's approval is `pull-request`, never an ordinary gate (ADR-0033). Default: an ordinary gate. */
    request?: PolicyRequest,
    /** False for gates the policy must not settle (a skill whose content is not trusted, ADR-0020). Default: true. */
    policyMayDecide?: boolean,
    /** Questions the model asked (ADR-0061): the gate then waits for answers, and the autonomy policy never settles it. */
    questions?: StepQuestion[],
    /** A person picks one of these (ADR-0145): the policy never settles it, and with nobody there the step fails. */
    choices?: GateChoice[]
  ) => Promise<{ retry: false; decision: Extract<ApprovalDecision, { action: 'approve' }>; answered?: AnsweredQuestion[] } | { retry: true; reason: string }>
  judge: (path: string, question: string, text: string, limits: { yesAbove: number; noBelow: number }, ctx: Ctx) => Promise<Judgement>
  doubtText: (question: string, j: Judgement, what: string) => string
  askAboutCondition: (stepRun: StepRun, ctx: Ctx, question: string, j: Judgement, what: string) => Promise<boolean | undefined>
  judgedLimits: (limits: { question?: string; yesAbove?: number; noBelow?: number }) => { question: string; yesAbove: number; noBelow: number }
  evaluateJudged: (step: Step, when: Condition, path: string, iteration: number | undefined, previous: string, ctx: Ctx, ask?: string) => Promise<{ pass: boolean; reason?: string }>
  skip: (step: Step, path: string, iteration: number | undefined, reason: string) => Promise<void>
  skipIfNeeded: (step: Step, path: string, iteration: number | undefined, previous: string, ctx: Ctx) => Promise<boolean>
  recordFollowUps: (stepRun: StepRun) => Promise<void>
  runLeaf: (step: Step, path: string, iteration: number | undefined, ctx: Ctx, previous: string, resumeFrom?: StepRun) => Promise<string>
  buildWorkspace: (
    stepRun: StepRun, ctx: Ctx, projectPath: string | undefined, access: { commandAccess?: CommandAccess; allowEdits: boolean }
  ) => { workspace?: AgentWorkspace; finish: (succeeded: boolean) => Promise<void> }
  selectorOf: (step: Step, escalate: boolean | undefined) => ModelSelector
  planCache: (step: Step, stepRun: StepRun, resolved: ResolvedProvider, promptChars: number) => Promise<void>
  /** `maxDurationSec` is the step's own wall-clock limit for the call (ADR-0125). */
  produceText: (stepRun: StepRun, resolved: ResolvedProvider, system: string, ctx: Ctx, maxDurationSec?: number) => Promise<void>
  producePullRequest: (
    step: Step, stepRun: StepRun, resolved: ResolvedProvider | undefined, system: string, previous: string, iteration: number | undefined, ctx: Ctx
  ) => Promise<void>
  openPullRequest: (step: Step, stepRun: StepRun, ctx: Ctx) => Promise<void>
  produceCommand: (step: Step, stepRun: StepRun, command: string, ctx: Ctx, argv?: { file: string; args: string[] }) => Promise<void>
  produceDevice: (step: Step, stepRun: StepRun, ctx: Ctx) => Promise<void>
  produceQuality: (step: Step, stepRun: StepRun, ctx: Ctx) => Promise<void>
  verificationSuites: (steps: readonly Step[], base: string) => { step: Step; rel: string }[]
  prepareVerificationRound: (suites: { step: Step }[]) => Promise<void>
  verificationResults: (suites: { step: Step; rel: string }[], prefix: string) => { category: VerificationCategory; verdict: 'pass' | 'fail'; findings: string[]; warnings?: string[] }[]
  /** `seeds`: the records of an earlier run of this step, when a resume goes on inside it (ADR-0113). */
  runLoop: (step: Step, path: string, iteration: number | undefined, ctx: Ctx, previousIn: string, seeds?: StepRun[]) => Promise<string>
  runParallel: (step: Step, path: string, iteration: number | undefined, ctx: Ctx, previous: string, seeds?: StepRun[]) => Promise<string>
  runForEach: (step: Step, path: string, ctx: Ctx, previous: string) => Promise<string>
  /** Copy one record of an earlier run into this run, with the output later steps read. `setOutput: false` leaves the outputs alone. */
  restoreSeed: (original: StepRun, setOutput?: boolean) => Promise<StepRun>
  reuseSeed: (step: Step, path: string, previous: string, seeds: StepRun[]) => Promise<string | undefined>
  runSteps: (steps: Step[], prefix: string, ctx: Ctx, previousIn: string, iteration?: number, seeds?: StepRun[]) => Promise<string>
}

export function createRunContext(options: ExecuteOptions): RunContext {
  const { run, host } = options
  return {
    options,
    run,
    host,
    factory: run.factory,
    outputs: new Map(),
    policy: run.autonomy,
    attended: !isUnattendedTrigger(run.trigger),
    allowAlways: new Set(),
    usedProviders: new Set(),
    stepScope: new Map(),
    mcpServers: new Map(),
    judged: new Map(),
    cacheHints: new Map(),
    stableChars: new Map(),
    sessionKeys: new Map(),
    pendingGates: 0,
    verifyMemory: undefined,
    verification: run.verification,
    overlay: undefined,
    plannedSlots: undefined,
    fns: {} as Fns
  }
}
