import type { ApprovalDecision } from '@shared/api'
import { effectiveLimits, forEachEnabled, forEachGateText, joinItemOutputs, parseItemList } from '@shared/for-each'
import type { UsedSkill } from '@shared/skills'
import { appPlatformsOf, appRunIssues, appRunOf, costOf, describeAppRun, describeDeviceTest, describeTarget, deviceActionsOf, estimateTokens, formatUsd, isUnattendedTrigger, newId } from '@shared/domain-helpers'
import type { Artifact, DeviceUse, Factory, ProviderTierModels, Price, PrRef, PullRequestPlan, Run, RunDailyLimits, RunEvent, RunSearchHit, RunStatus, RunSummary, RunTrigger, RunWorkspace, Settings, Step, StepRun, Usage, WorkOrigin } from '@shared/domain'
import { withCurrentModelChoice } from '@shared/project-helpers'
import { resolveStepModel, type ProviderLike } from '@shared/model-strategy'
import { currentLevels } from '../lib/levels'
import { runLimitExceeded } from '@shared/spend'
import { ConditionError, DEFAULT_NO_BELOW, DEFAULT_YES_ABOVE, evaluateTextCondition, judgeOutcome } from '@shared/condition-helpers'
import { branchNameFor, itemLabel, splitTitleAndBody } from '@shared/workspace-helpers'
import { describeCondition } from '../lib/condition'
import { modelLabel } from '../lib/runs'
import { mockAppRun } from './mockAppRun'
import { mockProposedIndex } from './mockData'
import { acceptFollowUps, followUpsOf, isOpenFollowUp, patchFollowUp, type FollowUp } from '@shared/follow-ups'
import { MAX_QUESTION_ROUNDS, formatAnswers, parseQuestions, recommendedAnswers, resolveAnswers, stripQuestions, type AnsweredQuestion, type StepQuestion } from '@shared/questions'

/**
 * Simulated run engine for the mock API: streams text in small chunks on timers, pauses at approval
 * gates, iterates loops, runs parallel groups concurrently, evaluates `when` conditions, "runs" commands
 * (with approval unless the factory trusts them), retries steps with reviewer feedback, prices usage,
 * enforces budgets and can resume a stopped run. It mirrors the event protocol of the real engine.
 *
 * Things you can trigger from the task text:
 *  - the word "fail" (not "failing"/"failures"): the first model step of kind `generate` breaks mid-stream
 *  - "failing tests": the first `npm test`-style command exits 1 even outside a loop
 *  - a command containing "fail" exits 1
 */

type EventBody = RunEvent extends infer E ? (E extends RunEvent ? Omit<E, 'seq' | 'ts' | 'runId'> : never) : never

const FENCE = '```'
const CANCELLED = Symbol('cancelled')
/** Runs that already showed the simulated command request (it asks once per run). */
const askedToRun = new WeakSet<object>()
/** The mock prompts are tiny; scale token counts so costs and budgets look like real runs. */
const TOKEN_SCALE = 12
const MAX_RETRIES = 5

class RunAbort extends Error {
  constructor(
    readonly status: Extract<RunStatus, 'failed' | 'cancelled'>,
    message: string
  ) {
    super(message)
  }
}

interface LiveRun {
  run: Run
  events: RunEvent[]
  seq: number
  cancelled: boolean
  fast: boolean
  clock: () => number
  pending: Map<string, (decision: ApprovalDecision | typeof CANCELLED) => void>
}

export interface StartOverrides {
  providerId?: string
  model?: string
  trigger?: RunTrigger
  /** `resume`: the run being continued, and its finished steps (reused instead of re-run). */
  resumedFrom?: string
  prior?: StepRun[]
  /** `resume`: steps that stopped part-way, so a step that had its questions answered goes on from those answers (ADR-0074). */
  priorUnfinished?: StepRun[]
  /** The GitHub / Notion item the run works on (feeds `{{item}}`). */
  origin?: WorkOrigin
  /** Idempotency key chosen by the caller. */
  requestId?: string
  /** The follow-up of another run this run starts from (ADR-0084). */
  followUpOf?: { runId: string; followUpId: string }
  /** Resume: the branch or worktree the earlier run worked in, reused instead of making a new one. */
  workspace?: RunWorkspace
  /** Re-run / resume: the app mapping frozen on the earlier run (`null` = it had none). Unset = take the current Settings. */
  /** Re-run / resume: the app tier mapping frozen on the earlier run (`null` = it had none). Unset = take the current Settings. */
  providerTierModels?: ProviderTierModels | null
  /** Seeding: skip delays, auto-approve gates and use synthetic timestamps. */
  fast?: { startedAt: number }
}

export interface EngineDeps {
  /** The skills a step names (throws when one is missing), with their content hash and trust state. */
  skills?(factory: Factory, names: readonly string[]): UsedSkill[]
  defaultProviderId(): string | undefined
  providerName(id: string | undefined): string | undefined
  /** Providers as the resolver sees them (the same pure `resolveStepModel` the real engine uses). */
  providers(): ProviderLike[]
  /** Settings → model strategy, frozen on each new run. */
  /** Settings → tier mapping, frozen on each new run. */
  appProviderTierModels(): ProviderTierModels | undefined
  /** The daily limits as they are now, frozen on every run (ADR-0058). Optional so older seeding code keeps working. */
  appDailyLimits?(): RunDailyLimits | undefined
  /** Settings' for-each switch and caps (ADR-0072), frozen on each new run with the factory's own choice applied. */
  appForEach?(): Settings['forEach'] | undefined
  /** Price per million tokens for a provider/model, if the provider has pricing. */
  price(id: string | undefined, model: string | undefined): Price | undefined
  memoryText(factoryId: string): string
  /** The text `{{item}}` expands to for a run's origin ('' without one). */
  itemText(origin: WorkOrigin | undefined): string
  /** After a pull request opens: follow its checks when the app-wide switches allow it (ADR-0039). */
  followChecks(ref: PrRef, autoFix: boolean, factoryId: string): Promise<{ autoFix: boolean; factoryId: string } | undefined>
  projectFiles(): string[]
  fileExists(file: string): boolean
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms))

function renderPrompt(template: string, vars: Record<string, string>, outputs: Map<string, string>): string {
  return template.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_match, name: string) => {
    const ref = /^steps\.([^.\s]+)\.output$/.exec(name)
    if (ref) return outputs.get(ref[1] ?? '') ?? ''
    return vars[name] ?? ''
  })
}

function slug(input: string): string {
  return input.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'feature'
}

/** A step that reports follow-ups ends its answer with a block of two sample ones, so the demo shows what a real model would write. */
function reportingOutput(text: string, step: Step, input: string, reporting: boolean): string {
  if (!reporting) return text
  const topic = input.trim().split('\n')[0]?.slice(0, 60) || 'the task'
  const items = [
    { title: `Cover the edge cases of ${topic}`, detail: 'The empty and the very large input each need a test.', reason: 'Not part of this step.' },
    { title: 'Document the new option in the README', detail: 'One short paragraph and an example.', reason: 'A separate change.' }
  ]
  return `${text}\n\n${FENCE}followups\n${JSON.stringify(items)}\n${FENCE}`
}

function generateOutput(step: Step, input: string, iteration: number | undefined, feedback: string): string {
  const topic = input.trim().split('\n')[0]?.slice(0, 80) || 'the task'
  const name = slug(input)
  const revised = feedback ? `> Revised after your feedback: “${feedback.slice(0, 160)}”\n\n` : ''
  switch (step.kind) {
    case 'plan':
      return `## Plan for ${topic}\n\n1. Read the existing handlers in \`src/routes\` and the shared error type.\n2. Add a small, well-tested module in \`src/lib/${name}.ts\`.\n3. Wire it into \`src/index.ts\` behind a config flag.\n4. Cover the edge cases with tests.\n\n**Risks**\n\n- Behaviour changes for existing clients if the defaults are too strict.\n- The module must stay free of global state so it is easy to test.\n\n> Open question: should limits be configurable per route?`
    case 'generate':
      return `${revised}I'll implement **${topic}** as a small module plus the wiring.\n\n${FENCE}ts file=src/lib/${name}.ts\nexport interface Options {\n  limit: number\n  windowMs: number\n}\n\nexport function create(options: Options) {\n  const hits = new Map<string, number[]>()\n  return function allow(key: string, now = Date.now()): boolean {\n    const recent = (hits.get(key) ?? []).filter((t) => now - t < options.windowMs)\n    if (recent.length >= options.limit) return false\n    hits.set(key, [...recent, now])\n    return true\n  }\n}\n${FENCE}\n\nAnd the wiring in the entry point:\n\n${FENCE}ts file=src/index.ts\n${mockProposedIndex(name)}${FENCE}\n\nNotes:\n\n- Time is injectable, so tests do not need fake timers.\n- Keys are plain strings; callers decide what to rate limit on.`
    case 'review':
      if (step.id === 'security') return `Security review:\n\n- **Low** — \`ip\` can be spoofed behind a proxy; document that \`X-Forwarded-For\` must be trusted explicitly.\n- No injection surface: keys are only used as Map keys.\n\n**approved** with one note.`
      if ((iteration ?? 1) >= 2) return `Re-read the updated files: the window is now pruned on every call and the limit is validated.\n\n**LGTM** — no blocking issues left.`
      return `Found two issues:\n\n1. **Medium** — \`hits\` grows without bound for keys that never return. Prune stale keys.\n2. **Low** — \`limit\` and \`windowMs\` are not validated; a zero window disables limiting silently.\n\nPlease address both before merging.`
    case 'refine':
      return `${revised}Addressed the feedback (iteration ${iteration ?? 1}).\n\n${FENCE}ts file=src/lib/${name}.ts\nexport interface Options {\n  limit: number\n  windowMs: number\n}\n\nexport function create(options: Options) {\n  if (options.limit < 1 || options.windowMs < 1) throw new RangeError('limit and windowMs must be positive')\n  const hits = new Map<string, number[]>()\n  return function allow(key: string, now = Date.now()): boolean {\n    for (const [k, times] of hits) {\n      if (times.every((t) => now - t >= options.windowMs)) hits.delete(k)\n    }\n    const recent = (hits.get(key) ?? []).filter((t) => now - t < options.windowMs)\n    if (recent.length >= options.limit) return false\n    hits.set(key, [...recent, now])\n    return true\n  }\n}\n${FENCE}`
    case 'test':
      return `Regression tests:\n\n${FENCE}ts file=tests/${name}.test.ts\nimport { describe, expect, it } from 'vitest'\nimport { create } from '../src/lib/${name}'\n\ndescribe('${name}', () => {\n  it('blocks after the limit', () => {\n    const allow = create({ limit: 2, windowMs: 1000 })\n    expect([allow('a', 0), allow('a', 1), allow('a', 2)]).toEqual([true, true, false])\n  })\n\n  it('recovers after the window', () => {\n    const allow = create({ limit: 1, windowMs: 1000 })\n    allow('a', 0)\n    expect(allow('a', 1001)).toBe(true)\n  })\n})\n${FENCE}`
    case 'document':
      return `## Changelog\n\n### Added\n\n- Request rate limiting for ${topic}. Defaults to **100 requests per minute** per client.\n\n### Notes\n\n| Setting | Default |\n| --- | --- |\n| \`limit\` | 100 |\n| \`windowMs\` | 60000 |\n\nSee \`src/lib/${name}.ts\`.`
    case 'pull-request':
      return `${name.replace(/-/g, ' ')}\n\nAdds ${topic}.\n\n- New module in \`src/lib/${name}.ts\`, wired into \`src/index.ts\`.\n- Covered by tests.${feedback ? `\n\n> Revised after your feedback: “${feedback.slice(0, 120)}”` : ''}`
    case 'custom':
      // The seeded for-each demo: a list, then one short fix per item (ADR-0072).
      if (step.id === 'find-failing') return 'The failing tests:\n\n```json\n["checkout › applies the discount once", "cart › empty cart returns 200", "orders › rejects a negative quantity", "auth › refreshes an expired token"]\n```'
      if (step.id === 'fix-one') return `Fixed **${input.split('\n')[0]?.slice(0, 60) ?? 'the test'}**: the assertion now matches the new behaviour, and the edge case has its own test.`
      return `${revised}Here is a draft based on your input:\n\n- ${topic}\n- Keep the tone friendly and concise.\n- Lead with what changes for the customer.\n\n*Edit freely before sharing.*`
    case 'loop':
    case 'parallel':
    case 'for-each':
    case 'command':
    case 'device':
      return `${revised}Here is a draft based on your input:\n\n- ${topic}\n- Keep the tone friendly and concise.\n- Lead with what changes for the customer.\n\n*Edit freely before sharing.*`
  }
}

/**
 * What a step that may ask questions says (ADR-0061). An interview step (its id or title says grill or interview) asks four to five questions (some only for certain answers),
 * then one follow-up, then closes with `NO MORE QUESTIONS`; any other step asks one doubt first and then gives its usual answer.
 */
function askingOutput(step: Step, input: string, round: number, settled: readonly string[], usual: string): string {
  const topic = input.trim().split('\n')[0]?.slice(0, 80) || 'the task'
  /** As the model writes it: `when` is an object of earlier ids to option indexes, which the parser turns into conditions. */
  const block = (questions: Array<Omit<StepQuestion, 'when'> & { when?: Record<string, number[]> }>): string => `${FENCE}questions\n${JSON.stringify(questions, null, 2)}\n${FENCE}`
  const settledText = settled.length > 0 ? `**Settled so far**\n\n${settled.map((line) => `- ${line}`).join('\n')}\n\n` : ''
  if (/grill|interview/i.test(`${step.id} ${step.title}`)) {
    if (round === 0)
      return `${settledText}I read the project context, so I will only ask what it cannot tell me about **${topic}**.\n\n${block([
        // The suggestion is written second on purpose: the app moves it to the top, and the "when" indexes below follow the options as written here.
        { id: 'persist', question: 'Where should the tasks be stored between visits?', options: ['In localStorage, in this browser only', 'In a small JSON file on a server', 'Nowhere: a reload starts empty'], recommended: 1 },
        { id: 'quota', question: 'What should happen when localStorage is full?', options: ['Tell the person and keep working in memory', 'Drop the oldest finished tasks', 'Stop saving silently'], recommended: 0, when: { persist: [0] } },
        { id: 'server', question: 'Which kind of server should hold the JSON file?', options: ['A tiny Node server in this repository', 'An existing backend the team already runs'], recommended: 0, when: { persist: [1] } },
        { id: 'filter', question: 'Should the selected filter (All / Active / Done) survive a reload?', options: ['Yes, remember it with the tasks', 'No, always start on All', 'Keep it in the URL so it can be shared'], recommended: 1 },
        { id: 'counter', question: 'What does the “items left” counter count?', options: ['Only tasks that are not done', 'Every task in the list', 'Only the tasks the current filter shows'], recommended: 0 }
      ])}`
    if (round === 1)
      return `${settledText}One decision depends on those answers.\n\n${block([
        { id: 'empty', question: 'What should the list show when the current filter matches nothing?', options: ['A short message such as “Nothing here yet”', 'An empty list, with no message', 'Switch back to All automatically'], recommended: 0 }
      ])}`
    return `${settledText}NO MORE QUESTIONS`
  }
  if (round === 0)
    return `Before I go on, one thing I cannot read from the project.\n\n${block([
      { id: 'scope', question: `How far should ${topic} go for now?`, options: ['The smallest version that works', 'Include the edge cases we know about', 'Also prepare it for the next feature'], recommended: 0 }
    ])}`
  return `${settledText}${usual}`
}

/** The pretend result of running a shell command. */
function commandResult(command: string, input: string, iteration: number | undefined): { text: string; code: number } {
  const header = ''
  if (/fail/i.test(command)) {
    return { code: 1, text: `${header}Running checks...\nError: step "fail" always fails in the mock.\n` }
  }
  if (/\btest\b|vitest|jest/.test(command)) {
    const failing = iteration !== undefined ? iteration === 1 : /failing tests/i.test(input)
    if (failing) {
      return {
        code: 1,
        text: `${header}\n RUN  v3.0.0 /home/dev/projects/acme-api\n\n ✓ tests/users.test.ts (4)\n ✗ tests/orders.test.ts (6 | 2 failed)\n   × returns 400 for an empty cart\n     AssertionError: expected 500 to be 400\n   × keeps totals in cents\n     AssertionError: expected 10.5 to be 1050\n\n Test Files  1 failed | 1 passed (2)\n      Tests  2 failed | 8 passed (10)\n`
      }
    }
    return { code: 0, text: `${header}\n RUN  v3.0.0 /home/dev/projects/acme-api\n\n ✓ tests/users.test.ts (4)\n ✓ tests/orders.test.ts (6)\n\n Test Files  2 passed (2)\n      Tests  10 passed (10) - all tests passed\n` }
  }
  return { code: 0, text: `${header}ok  (0.4s)\n` }
}

export function extractArtifacts(
  runId: string,
  step: StepRun,
  exists: (file: string) => boolean
): Artifact[] {
  const found: Artifact[] = []
  for (const match of step.output.matchAll(/```([\w+-]*)[^\n]*?\bfile=(\S+)[^\n]*\n([\s\S]*?)```/g)) {
    const file = match[2] ?? ''
    found.push({ runId, path: step.path, file, language: match[1] || 'text', content: match[3] ?? '', exists: exists(file) })
  }
  return found
}

/**
 * A stand-in for TypeSafe's answer (ADR-0066): a probability that depends only on the question and the text, so the same
 * run reads the same twice. The real service is not contacted from the mock; the "ask a person" gate is not simulated either,
 * so an answer in between is treated as a no here.
 */
export function mockJudged(question: string, text: string): { probability: number; outcome: 'yes' | 'no' | 'unsure' } {
  let hash = 7
  for (const c of `${question}\n${text}`) hash = (hash * 31 + c.charCodeAt(0)) >>> 0
  const probability = Math.round((hash % 101)) / 100
  return { probability, outcome: judgeOutcome(probability, DEFAULT_YES_ABOVE, DEFAULT_NO_BELOW) }
}

function snippetAround(text: string, words: string[], radius = 70): string {
  const lower = text.toLowerCase()
  const index = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0))
  const start = Math.max(0, (Number.isFinite(index) ? index : 0) - radius)
  const end = Math.min(text.length, start + radius * 2 + (words[0]?.length ?? 0))
  const body = text.slice(start, end).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`
}

interface ExecContext {
  overrides: StartOverrides
  outputs: Map<string, string>
  state: { previous: string }
  /** Set while running inside a parallel group (children share nothing but the outputs map). */
  group?: { id: string }
  /** A loop pass past the loop's `escalateAfter`: model steps resolve as `strong` (ADR-0037). */
  escalate?: boolean
  /** One copy of a for-each step: the item for `{{each}}` (ADR-0072). */
  each?: { text: string; index: number; total: number }
}

export class MockRunEngine {
  private readonly runs = new Map<string, LiveRun>()
  private readonly listeners = new Set<(event: RunEvent) => void>()

  constructor(private readonly deps: EngineDeps) {}

  onEvent(listener: (event: RunEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  start(factory: Factory, input: string, overrides: StartOverrides = {}): string {
    const fast = overrides.fast
    let tick = 0
    const clock = fast ? () => fast.startedAt + 1_400 * tick++ : () => Date.now()
    const run: Run = {
      id: newId('run'),
      factoryId: factory.id,
      factoryName: factory.name,
      input,
      status: 'running',
      startedAt: clock(),
      stepRuns: [],
      usage: { inputTokens: 0, outputTokens: 0 },
      factory: structuredClone(factory),
      trigger: overrides.trigger ?? 'manual',
      ...(overrides.resumedFrom ? { resumedFrom: overrides.resumedFrom } : {}),
      ...(overrides.origin ? { origin: overrides.origin } : {}),
      ...(overrides.requestId ? { requestId: overrides.requestId } : {}),
      ...(overrides.followUpOf ? { followUpOf: { ...overrides.followUpOf } } : {})
    }
    // Like the real run manager: the branch or worktree is made before the run exists, and a failure means no run.
    let createdWorkspace: RunWorkspace | undefined
    if (overrides.workspace) run.workspace = structuredClone(overrides.workspace)
    else if (factory.workspace && factory.workspace.mode !== 'folder') {
      const config = { ...factory.workspace, mode: factory.workspace.mode }
      const sourcePath = factory.context.projectPath
      if (!sourcePath) throw new Error('This factory works on its own branch, so it needs a project folder. Set it on the project.')
      if (config.mode === 'worktree' && !config.worktreeRoot?.trim()) throw new Error('This factory works in a worktree, so it needs a folder for it. Set it on the project.')
      const branch = branchNameFor(config.branchPattern, { factory: factory.name, run: run.id, item: itemLabel(overrides.origin) })
      createdWorkspace = {
        mode: config.mode,
        sourcePath,
        path: config.mode === 'worktree' ? `${(config.worktreeRoot ?? '').replace(/\/+$/, '')}/${branch.replace(/\//g, '-')}` : sourcePath,
        branch,
        base: 'main'
      }
      run.workspace = createdWorkspace
    }
    if (run.workspace) run.factory.context.projectPath = run.workspace.path
    const providerTierModels = overrides.providerTierModels === undefined ? this.deps.appProviderTierModels() : (overrides.providerTierModels ?? undefined)
    if (providerTierModels && Object.keys(providerTierModels).length) run.providerTierModels = structuredClone(providerTierModels)
    const appForEach = this.deps.appForEach?.()
    if (forEachEnabled(factory, appForEach ? { forEach: appForEach } : undefined)) run.forEach = { enabled: true, maxItems: appForEach?.maxItems ?? 20, maxConcurrency: appForEach?.maxConcurrency ?? 3 }
    const dailyLimits = fast ? undefined : this.deps.appDailyLimits?.()
    if (dailyLimits) run.dailyLimits = structuredClone(dailyLimits)
    const live: LiveRun = { run, events: [], seq: 0, cancelled: false, fast: fast !== undefined, clock, pending: new Map() }
    this.runs.set(run.id, live)
    this.emit(live, { type: 'run.started', run: structuredClone(run) })
    if (createdWorkspace)
      this.emit(live, { type: 'workspace.created', mode: createdWorkspace.mode, path: createdWorkspace.path, branch: createdWorkspace.branch, ...(createdWorkspace.base ? { base: createdWorkspace.base } : {}) })
    void this.execute(live, overrides)
    return run.id
  }

  /** A new run that reuses the finished steps of a failed or cancelled one. */
  resume(runId: string, current?: Factory | null): string {
    const source = this.runs.get(runId)
    if (!source) throw new Error('Run not found')
    if (source.run.status !== 'failed' && source.run.status !== 'cancelled') throw new Error('Only a failed or cancelled run can be resumed.')
    return this.start(withCurrentModelChoice(source.run.factory, current), source.run.input, {
      trigger: 'resume',
      resumedFrom: runId,
      ...(source.run.origin ? { origin: source.run.origin } : {}),
      providerTierModels: source.run.providerTierModels ?? null,
      ...(source.run.workspace ? { workspace: source.run.workspace } : {}),
      prior: structuredClone(source.run.stepRuns.filter((s) => s.status === 'succeeded')),
      priorUnfinished: structuredClone(source.run.stepRuns.filter((s) => (s.status === 'failed' || s.status === 'cancelled') && s.answeredReview))
    })
  }

  cancel(runId: string): void {
    const live = this.runs.get(runId)
    if (!live) throw new Error('Run not found')
    live.cancelled = true
    for (const resolve of live.pending.values()) resolve(CANCELLED)
  }

  resolveApproval(runId: string, path: string, decision: ApprovalDecision): void {
    const resolve = this.runs.get(runId)?.pending.get(path)
    if (!resolve) throw new Error('Nothing is waiting for approval on this step')
    resolve(decision)
  }

  get(runId: string): Run | null {
    const live = this.runs.get(runId)
    return live ? structuredClone(live.run) : null
  }

  events(runId: string): RunEvent[] {
    return structuredClone(this.runs.get(runId)?.events ?? [])
  }

  delete(runId: string): void {
    if (!this.runs.delete(runId)) throw new Error('Run not found')
  }

  isActive(runId: string): boolean {
    const status = this.runs.get(runId)?.run.status
    return status === 'running' || status === 'awaiting-approval'
  }

  /** Archives (`at` set) or restores (`at` undefined) a run; false when it does not exist. */
  setArchived(runId: string, at: number | undefined): boolean {
    const live = this.runs.get(runId)
    if (!live) return false
    if (at === undefined) delete live.run.archivedAt
    else live.run.archivedAt = at
    return true
  }

  summaries(): RunSummary[] {
    return [...this.runs.values()].map(({ run }) => this.summary(run)).sort((a, b) => b.startedAt - a.startedAt)
  }

  private summary(run: Run): RunSummary {
    return {
      id: run.id,
      factoryId: run.factoryId,
      factoryName: run.factoryName,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      usage: run.usage.inputTokens + run.usage.outputTokens > 0 ? run.usage : this.sumUsage(run),
      input: run.input,
      stepCount: run.stepRuns.length,
      failedStep: run.stepRuns.find((s) => s.status === 'failed')?.title,
      models: [...new Set(run.stepRuns.map(modelLabel).filter((l): l is string => !!l))],
      ...(run.trigger ? { trigger: run.trigger } : {}),
      ...(run.origin ? { origin: run.origin } : {}),
      ...(run.requestId ? { requestId: run.requestId } : {}),
      ...(run.factory.projectId ? { projectId: run.factory.projectId } : {}),
      ...(run.archivedAt ? { archivedAt: run.archivedAt } : {}),
      ...(followUpsOf(run).some(isOpenFollowUp) ? { openFollowUps: followUpsOf(run).filter(isOpenFollowUp).length } : {})
    }
  }

  /** Changes one follow-up of a run and records the event that says so (ADR-0084). Steps keep their identity: only their list is swapped. */
  markFollowUp(runId: string, followUpId: string, change: Partial<FollowUp>, event: EventBody): void {
    const live = this.runs.get(runId)
    if (!live) throw new Error('Run not found.')
    for (const step of live.run.stepRuns) {
      const [changed] = patchFollowUp([step], followUpId, change)
      if (changed && changed !== step) step.followUps = changed.followUps
    }
    this.emit(live, event)
  }

  /** Full-text search over inputs, prompts and outputs. */
  search(query: string, limit = 30): RunSearchHit[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (words.length === 0) return []
    const matches = (text: string | undefined): boolean => !!text && words.every((w) => text.toLowerCase().includes(w))
    const hits: RunSearchHit[] = []
    for (const { run } of [...this.runs.values()].sort((a, b) => b.run.startedAt - a.run.startedAt)) {
      const summary = this.summary(run)
      if (matches(run.input)) hits.push({ run: summary, where: 'input', title: 'Task', snippet: snippetAround(run.input, words) })
      for (const step of run.stepRuns) {
        const text = matches(step.output) ? step.output : matches(step.prompt) ? step.prompt : undefined
        if (text) hits.push({ run: summary, where: step.path, title: step.iteration ? `${step.title} (iteration ${step.iteration})` : step.title, snippet: snippetAround(text, words) })
      }
    }
    return hits.slice(0, limit)
  }

  artifacts(runId: string, path: string): Artifact[] {
    const step = this.runs.get(runId)?.run.stepRuns.find((s) => s.path === path)
    return step ? extractArtifacts(runId, step, this.deps.fileExists) : []
  }

  recordApplied(runId: string, file: string, bytes: number): void {
    const live = this.runs.get(runId)
    if (live) this.emit(live, { type: 'artifact.applied', file, bytes })
  }

  recordPublished(runId: string, destination: string, url: string | undefined, bytes: number, path: string): void {
    const live = this.runs.get(runId)
    if (live) this.emit(live, { type: 'integration.published', destination, ...(url ? { url } : {}), bytes, path })
  }

  recordCommitted(runId: string | undefined, sha: string, files: string[], message: string): void {
    const live = runId ? this.runs.get(runId) : undefined
    if (live) this.emit(live, { type: 'git.committed', sha, files, message })
  }

  /* ------------------------------------------------------------------ */

  private emit(live: LiveRun, body: EventBody): void {
    // Like the real engine: deltas are ephemeral and reuse the last persisted seq.
    if (body.type !== 'step.delta') live.seq++
    const event = { ...body, seq: live.seq, ts: live.clock(), runId: live.run.id } as RunEvent
    if (event.type !== 'step.delta') live.events.push(event)
    for (const listener of this.listeners) listener(structuredClone(event))
  }

  private sumUsage(run: Run): Usage {
    let costUsd: number | undefined
    let inputTokens = 0
    let outputTokens = 0
    for (const s of run.stepRuns) {
      inputTokens += s.usage?.inputTokens ?? 0
      outputTokens += s.usage?.outputTokens ?? 0
      if (s.usage?.costUsd !== undefined) costUsd = (costUsd ?? 0) + s.usage.costUsd
    }
    return { inputTokens, outputTokens, ...(costUsd !== undefined ? { costUsd } : {}) }
  }

  private async execute(live: LiveRun, overrides: StartOverrides): Promise<void> {
    const { run } = live
    const outputs = new Map<string, string>()
    const state = { previous: '' }
    const context: ExecContext = { overrides, outputs, state }
    let status: RunStatus = 'succeeded'
    let error: string | undefined
    try {
      await this.runList(live, run.factory.steps, undefined, context)
    } catch (caught) {
      status = caught instanceof RunAbort ? caught.status : 'failed'
      error = caught instanceof Error ? caught.message : 'Unexpected error'
    }
    const usage = this.sumUsage(run)
    run.status = status
    run.usage = usage
    run.finishedAt = live.clock()
    if (error) run.error = error
    this.emit(live, { type: 'run.finished', status, usage, ...(error ? { error } : {}) })
  }

  private async runList(
    live: LiveRun,
    steps: readonly Step[],
    loop: { id: string; iteration: number } | undefined,
    context: ExecContext
  ): Promise<void> {
    for (const step of steps) {
      this.assertActive(live)
      const path = `${loop ? `${loop.id}#${loop.iteration}/` : ''}${context.group ? `${context.group.id}/` : ''}${step.id}`
      await this.runOne(live, step, path, loop?.iteration, context)
    }
  }

  private async runOne(live: LiveRun, step: Step, path: string, iteration: number | undefined, context: ExecContext): Promise<void> {
    if (step.disabled) {
      this.finishStep(live, this.begin(live, step, path, iteration, context, 'skipped', { skipReason: 'Step is disabled.' }), 'skipped')
      return
    }
    if (step.when) {
      let judgedWhy: string | undefined
      let missingOutput: string | undefined
      let pass: boolean
      if (step.when.op === 'judged') {
        const source = step.when.source === 'previous' ? context.state.previous : (context.outputs.get(step.when.source) ?? '')
        const question = (step.when.question ?? '').trim()
        const j = mockJudged(question, source)
        this.emit(live, { type: 'condition.judged', path, question, probability: j.probability, outcome: j.outcome })
        pass = j.outcome === 'yes'
        if (!pass) judgedWhy = `the AI ${j.outcome === 'no' ? 'answered no' : 'was not sure'} to “${question}” (${Math.round(j.probability * 100)}% yes)`
      } else {
        // The same rule the engine applies; an unusable pattern fails the step instead of skipping it.
        try {
          const verdict = evaluateTextCondition(step.when, context.state.previous, context.outputs)
          pass = verdict.pass
          if (!pass && verdict.reason?.includes('has no output')) missingOutput = verdict.reason
        } catch (caught) {
          if (!(caught instanceof ConditionError)) throw caught
          this.finishStep(live, this.begin(live, step, path, iteration, context, 'failed', { error: caught.message }), 'failed', caught.message)
          throw new RunAbort('failed', caught.message)
        }
      }
      if (!pass) {
        const label = (id: string): string => {
          const found = live.run.factory.steps.flatMap((s) => [s, ...(s.steps ?? [])]).find((s) => s.id === id)
          return found ? `${found.title} output` : id
        }
        const reason = missingOutput ?? `Condition not met: ${judgedWhy ?? describeCondition(step.when, label)}`
        this.finishStep(live, this.begin(live, step, path, iteration, context, 'skipped', { skipReason: reason }), 'skipped')
        return
      }
    }
    const reused = context.overrides.prior?.find((s) => s.path === path && s.kind !== 'loop' && s.kind !== 'parallel' && s.kind !== 'for-each')
    if (reused) {
      this.reuse(live, reused, context)
      return
    }
    if (step.kind === 'loop') await this.runLoop(live, step, context)
    else if (step.kind === 'parallel') await this.runParallel(live, step, path, context)
    else if (step.kind === 'for-each') await this.runForEach(live, step, path, context)
    else if (step.kind === 'command') await this.runCommand(live, step, path, iteration, context)
    else if (step.kind === 'device') await this.runDevice(live, step, path, iteration, context)
    else if (step.kind === 'pull-request') await this.runPullRequest(live, step, path, iteration, context)
    else await this.runStep(live, step, path, iteration, context)
  }

  private reuse(live: LiveRun, prior: StepRun, context: ExecContext): void {
    const copy = structuredClone(prior)
    live.run.stepRuns.push({ ...copy, status: 'running' })
    this.emit(live, { type: 'step.started', step: structuredClone({ ...copy, status: 'running' }) })
    const mine = live.run.stepRuns[live.run.stepRuns.length - 1] as StepRun
    mine.status = 'succeeded'
    this.emit(live, { type: 'step.finished', step: structuredClone(mine) })
    context.outputs.set(copy.stepId, copy.output)
    context.state.previous = copy.output
  }

  private async runLoop(live: LiveRun, step: Step, context: ExecContext): Promise<void> {
    const loopRun = this.begin(live, step, step.id, undefined, context, 'running')
    const max = step.maxIterations ?? 3
    let done = 0
    let stoppedOnText = false
    let stoppedJudged = false
    const stopLabel = step.stopWhen?.trim()
    const judgedQuestion = step.stopWhenJudged?.question.trim() || undefined
    try {
      for (let iteration = 1; iteration <= max; iteration++) {
        const before = live.run.stepRuns.length
        const passContext = step.escalateAfter !== undefined && iteration > step.escalateAfter ? { ...context, escalate: true } : context
        await this.runList(live, step.steps ?? [], { id: step.id, iteration }, passContext)
        done = iteration
        const produced = live.run.stepRuns.slice(before).map((s) => s.output.toLowerCase())
        if (stopLabel && produced.some((o) => o.includes(stopLabel.toLowerCase()))) {
          stoppedOnText = true
          break
        }
        const last = live.run.stepRuns.slice(before).filter((s) => s.status === 'succeeded').map((s) => s.output).pop()
        if (judgedQuestion && last) {
          const j = mockJudged(judgedQuestion, last)
          this.emit(live, { type: 'condition.judged', path: step.id, question: judgedQuestion, probability: j.probability, outcome: j.outcome })
          if (j.outcome === 'yes') {
            stoppedJudged = true
            break
          }
        }
      }
    } catch (caught) {
      loopRun.output = `Stopped during iteration ${done + 1} of up to ${max}.`
      this.finishStep(live, loopRun, caught instanceof RunAbort && caught.status === 'cancelled' ? 'cancelled' : 'failed')
      throw caught
    }
    loopRun.output = `Ran ${done} of up to ${max} iteration${max === 1 ? '' : 's'}.`
    // Same record the real engine writes, so the loop result shows in dev:ui too.
    loopRun.loopEnd = stoppedOnText
      ? { reason: 'stop-text', iterations: done, stopText: stopLabel }
      : stoppedJudged
        ? { reason: 'judged', iterations: done, ...(judgedQuestion ? { stopQuestion: judgedQuestion } : {}) }
        : stopLabel || judgedQuestion
          ? { reason: 'limit', iterations: done, ...(stopLabel ? { stopText: stopLabel } : {}), ...(judgedQuestion ? { stopQuestion: judgedQuestion } : {}) }
          : { reason: 'completed', iterations: done }
    context.outputs.set(step.id, loopRun.output)
    this.finishStep(live, loopRun, 'succeeded')
  }

  private async runParallel(live: LiveRun, step: Step, path: string, context: ExecContext): Promise<void> {
    const groupRun = this.begin(live, step, path, undefined, context, 'running')
    const base = context.state.previous
    const children = step.steps ?? []
    // Children run at the same time and cannot read each other; they all start from the same "previous".
    const results = await Promise.allSettled(
      children.map((child) =>
        this.runOne(live, child, `${step.id}/${child.id}`, undefined, {
          overrides: context.overrides,
          outputs: context.outputs,
          state: { previous: base },
          group: { id: step.id },
          ...(context.escalate ? { escalate: true } : {})
        })
      )
    )
    const joined = children
      .map((child) => `### ${child.title}\n${context.outputs.get(child.id) ?? '(no output)'}`)
      .join('\n\n')
    groupRun.output = `${children.length} step${children.length === 1 ? '' : 's'} ran in parallel.`
    const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (failure) {
      const reason = failure.reason as unknown
      this.finishStep(live, groupRun, reason instanceof RunAbort && reason.status === 'cancelled' ? 'cancelled' : 'failed', reason instanceof Error && !(reason instanceof RunAbort && reason.status === 'cancelled') ? reason.message : undefined)
      throw reason
    }
    context.outputs.set(step.id, joined)
    context.state.previous = joined
    this.finishStep(live, groupRun, 'succeeded')
  }

  /** The same rules as the engine's for-each (shared/for-each.ts): a list from an earlier output, one copy per item, a few at a time. */
  private async runForEach(live: LiveRun, step: Step, path: string, context: ExecContext): Promise<void> {
    const eachRun = this.begin(live, step, path, undefined, context, 'running')
    if (!live.run.forEach?.enabled) {
      const message = `"${step.title}" runs steps for each item, which is switched off for this factory. Turn it on in the factory settings or in Settings → General.`
      this.finishStep(live, eachRun, 'failed', message)
      throw new RunAbort('failed', message)
    }
    const limits = effectiveLimits(step.forEach, { forEach: { enabled: true, maxItems: live.run.forEach.maxItems, maxConcurrency: live.run.forEach.maxConcurrency } })
    const source = step.forEach?.source ?? 'previous'
    const base = context.state.previous
    const text = source === 'previous' ? base : (context.outputs.get(source) ?? '')
    const { items, dropped } = parseItemList(text, limits.maxItems)
    eachRun.forEach = { total: items.length, done: 0, failed: 0, dropped }
    if (items.length === 0) {
      this.finishStep(live, eachRun, 'skipped')
      return
    }
    eachRun.prompt = forEachGateText(items, limits.concurrency, dropped)
    await this.awaitGate(live, eachRun, 'before', step)
    const body = (step.steps ?? []).filter((s) => s.kind !== 'loop' && s.kind !== 'parallel' && s.kind !== 'for-each' && s.kind !== 'pull-request' && s.kind !== 'device')
    const stopOnFail = (step.forEach?.onItemFail ?? 'continue') === 'stop'
    const results = items.map((item) => ({ item, output: '', failed: false }))
    let next = 0
    let stopped: unknown
    const worker = async (): Promise<void> => {
      while (next < items.length && stopped === undefined) {
        const index = next++
        const item = items[index] as string
        const scope = new Map(context.outputs)
        const itemContext: ExecContext = { overrides: context.overrides, outputs: scope, state: { previous: base }, each: { text: item, index: index + 1, total: items.length }, ...(context.escalate ? { escalate: true } : {}) }
        try {
          await this.runList(live, body, { id: step.id, iteration: index + 1 }, itemContext)
          results[index] = { item, output: itemContext.state.previous, failed: false }
          ;(eachRun.forEach as NonNullable<StepRun['forEach']>).done++
        } catch (caught) {
          if (live.cancelled) throw caught
          results[index] = { item, output: caught instanceof Error ? caught.message : String(caught), failed: true }
          ;(eachRun.forEach as NonNullable<StepRun['forEach']>).failed++
          if (stopOnFail) stopped = caught
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(limits.concurrency, items.length) }, worker))
    eachRun.output = joinItemOutputs(results)
    const counts = eachRun.forEach as NonNullable<StepRun['forEach']>
    if (stopped !== undefined || counts.done === 0) {
      const message = stopped instanceof Error ? stopped.message : `Every item of "${step.title}" failed.`
      this.finishStep(live, eachRun, 'failed', message)
      throw new RunAbort('failed', message)
    }
    context.outputs.set(step.id, eachRun.output)
    context.state.previous = eachRun.output
    this.finishStep(live, eachRun, 'succeeded', counts.failed > 0 ? `${counts.failed} of ${counts.total} items failed.` : undefined)
  }

  private begin(
    live: LiveRun,
    step: Step,
    path: string,
    iteration: number | undefined,
    context: ExecContext,
    status: StepRun['status'],
    extra: Partial<StepRun> = {}
  ): StepRun {
    const isModel = step.kind !== 'loop' && step.kind !== 'parallel' && step.kind !== 'command' && step.kind !== 'device' && (step.kind !== 'pull-request' || step.pullRequest?.writer === 'model')
    const providers = this.deps.providers()
    const resolution = resolveStepModel({
      step,
      ...(context.escalate ? { escalate: true } : {}),
      override: { providerId: context.overrides.providerId, model: context.overrides.model },
      factory: live.run.factory,
      providerTierModels: live.run.providerTierModels,
      levels: currentLevels(),
      defaultProviderId: this.deps.defaultProviderId(),
      providers
    })
    // `auto`: the mock's "first ready provider" is simply the first enabled one.
    const fallback = resolution.providerId ? undefined : providers.find((p) => p.enabled)
    const providerId = resolution.providerId ?? fallback?.id
    const model = resolution.model ?? (fallback?.defaultModel || undefined)
    const stepRun: StepRun = {
      path,
      stepId: step.id,
      title: step.title,
      kind: step.kind,
      ...(iteration !== undefined ? { iteration } : {}),
      status,
      ...(isModel && providerId ? { providerId, providerName: this.deps.providerName(providerId) } : {}),
      ...(isModel && model ? { model } : {}),
      ...(isModel && providerId ? { modelSource: resolution.source } : {}),
      ...(isModel ? { prompt: this.renderStepPrompt(live, step, iteration, context, '', '') } : {}),
      ...(isModel ? this.skillsFor(live, step) : {}),
      ...(step.kind === 'command' ? { command: step.command ?? '' } : {}),
      output: '',
      startedAt: live.clock(),
      ...extra
    }
    live.run.stepRuns.push(stepRun)
    this.emit(live, { type: 'step.started', step: structuredClone(stepRun) })
    return stepRun
  }

  private skillsFor(live: LiveRun, step: Step): { skills?: UsedSkill[] } {
    const names = step.skills ?? live.run.factory.skills ?? []
    if (names.length === 0 || !this.deps.skills) return {}
    return { skills: this.deps.skills(live.run.factory, names) }
  }

  private renderStepPrompt(live: LiveRun, step: Step, iteration: number | undefined, context: ExecContext, feedback: string, rejected: string): string {
    return renderPrompt(
      step.prompt,
      {
        input: live.run.input,
        memory: this.deps.memoryText(live.run.factoryId),
        files: `Project files:\n${this.deps.projectFiles().map((f) => `- ${f}`).join('\n')}`,
        vault: 'Notes from the Obsidian vault "Notes" (mock):\n### File: Tasks/Write the release notes.md\nKeep it to five bullets.',
        previous: context.state.previous,
        iteration: String(iteration ?? ''),
        diff: 'diff --git a/src/index.ts b/src/index.ts\n@@ -1,3 +1,4 @@ (mock working tree diff)',
        item: this.deps.itemText(live.run.origin),
        feedback,
        rejected,
        each: context.each?.text ?? '',
        'each.index': context.each ? String(context.each.index) : '',
        'each.total': context.each ? String(context.each.total) : ''
      },
      context.outputs
    )
  }

  private finishStep(live: LiveRun, stepRun: StepRun, status: StepRun['status'], error?: string, tokens?: { input: number; output: number }): void {
    stepRun.status = status
    stepRun.finishedAt = live.clock()
    if (error) stepRun.error = error
    const isModel = stepRun.kind !== 'loop' && stepRun.kind !== 'parallel' && stepRun.kind !== 'command' && stepRun.kind !== 'device' && (stepRun.kind !== 'pull-request' || stepRun.providerId !== undefined)
    if (isModel && stepRun.prompt !== undefined && status === 'succeeded') {
      const inputTokens = tokens?.input ?? estimateTokens(stepRun.prompt) * TOKEN_SCALE
      const outputTokens = tokens?.output ?? estimateTokens(stepRun.output) * TOKEN_SCALE
      const price = this.deps.price(stepRun.providerId, stepRun.model)
      const cost = costOf({ inputTokens, outputTokens }, price)
      stepRun.usage = { inputTokens, outputTokens, ...(cost !== undefined ? { costUsd: cost } : {}) }
    }
    this.emit(live, { type: 'step.finished', step: structuredClone(stepRun) })
  }

  /** Fails the run once the factory budget is passed (checked after every finished step, like the engine). */
  private checkBudget(live: LiveRun): void {
    const daily = runLimitExceeded(live.run)
    if (daily) throw new RunAbort('failed', daily)
    const budget = live.run.factory.budget
    if (!budget) return
    const used = this.sumUsage(live.run)
    const tokens = used.inputTokens + used.outputTokens
    if (budget.maxCostUsd !== undefined && used.costUsd !== undefined && used.costUsd > budget.maxCostUsd) {
      throw new RunAbort('failed', `Budget exceeded: estimated cost ${formatUsd(used.costUsd)} is over the ${formatUsd(budget.maxCostUsd)} limit.`)
    }
    if (budget.maxTokens !== undefined && tokens > budget.maxTokens) {
      throw new RunAbort('failed', `Budget exceeded: ${tokens.toLocaleString('en-US')} tokens is over the ${budget.maxTokens.toLocaleString('en-US')} limit.`)
    }
  }

  private async runCommand(live: LiveRun, step: Step, path: string, iteration: number | undefined, context: ExecContext): Promise<void> {
    const stepRun = this.begin(live, step, path, iteration, context, 'running')
    try {
      if (!live.run.factory.trustCommands || step.gate === 'before') await this.awaitGate(live, stepRun, 'before', step)
      if (step.target) {
        const label = describeTarget(step.target)
        const device: DeviceUse = { kind: step.target.kind, id: `${step.target.kind}:mock`, label, bootedByForgeloop: step.target.kind !== 'browser', reused: false, bootMs: step.target.kind === 'browser' ? 0 : 6200 }
        stepRun.device = device
        this.emit(live, { type: 'device.ready', path, device })
        await this.pause(live, 200)
      }
      const result = commandResult(step.command ?? '', live.run.input, iteration)
      const lines = result.text.split('\n')
      for (const [i, line] of lines.entries()) {
        this.assertActive(live)
        const chunk = i < lines.length - 1 ? `${line}\n` : line
        if (chunk === '') continue
        stepRun.output += chunk
        this.emit(live, { type: 'step.delta', path, text: chunk })
        await this.pause(live, 90)
      }
      const footer = `\n[exit code ${result.code}]`
      stepRun.output += footer
      this.emit(live, { type: 'step.delta', path, text: footer })
      stepRun.exitCode = result.code
      if (result.code !== 0 && !step.allowFailure) {
        throw new RunAbort('failed', `Command exited with code ${result.code}.`)
      }
      if (step.gate === 'after') await this.awaitGate(live, stepRun, 'after', step)
      context.outputs.set(step.id, stepRun.output)
      context.state.previous = stepRun.output
      this.finishStep(live, stepRun, 'succeeded')
    } catch (caught) {
      const abort = caught instanceof RunAbort ? caught : new RunAbort('failed', caught instanceof Error ? caught.message : 'Unexpected error')
      this.finishStep(live, stepRun, abort.status === 'cancelled' ? 'cancelled' : 'failed', abort.status === 'cancelled' ? undefined : abort.message)
      throw abort
    }
  }

  /** A "Run the app" step: check it, ask first, then run each platform it has on, pretending (web, then Android, then iOS). */
  private async runDevice(live: LiveRun, step: Step, path: string, iteration: number | undefined, context: ExecContext): Promise<void> {
    const stepRun = this.begin(live, step, path, iteration, context, 'running')
    const app = appRunOf(step)
    try {
      const platforms = appPlatformsOf(app)
      const unpicked = (['android', 'ios'] as const).find((platform) => app?.[platform] && !app[platform]?.target)
      const problem = !app
        ? `Device step "${step.title}" has no settings.`
        : unpicked
          ? `Choose an emulator or simulator for "${step.title}".`
          : Object.values(appRunIssues(app))[0]
      if (!app || problem) throw new RunAbort('failed', problem ?? 'The step is not set up.')
      const several = platforms.length > 1
      stepRun.prompt = describeAppRun(app).join('\n')
      if (!live.run.factory.trustCommands || step.gate === 'before') await this.awaitGate(live, stepRun, 'before', step)
      stepRun.deviceActions = []
      stepRun.screenshots = []
      if (several) stepRun.devices = []
      const write = (text: string): void => {
        stepRun.output += text
        this.emit(live, { type: 'step.delta', path, text })
      }
      const record = (platform: 'web' | 'android' | 'ios', result: { action: NonNullable<StepRun['deviceActions']>[number]['action']; ok: boolean; ms: number; detail?: string }): void => {
        const full = { ...result, ...(several ? { platform } : {}) }
        stepRun.deviceActions = [...(stepRun.deviceActions ?? []), full]
        this.emit(live, { type: 'device.action', path, ...full })
        write(`${full.ok ? '✓' : '✗'} ${full.action} (${(full.ms / 1000).toFixed(1)}s)\n`)
      }

      if (app.web) {
        const web = app.web
        if (several) write('── Web ──\n')
        await this.pause(live, 500)
        record('web', { action: 'start-server', ok: true, ms: 400 })
        await this.pause(live, 400)
        record('web', { action: 'wait-ready', ok: true, ms: 2100 })
        stepRun.web = { url: web.url, reused: false, keep: web.keep, readyMs: 2100 }
        this.emit(live, { type: 'web.ready', path, web: stepRun.web })
        write(`web: ${web.url} (started in 2.5s)\n`)
        if (web.open) record('web', { action: 'open-browser', ok: true, ms: 120 })
        if (web.screenshot) {
          await this.pause(live, 300 + (web.screenshotDelaySec ?? 0) * 100)
          record('web', { action: 'screenshot', ok: true, ms: 900 })
          stepRun.screenshots = [...(stepRun.screenshots ?? []), { name: `${path.replace(/[^\w-]+/g, '_')}-${(stepRun.screenshots?.length ?? 0) + 1}.png`, bytes: 48213 }]
        }
        // A server left running stays up after the run, and the project's Run app button shows it.
        if (web.keep === 'until-stopped' && live.run.factory.projectId) mockAppRun.leaveRunning(live.run.factory.projectId, web.url, live.run.id)
      }

      for (const platform of ['android', 'ios'] as const) {
        const config = app[platform]
        if (!config?.target) continue
        const full = { ...config, platform }
        if (several) write(`── ${platform === 'ios' ? 'iOS' : 'Android'} ──\n`)
        const device: DeviceUse = { kind: config.target.kind, id: `${config.target.kind}:mock`, label: describeTarget(config.target), bootedByForgeloop: true, reused: false, bootMs: 6200 }
        await this.pause(live, 500)
        stepRun.device ??= device
        if (several) stepRun.devices = [...(stepRun.devices ?? []), device]
        this.emit(live, { type: 'device.ready', path, device })
        write(`device: ${device.label} (started in 6.2s)\n`)
        for (const action of deviceActionsOf(full)) {
          this.assertActive(live)
          if (action === 'test') write(`▶ ${describeDeviceTest(full) ?? 'tests'}\n`)
          await this.pause(live, action === 'test' ? 600 : action === 'screenshot' && config.screenshotDelaySec ? 300 + config.screenshotDelaySec * 100 : 300)
          if (action === 'test') write('> Task :app:connectedDebugAndroidTest\nStarting 4 tests on ' + device.label + '\nFinished 4 tests, 4 passed\n')
          const ms = action === 'install' ? 3400 : action === 'test' ? 18200 : 900
          record(platform, { action, ok: true, ms, ...(action === 'uninstall' ? { detail: 'It was not installed.' } : {}) })
          if (action === 'screenshot') stepRun.screenshots = [...(stepRun.screenshots ?? []), { name: `${path.replace(/[^\w-]+/g, '_')}-${(stepRun.screenshots?.length ?? 0) + 1}.png`, bytes: 48213 }]
          if (action === 'test') {
            write('exit code: 0\n')
            stepRun.exitCode = 0
          }
        }
      }
      if (step.gate === 'after') await this.awaitGate(live, stepRun, 'after', step)
      context.outputs.set(step.id, stepRun.output)
      context.state.previous = stepRun.output
      this.finishStep(live, stepRun, 'succeeded')
    } catch (caught) {
      const abort = caught instanceof RunAbort ? caught : new RunAbort('failed', caught instanceof Error ? caught.message : 'Unexpected error')
      this.finishStep(live, stepRun, abort.status === 'cancelled' ? 'cancelled' : 'failed', abort.status === 'cancelled' ? undefined : abort.message)
      throw abort
    }
  }

  /** A pull-request step: the text, then the plan, then (always) the user's approval, then commit, push and open. */
  private async runPullRequest(live: LiveRun, step: Step, path: string, iteration: number | undefined, context: ExecContext): Promise<void> {
    const stepRun = this.begin(live, step, path, iteration, context, 'running')
    const config = step.pullRequest ?? { writer: 'template' as const, draft: true }
    try {
      let feedback = ''
      let shown = ''
      for (;;) {
        let title: string
        let body: string
        if (config.writer === 'model') {
          await this.pause(live, 400)
          ;({ title, body } = splitTitleAndBody(generateOutput(step, live.run.input, iteration, feedback)))
        } else {
          const vars = {
            input: live.run.input,
            previous: context.state.previous,
            iteration: String(iteration ?? ''),
            memory: this.deps.memoryText(live.run.factoryId),
            diff: 'diff --git a/src/index.ts b/src/index.ts\n@@ -1,3 +1,4 @@ (mock working tree diff)',
            item: this.deps.itemText(live.run.origin),
            files: '',
            feedback: '',
            rejected: ''
          }
          title = config.title?.trim() ? renderPrompt(config.title, vars, context.outputs) : (live.run.origin?.title ?? live.run.factoryName)
          body = renderPrompt(config.body ?? '{{previous}}', vars, context.outputs)
        }
        const plan = this.pullRequestPlan(live, step, title, body)
        stepRun.pullRequest = { plan }
        shown = `${plan.title}\n\n${plan.body}`
        stepRun.output = shown
        this.emit(live, { type: 'step.delta', path, text: shown })
        // Always asked, whatever the step's gate says. What is written is the plan, so edited text is ignored.
        const outcome = await this.awaitGate(live, stepRun, 'after', step)
        stepRun.output = shown
        if (!outcome.retry) break
        feedback = outcome.reason ?? ''
        stepRun.retries = (stepRun.retries ?? 0) + 1
        stepRun.output = ''
        stepRun.status = 'running'
        this.emit(live, { type: 'step.started', step: structuredClone(stepRun) })
      }
      const plan = (stepRun.pullRequest as { plan: PullRequestPlan }).plan
      await this.pause(live, 600)
      const number = 100 + (live.run.id.length * 7 + plan.head.length * 13) % 800
      const url = `https://github.com/${plan.repo}/pull/${number}`
      const sha = Math.random().toString(16).slice(2, 9).padEnd(7, '0')
      if (plan.commit) this.emit(live, { type: 'git.committed', sha, files: plan.files.map((f) => f.path), message: plan.title })
      this.emit(live, { type: 'git.pushed', remote: 'origin', branch: plan.head, repo: plan.repo, sha: sha.padEnd(40, '0') })
      this.emit(live, { type: 'pr.opened', repo: plan.repo, number, url, head: plan.head, base: plan.base, draft: plan.draft, existing: false, path })
      stepRun.pullRequest = { plan, result: { number, url, existing: false } }
      const after = step.pullRequest?.afterOpen
      if (after?.follow) {
        const followed = await this.deps.followChecks({ repo: plan.repo, number }, after.autoFix === true, after.fixFactoryId?.trim() || live.run.factoryId).catch(() => undefined)
        if (followed) this.emit(live, { type: 'ci.watch.added', repo: plan.repo, number, autoFix: followed.autoFix, factoryId: followed.factoryId, path })
      }
      stepRun.output = url
      context.outputs.set(step.id, url)
      context.state.previous = url
      this.finishStep(live, stepRun, 'succeeded')
    } catch (caught) {
      const abort = caught instanceof RunAbort ? caught : new RunAbort('failed', caught instanceof Error ? caught.message : 'Unexpected error')
      this.finishStep(live, stepRun, abort.status === 'cancelled' ? 'cancelled' : 'failed', abort.status === 'cancelled' ? undefined : abort.message)
      throw abort
    }
  }

  /** What the mock pretends the project holds: the files the earlier steps proposed. */
  private pullRequestPlan(live: LiveRun, step: Step, title: string, body: string): PullRequestPlan {
    const config = step.pullRequest
    const origin = live.run.origin?.ref
    const name = slug(live.run.input)
    const head = config?.branch?.trim() || live.run.workspace?.branch || branchNameFor(live.run.factory.workspace?.branchPattern, { factory: live.run.factoryName, run: live.run.id, item: itemLabel(live.run.origin) })
    return {
      repo: origin?.source === 'github' ? origin.repo : 'acme/api',
      head,
      base: config?.base?.trim() || live.run.workspace?.base || 'main',
      title: title.replace(/\s+/g, ' ').trim().slice(0, 256) || live.run.factoryName,
      body: `${body.trim()}\n\n_Opened by Forgeloop · run ${live.run.id}_`,
      draft: config?.draft !== false,
      files: config?.branch ? [] : [{ path: `src/lib/${name}.ts`, code: '??' }, { path: 'src/index.ts', code: ' M' }],
      commit: !config?.branch,
      createBranch: !config?.branch && !live.run.workspace,
      ...(config?.branch ? { commitsAhead: 2 } : {}),
      digest: 'mock'
    }
  }

  private async runStep(
    live: LiveRun,
    step: Step,
    path: string,
    iteration: number | undefined,
    context: ExecContext
  ): Promise<void> {
    const stepRun = this.begin(live, step, path, iteration, context, 'running')
    let feedback = ''
    let rejected = ''
    const spent = { input: 0, output: 0 }
    /** Questions with suggested answers (ADR-0061): the step may stop to ask, and the answers go back to the "model". */
    const asking = step.askQuestions === true && step.kind !== 'command' && step.kind !== 'device' && step.kind !== 'pull-request'
    /** Work the "model" noticed but left out (ADR-0084). */
    const reporting = step.reportFollowUps === true && step.kind !== 'command' && step.kind !== 'device' && step.kind !== 'pull-request'
    let rounds = 0
    const settled: string[] = []
    // Resume: the person already answered this step's questions, so it goes on from those answers instead of asking again.
    const answeredBefore = context.overrides.priorUnfinished?.find((s) => s.path === path)
    if (asking && answeredBefore?.answeredReview) {
      rounds = answeredBefore.questionRounds ?? 0
      feedback = answeredBefore.answeredReview.feedback
      rejected = answeredBefore.answeredReview.rejected
      stepRun.questionRounds = rounds
      stepRun.answeredReview = structuredClone(answeredBefore.answeredReview)
    }
    try {
      if (step.gate === 'before' || stepRun.skills?.some((k) => !k.trusted)) await this.awaitGate(live, stepRun, 'before', step)
      for (const skill of stepRun.skills ?? [])
        this.emit(live, { type: 'skill.used', path, name: skill.name, source: skill.source, sha256: skill.sha256, files: 1, truncated: false, trusted: skill.trusted })
      for (;;) {
        await this.pause(live, 500)
        await this.maybeAskToRunCommand(live, stepRun)
        // A for-each copy answers about its own item.
        const usual = reportingOutput(generateOutput(step, context.each?.text ?? live.run.input, iteration, feedback), step, live.run.input, reporting)
        const text = asking && rounds < MAX_QUESTION_ROUNDS ? askingOutput(step, live.run.input, rounds, settled, usual) : usual
        const fails =
          !context.overrides.prior && /\bfail(s|ed|ure)?\b/i.test(live.run.input) && step.kind === 'generate' && (stepRun.retries ?? 0) === 0
        const limit = fails ? Math.floor(text.length * 0.4) : text.length
        for (let i = 0; i < limit; ) {
          this.assertActive(live)
          const size = 6 + Math.floor(Math.random() * 18)
          const chunk = text.slice(i, Math.min(limit, i + size))
          i += chunk.length
          stepRun.output += chunk
          this.emit(live, { type: 'step.delta', path, text: chunk })
          await this.pause(live, 22 + Math.random() * 30)
        }
        if (fails) throw new RunAbort('failed', 'Provider returned 529: overloaded_error. Try again in a moment.')

        const asked = asking && rounds < MAX_QUESTION_ROUNDS ? parseQuestions(stepRun.output) : []
        if (asked.length > 0) {
          const unattended = isUnattendedTrigger(live.run.trigger)
          const auto = live.fast || (unattended && step.whenNobodyAnswers !== 'wait')
          const outcome = auto ? { kind: 'answered' as const, answered: this.suggestedAnswers(asked) } : await this.awaitQuestions(live, stepRun, asked)
          if (outcome.kind === 'approved') {
            stepRun.output = stripQuestions(outcome.output ?? stepRun.output)
            break
          }
          if (outcome.kind === 'retry') {
            feedback = outcome.reason
            rejected = stepRun.output
            stepRun.retries = (stepRun.retries ?? 0) + 1
          } else {
            rounds++
            stepRun.questionRounds = rounds
            stepRun.answeredReview = { feedback: formatAnswers(outcome.answered), rejected: stepRun.output }
            this.emit(live, { type: 'questions.answered', path, round: rounds, auto, answers: outcome.answered })
            for (const a of outcome.answered) settled.push(`${a.question} → ${a.answer}`)
            feedback = formatAnswers(outcome.answered)
            rejected = stepRun.output
          }
          spent.input += estimateTokens(stepRun.prompt ?? '') * TOKEN_SCALE
          spent.output += estimateTokens(stepRun.output) * TOKEN_SCALE
          stepRun.output = ''
          stepRun.prompt = this.renderStepPrompt(live, step, iteration, context, feedback, rejected)
          stepRun.status = 'running'
          this.emit(live, { type: 'step.started', step: structuredClone(stepRun) })
          continue
        }

        if (step.gate !== 'after') break
        const outcome = await this.awaitGate(live, stepRun, 'after', step)
        if (!outcome.retry) break
        // Reviewer asked for another attempt: count what this attempt cost, then start over with their feedback.
        spent.input += estimateTokens(stepRun.prompt ?? '') * TOKEN_SCALE
        spent.output += estimateTokens(stepRun.output) * TOKEN_SCALE
        feedback = outcome.reason ?? ''
        rejected = stepRun.output
        stepRun.retries = (stepRun.retries ?? 0) + 1
        stepRun.output = ''
        stepRun.prompt = this.renderStepPrompt(live, step, iteration, context, feedback, rejected)
        stepRun.status = 'running'
        this.emit(live, { type: 'step.started', step: structuredClone(stepRun) })
      }
      // Only the answer the step finished with counts, and the block never reaches later steps (ADR-0084).
      if (reporting) {
        const accepted = acceptFollowUps(stepRun.output, followUpsOf(live.run))
        if (accepted) {
          stepRun.output = accepted.output
          if (accepted.items.length > 0) {
            stepRun.followUps = accepted.items
            this.emit(live, { type: 'step.follow-ups', path, items: structuredClone(accepted.items) })
          }
        }
      }
      context.outputs.set(step.id, stepRun.output)
      context.state.previous = stepRun.output
      this.finishStep(live, stepRun, 'succeeded', undefined, {
        input: spent.input + estimateTokens(stepRun.prompt ?? '') * TOKEN_SCALE,
        output: spent.output + estimateTokens(stepRun.output) * TOKEN_SCALE
      })
    } catch (caught) {
      const abort = caught instanceof RunAbort ? caught : new RunAbort('failed', caught instanceof Error ? caught.message : 'Unexpected error')
      this.finishStep(live, stepRun, abort.status === 'cancelled' ? 'cancelled' : 'failed', abort.status === 'cancelled' ? undefined : abort.message)
      throw abort
    }
    this.checkBudget(live)
  }

  /**
   * Stands in for a CLI provider asking whether it may run something (ADR-0034), so `dev:ui` can show the panel. It asks
   * once per run, only when the factory's command access is above "edits" (and, for schedule and CI runs, opted in),
   * and only for a command on the factory's ask-first list. A denial is told to the "model" and the step carries on.
   */
  private async maybeAskToRunCommand(live: LiveRun, stepRun: StepRun): Promise<void> {
    const factory = live.run.factory
    const access = factory.commandAccess
    const unattended = isUnattendedTrigger(live.run.trigger)
    if (live.fast || askedToRun.has(live) || !access || access.level === 'edits') return
    if (unattended && factory.unattendedCommandAccess !== true) return
    const text = 'git push origin HEAD'
    if (!access.ask.some((prefix) => text === prefix || text.startsWith(`${prefix} `))) return
    askedToRun.add(live)
    const command = { tool: 'Bash', text }
    stepRun.status = 'awaiting-approval'
    stepRun.gate = 'command'
    stepRun.pendingCommand = command
    live.run.status = 'awaiting-approval'
    this.emit(live, { type: 'approval.requested', path: stepRun.path, gate: 'command', step: structuredClone(stepRun) })
    const decision = await new Promise<ApprovalDecision | typeof CANCELLED>((resolve) => live.pending.set(stepRun.path, resolve))
    live.pending.delete(stepRun.path)
    if (decision === CANCELLED) throw new RunAbort('cancelled', 'Run cancelled')
    const reason = decision.action === 'reject' ? decision.reason : undefined
    this.emit(live, { type: 'approval.resolved', path: stepRun.path, action: decision.action === 'approve' ? 'approve' : 'reject', edited: false, command, ...(reason ? { reason } : {}) })
    stepRun.status = 'running'
    delete stepRun.gate
    delete stepRun.pendingCommand
    live.run.status = live.pending.size === 0 ? 'running' : 'awaiting-approval'
  }

  private suggestedAnswers(questions: StepQuestion[]): AnsweredQuestion[] {
    const checked = resolveAnswers(questions, recommendedAnswers(questions))
    return checked.ok ? checked.answered : []
  }

  /** The gate of a step that asked questions: waits for answers, "approve" (go on without answering), "stop" or another attempt. */
  private async awaitQuestions(
    live: LiveRun,
    stepRun: StepRun,
    questions: StepQuestion[]
  ): Promise<{ kind: 'answered'; answered: AnsweredQuestion[] } | { kind: 'approved'; output?: string } | { kind: 'retry'; reason: string }> {
    for (;;) {
      stepRun.status = 'awaiting-approval'
      stepRun.gate = 'after'
      stepRun.questions = questions
      live.run.status = 'awaiting-approval'
      this.emit(live, { type: 'approval.requested', path: stepRun.path, gate: 'after', step: structuredClone(stepRun) })
      const decision = await new Promise<ApprovalDecision | typeof CANCELLED>((resolve) => live.pending.set(stepRun.path, resolve))
      live.pending.delete(stepRun.path)
      if (decision === CANCELLED) throw new RunAbort('cancelled', 'Run cancelled')
      const leave = (): void => {
        stepRun.status = 'running'
        delete stepRun.gate
        delete stepRun.questions
        live.run.status = live.pending.size === 0 ? 'running' : 'awaiting-approval'
      }
      if (decision.action === 'answer') {
        const checked = resolveAnswers(questions, decision.answers)
        if (!checked.ok) continue
        this.emit(live, { type: 'approval.resolved', path: stepRun.path, action: 'approve', edited: false })
        leave()
        return { kind: 'answered', answered: checked.answered }
      }
      if (decision.action === 'approve') {
        this.emit(live, { type: 'approval.resolved', path: stepRun.path, action: 'approve', edited: false })
        leave()
        return { kind: 'approved', ...(decision.editedOutput !== undefined ? { output: decision.editedOutput } : {}) }
      }
      const retry = decision.retry === true && (stepRun.retries ?? 0) < MAX_RETRIES
      this.emit(live, { type: 'approval.resolved', path: stepRun.path, action: 'reject', edited: false, ...(decision.reason ? { reason: decision.reason } : {}), ...(retry ? { retry: true } : {}) })
      leave()
      if (retry) return { kind: 'retry', reason: decision.reason ?? '' }
      throw new RunAbort('cancelled', `Rejected at the "${stepRun.title}" gate${decision.reason ? `: ${decision.reason}` : ''}`)
    }
  }

  private async awaitGate(
    live: LiveRun,
    stepRun: StepRun,
    gate: 'before' | 'after',
    step: Step
  ): Promise<{ retry: false } | { retry: true; reason?: string }> {
    if (live.fast) return { retry: false }
    stepRun.status = 'awaiting-approval'
    stepRun.gate = gate
    live.run.status = 'awaiting-approval'
    this.emit(live, { type: 'approval.requested', path: stepRun.path, gate, step: structuredClone(stepRun) })
    const decision = await new Promise<ApprovalDecision | typeof CANCELLED>((resolve) => live.pending.set(stepRun.path, resolve))
    live.pending.delete(stepRun.path)
    if (decision === CANCELLED) throw new RunAbort('cancelled', 'Run cancelled')
    const edited = decision.action === 'approve' && decision.editedOutput !== undefined && decision.editedOutput !== stepRun.output
    const reason = decision.action === 'reject' ? decision.reason : undefined
    const retry = decision.action === 'reject' && decision.retry === true && gate === 'after'
    this.emit(live, {
      type: 'approval.resolved',
      path: stepRun.path,
      action: decision.action === 'approve' ? 'approve' : 'reject',
      edited,
      ...(reason ? { reason } : {}),
      ...(retry ? { retry: true } : {})
    })
    stepRun.status = 'running'
    delete stepRun.gate
    // Several steps can be waiting at once (parallel groups); the run is running again only when none is.
    live.run.status = live.pending.size === 0 ? 'running' : 'awaiting-approval'
    if (decision.action === 'reject') {
      if (retry && (stepRun.retries ?? 0) < MAX_RETRIES) return { retry: true, reason }
      const why = retry ? `retry limit (${MAX_RETRIES}) reached` : reason
      throw new RunAbort('cancelled', `Rejected at the "${step.title}" gate${why ? `: ${why}` : ''}`)
    }
    if (edited && decision.editedOutput !== undefined) stepRun.output = decision.editedOutput
    return { retry: false }
  }

  private assertActive(live: LiveRun): void {
    if (live.cancelled) throw new RunAbort('cancelled', 'Run cancelled')
  }

  private async pause(live: LiveRun, ms: number): Promise<void> {
    if (!live.fast) await sleep(ms)
    this.assertActive(live)
  }
}
