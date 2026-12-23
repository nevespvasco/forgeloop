import type { AgentToolCall, Run, RunEvent, StepRun } from '@shared/domain'
import { VERIFICATION_LABEL, isVerificationCategory } from '@shared/verification'
import { formatMs, formatTokens } from '@autopilot/shared/report'
import type { TaskRow } from '@autopilot/shared/types'
import type { OrchestrationNode, OrchestrationStatus, PlannedStep } from './work'

/**
 * Everything the app recorded about one step of a task, for the page's "Step by step" tab (ADR-0180). Pure and Zod-free. A card of the
 * drawing is not one step: it stands for every round of its step, for the steps under it, or for something that is no step at all.
 * Every string that comes from a run is hostile text: it is shown as it is, never as Markdown and never as a link.
 */

/** A path without its round marks: the same step in every round. */
export const anyRound = (path: string): string => path.replace(/#\d+/g, '')
const topOf = (path: string): string => path.split(/[/#]/)[0] ?? path

export interface StepChoice {
  card: string
  /** The step record that is open; none for the overview of a card that is no step. */
  path?: string
}

/** The card a step is shown on: its own (in any round), the card that sums up its hidden siblings, its stage, else the plan or the task. */
export function cardOf(path: string, cards: readonly Pick<OrchestrationNode, 'id' | 'tag'>[]): string {
  const key = anyRound(path)
  const own = cards.find((c) => anyRound(c.id) === key)
  if (own) return own.id
  const top = topOf(path)
  const more = cards.find((c) => c.id === `${top}/more`)
  // A group of reviewers is a holder, not a check: it belongs to the stage.
  if (more && key !== top && !cards.some((c) => anyRound(c.id).startsWith(`${key}/`))) return more.id
  if (cards.some((c) => c.id === top)) return top
  return 'task'
}

/** The step records behind a card, in the order they were recorded. The task's own card has them all, so no step is ever out of reach. */
export function stepsOfCard(card: string, cards: readonly Pick<OrchestrationNode, 'id' | 'tag'>[], steps: readonly StepRun[]): StepRun[] {
  if (card === 'task') return [...steps]
  const slice = /^(.+)\/slice-\d+$/.exec(card)?.[1]
  if (slice) return steps.filter((s) => topOf(s.path) === slice)
  if (card.endsWith('/more')) return steps.filter((s) => cardOf(s.path, cards) === card)
  const key = anyRound(card)
  if (key.includes('/')) return steps.filter((s) => anyRound(s.path) === key)
  const plan = cards.find((c) => c.tag === 'PLAN')?.id === card
  // What the app does around the plan (measuring the base, planning the change, cutting it into slices) has no card of its own.
  return steps.filter((s) => topOf(s.path) === key || (plan && cardOf(s.path, cards) === 'task'))
}

/** What a press on the drawing, its timeline or its log means: an id there is a card or the path of one step. */
export function choiceOf(id: string, cards: readonly Pick<OrchestrationNode, 'id' | 'tag'>[], steps: readonly StepRun[]): StepChoice {
  if (cards.some((c) => c.id === id)) {
    const own = steps.find((s) => s.path === id)
    if (own) return { card: id, path: id }
    const last = id.includes('/') ? stepsOfCard(id, cards, steps).filter((s) => anyRound(s.path) === anyRound(id)).at(-1) : undefined
    return last ? { card: id, path: last.path } : { card: id }
  }
  return steps.some((s) => s.path === id) ? { card: cardOf(id, cards), path: id } : { card: 'task' }
}

/** The card to mark on the drawing: the one the open step is drawn on, also when it was picked from the list of its stage. */
export function markedCard(choice: StepChoice, cards: readonly Pick<OrchestrationNode, 'id' | 'tag'>[]): string {
  // The steps of the fix run and of a slice are not drawn: their card stays.
  if (choice.path === undefined || choice.card === 'fixes' || /\/slice-\d+$/.test(choice.card)) return choice.card
  const own = cardOf(choice.path, cards)
  return own === 'task' ? choice.card : own
}

/** What happens on GitHub or in the tracker, after the run: no step of the app is behind these cards. */
const OUTSIDE = new Set(['ci', 'approval', 'merge', 'writeback'])
export const isOutside = (card: string): boolean => OUTSIDE.has(card)

/** What to open before anybody pressed anything: what runs, else what failed, else the task as a whole. */
export function automaticChoice(cards: readonly OrchestrationNode[], steps: readonly StepRun[]): StepChoice {
  const inner = cards.filter((c) => c.id !== 'task')
  const leaves = [...inner.filter((c) => c.id.includes('/')), ...inner.filter((c) => !c.id.includes('/'))]
  const card = (['running', 'failed'] as const).map((status) => leaves.find((c) => c.status === status && stepsOfCard(c.id, cards, steps).length > 0)).find(Boolean)
  return choiceOf(card?.id ?? 'task', cards, steps)
}

const STATUS: Record<StepRun['status'], { status: OrchestrationStatus; label: string }> = {
  pending: { status: 'queued', label: 'Not started' },
  running: { status: 'running', label: 'Running' },
  'awaiting-approval': { status: 'needs', label: 'Waits for you' },
  succeeded: { status: 'done', label: 'Done' },
  failed: { status: 'failed', label: 'Failed' },
  skipped: { status: 'queued', label: 'Skipped' },
  cancelled: { status: 'failed', label: 'Stopped' }
}

export interface StepVerdict {
  /** The name of what was judged. */
  label: string
  passed: boolean
  unjudged: boolean
  /** The machine was at fault, not the code (ADR-0169). */
  environment: boolean
  findings: string[]
  warnings: string[]
}

function planned(steps: readonly PlannedStep[] | undefined, id: string): PlannedStep | undefined {
  for (const s of steps ?? []) {
    if (s.id === id) return s
    const inner = planned(s.steps, id)
    if (inner) return inner
  }
  return undefined
}

type RunFacts = Pick<Run, 'stepRuns'> & { factory?: { steps?: readonly PlannedStep[] } }

/** What the round concluded about the thing this step judges. A reviewer that found something ends its step well: only this says it did not pass. */
export function verdictOf(step: StepRun, run: RunFacts, events: readonly RunEvent[]): StepVerdict | undefined {
  const category = planned(run.factory?.steps, step.stepId)?.verifies
  const at = /^([^#/]+)#(\d+)\//.exec(step.path)
  if (!category || !at || step.status === 'skipped' || step.status === 'running') return undefined
  const round = events.filter((e): e is Extract<RunEvent, { type: 'verification.round' }> => e.type === 'verification.round' && e.path === at[1] && e.round === Number(at[2])).at(-1)
  const result = round?.results.find((r) => r.category === category)
  if (!result) return undefined
  // Several commands share a category: one that passed is not blamed for the one that failed.
  if (step.kind === 'command' && result.verdict === 'fail' && step.exitCode === 0) return undefined
  return {
    label: isVerificationCategory(category) ? VERIFICATION_LABEL[category] : category,
    passed: result.verdict === 'pass',
    unjudged: result.unjudged === true,
    environment: result.environment === true,
    findings: result.findings ?? [],
    warnings: result.warnings ?? []
  }
}

/** How the step went, in a word and a colour. An exit code or a verdict says more than "the step ended". */
export function outcomeOf(step: StepRun, verdict?: StepVerdict): { status: OrchestrationStatus; label: string } {
  if (step.status === 'succeeded') {
    if (step.kind === 'command' && typeof step.exitCode === 'number' && step.exitCode !== 0) return { status: 'failed', label: 'Did not pass' }
    if (verdict && !verdict.passed) return { status: 'failed', label: verdict.unjudged ? 'No clear answer' : 'Did not pass' }
    if (verdict?.passed) return { status: 'done', label: 'Passed' }
  }
  return STATUS[step.status]
}

const money = (n: number): string => `$${n > 0 && n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`
export const tookOf = (step: Pick<StepRun, 'startedAt' | 'finishedAt' | 'status'>, now: number): string | undefined =>
  step.startedAt === undefined ? undefined : step.finishedAt !== undefined ? formatMs(step.finishedAt - step.startedAt) : step.status === 'running' ? formatMs(now - step.startedAt) : undefined

export interface StepLine {
  path: string
  title: string
  detail: string
  depth: number
  outcome: { status: OrchestrationStatus; label: string }
}

/** The steps of a card as a list to pick from. Rounds of one same step are named by their round. */
export function linesOf(steps: readonly StepRun[], run: RunFacts, events: readonly RunEvent[], now: number): StepLine[] {
  const oneStep = new Set(steps.map((s) => anyRound(s.path))).size === 1
  return steps.map((s) => {
    const outcome = outcomeOf(s, verdictOf(s, run, events))
    const round = s.iteration ? `Round ${s.iteration}` : undefined
    return {
      path: s.path,
      title: oneStep && round ? round : s.title,
      detail: [oneStep ? undefined : round, outcome.label, tookOf(s, now), s.usage?.costUsd ? money(s.usage.costUsd) : undefined].filter(Boolean).join(' · '),
      depth: oneStep ? 0 : Math.min(2, s.path.split('/').length - 1),
      outcome
    }
  })
}

export type Fact = [label: string, value: string]

const LAYER: Record<string, string> = {
  step: 'chosen on the step',
  run: 'chosen for the run',
  'factory-tier': 'from the level the step needs',
  factory: 'the default of this factory',
  app: 'the default of the app',
  auto: 'chosen by the app',
  'provider-tier': 'from the levels of the provider',
  'tier-suggested': 'suggested for this level',
  'provider-default': 'the default of the provider'
}

/** How the step was run: with which model and why, at what effort, and what it was allowed to do. */
export function settingsOf(step: StepRun): Fact[] {
  const out: Fact[] = []
  const add = (label: string, value: string | number | undefined): void => void (value !== undefined && value !== '' && out.push([label, String(value)]))
  add('Provider', step.providerName ?? step.providerId)
  add('Model', step.model)
  if (step.modelSource) {
    const m = step.modelSource
    add('Why this model', [LAYER[m.model], m.tier ? `level "${m.tier}"` : undefined, m.escalated ? 'raised because earlier rounds did not pass' : undefined, ...(m.notes ?? [])].filter(Boolean).join(' · '))
  }
  add('Effort', step.effort)
  add('Turn limit', step.maxTurns)
  if (step.model) add('May change files', step.cliEdits ? 'Yes, in the worktree of the task' : 'No, it only reads')
  if (step.model) add('May run commands', step.cliCommands === 'all' ? 'Any, except the ones that always ask' : step.cliCommands === 'allowed' ? 'Yes, under the rules of the project' : 'No')
  if (step.skills?.length) add('Skills', step.skills.map((k) => `${k.name} (${k.source})`).join(', '))
  if (step.kind === 'command' && step.exitCode !== undefined) add('Exit code', step.exitCode === null ? 'None: it was stopped' : step.exitCode)
  if (step.specs?.length) add('Spec files', step.specs.join(', '))
  add('Rejected and asked again', step.retries)
  add('Went to', step.routedTo)
  add('Session', step.agentSessionId)
  return out
}

/** What the step used. A number the provider did not give is left out, never shown as zero. */
export function usageOf(step: StepRun, now: number): Fact[] {
  const out: Fact[] = []
  const clock = (ms: number): string => new Date(ms).toLocaleString()
  if (step.startedAt !== undefined) out.push(['Started', clock(step.startedAt)])
  if (step.finishedAt !== undefined) out.push(['Ended', clock(step.finishedAt)])
  const took = tookOf(step, now)
  if (took) out.push(['Took', took])
  const u = step.usage
  if (u) {
    out.push(['Tokens read', `${formatTokens(u.inputTokens)}${u.cacheReadTokens ? `, ${formatTokens(u.cacheReadTokens)} of them from the cache` : ''}${u.cacheWriteTokens ? `, ${formatTokens(u.cacheWriteTokens)} written to it` : ''}`])
    out.push(['Tokens written', formatTokens(u.outputTokens)])
    if (u.turns) out.push(['Turns', String(u.turns)])
    if (u.apiDurationMs) out.push(['Waiting for the model', formatMs(u.apiDurationMs)])
    if (u.costUsd !== undefined) out.push(['Cost', money(u.costUsd)])
  }
  if (step.context?.size) out.push(['Context used', `${formatTokens(step.context.used)} of ${formatTokens(step.context.size)} (${Math.round((step.context.used / step.context.size) * 100)}%)`])
  if (step.compactions) out.push(['Conversation summarised', `${step.compactions} ${step.compactions === 1 ? 'time' : 'times'}`])
  return out
}

const PART: Record<NonNullable<StepRun['promptParts']>[number]['source'], string> = {
  instructions: 'the words of the step', task: 'the task', files: 'project files', vault: 'notes', memory: 'memory', diff: 'the diff', item: 'the linked item',
  previous: 'the step before', 'earlier-steps': 'earlier steps', feedback: 'feedback', system: 'instructions', skills: 'skills and rules'
}

/** What filled the prompt, largest first: "project files 12k, the diff 3k". */
export function promptPartsText(step: StepRun): string {
  return [...(step.promptParts ?? [])].filter((p) => p.tokens > 0).sort((a, b) => b.tokens - a.tokens).map((p) => `${PART[p.source] ?? p.source} ${formatTokens(p.tokens)}`).join(', ')
}

/** The step's tool calls, oldest first. The record of the step keeps a limited number; the log of the run has the ones past it. */
export function toolCallsOf(step: StepRun, events: readonly RunEvent[]): AgentToolCall[] {
  const calls = new Map<string, AgentToolCall>()
  for (const c of step.toolCalls ?? []) calls.set(c.id, c)
  for (const e of events) if (e.type === 'step.tool' && e.path === step.path) calls.set(e.call.id, e.call)
  return [...calls.values()]
}

export function toolState(call: AgentToolCall, step: Pick<StepRun, 'status'>): { status: OrchestrationStatus; label: string } {
  if (call.status === 'failed') return { status: 'failed', label: 'Failed' }
  if (call.status === 'completed') return { status: 'done', label: 'Done' }
  return step.status === 'running' ? { status: 'running', label: 'Running' } : { status: 'queued', label: 'Result not kept' }
}

/** "31 commands, 12 files read, 4 files changed". */
export function toolSummary(calls: readonly AgentToolCall[]): string {
  const words: Record<string, [string, string]> = { execute: ['command', 'commands'], read: ['read', 'reads'], edit: ['change to a file', 'changes to files'], search: ['search', 'searches'], fetch: ['web request', 'web requests'] }
  const counts = new Map<string, number>()
  for (const c of calls) {
    const kind = c.kind && words[c.kind] ? c.kind : 'other'
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  return [...counts].map(([kind, n]) => `${n} ${words[kind]?.[n === 1 ? 0 : 1] ?? (n === 1 ? 'other' : 'others')}`).join(', ')
}

export interface LogLine {
  at: number
  text: string
  /** Longer text that belongs to the line. */
  more?: string
  tone?: 'error' | 'warning'
}

function lineOf(e: RunEvent): Omit<LogLine, 'at'> | undefined {
  switch (e.type) {
    case 'run.started': return { text: 'The run started' }
    case 'run.finished': return { text: `The run ended: ${e.status}`, ...(e.error ? { more: e.error, tone: 'error' as const } : {}) }
    case 'step.started': return { text: 'Started' }
    case 'step.finished': return { text: `Ended: ${STATUS[e.step.status].label.toLowerCase()}`, ...(e.step.error ? { more: e.step.error, tone: 'error' as const } : {}) }
    case 'policy.decision': return { text: `Asked to ${e.request}: ${e.verdict === 'allow' ? 'allowed' : e.verdict === 'deny' ? 'refused' : 'a person is asked'}`, more: [`Rule: ${e.ruleId}`, e.program ? `Program: ${e.program}` : ''].filter(Boolean).join('\n'), ...(e.verdict === 'deny' ? { tone: 'warning' as const } : {}) }
    case 'approval.requested': return { text: 'Waited for an approval' }
    case 'approval.resolved': return { text: `${e.action === 'approve' ? 'Approved' : 'Rejected'}${e.retry ? ', and asked again' : ''}`, ...(e.reason || e.command ? { more: [e.command?.text, e.reason].filter(Boolean).join('\n') } : {}) }
    case 'questions.answered': return { text: `${e.auto ? 'Took its own suggestions for' : 'A person answered'} ${e.answers.length} ${e.answers.length === 1 ? 'question' : 'questions'}` }
    case 'skill.used': return { text: `Used the skill ${e.name} (${e.source})${e.truncated ? ', cut short' : ''}` }
    case 'step.thought': return { text: 'What it was thinking', more: e.text }
    case 'step.follow-ups': return { text: `Wrote down ${e.items.length} ${e.items.length === 1 ? 'thing' : 'things'} left for later`, more: e.items.map((i) => i.title).join('\n') }
    case 'condition.judged': return { text: `Judged "${e.question}": ${e.outcome}`, ...(e.reason ? { more: e.reason } : {}) }
    case 'memory.saved': return { text: 'Saved a note to memory' }
    case 'artifact.applied': return { text: `Wrote ${e.file}` }
    case 'artifact.refused': return { text: `Did not keep ${e.file}`, tone: 'warning', ...(e.detail ? { more: e.detail } : {}) }
    case 'git.committed': return { text: `Committed ${e.sha.slice(0, 7)}: ${e.files.length} ${e.files.length === 1 ? 'file' : 'files'}`, more: [e.message, '', ...e.files].join('\n') }
    case 'git.pushed': return { text: `Pushed ${e.branch} at ${e.sha.slice(0, 7)}` }
    case 'workspace.created': return { text: `Made the ${e.mode} ${e.branch}${e.base ? ` from ${e.base}` : ''}`, more: e.path }
    case 'pr.opened': return { text: `${e.existing ? 'Found' : 'Opened'} pull request #${e.number} into ${e.base}` }
    case 'ci.watch.added': return { text: `Follows the checks of pull request #${e.number}` }
    case 'integration.published': return { text: `Wrote to ${e.destination}` }
    case 'verification.planned': return { text: `Chose what to check: ${e.categories.map((c) => VERIFICATION_LABEL[c]).join(', ')}` }
    case 'verification.round': {
      const failed = e.results.filter((r) => r.verdict === 'fail')
      return { text: `Round ${e.round}: ${failed.length ? `${failed.map((r) => VERIFICATION_LABEL[r.category]).join(', ')} did not pass` : 'everything passed'}`, ...(failed.length ? { tone: 'warning' as const, more: failed.flatMap((r) => r.findings).join('\n') } : {}) }
    }
    case 'run.steer': return { text: e.state === 'applied' ? 'Read a message from you' : 'You wrote to the task', more: e.text }
    case 'run.notice': return { text: e.message }
    case 'device.ready': return { text: `Ready: ${e.device.label}` }
    case 'device.action': return { text: `${e.action}: ${e.ok ? 'done' : 'failed'}`, ...(e.detail ? { more: e.detail } : {}) }
    case 'web.ready': return { text: 'The app of the project answered' }
    default: return undefined
  }
}

/** What the run wrote in its log about a step, or (without a path) about the run as a whole. Tool calls and streamed text have their own place. */
export function logOf(events: readonly RunEvent[], path?: string): LogLine[] {
  return events
    .filter((e) => {
      if (path !== undefined) return 'path' in e ? e.path === path : 'step' in e && e.step.path === path
      return !('step' in e) && (!('path' in e) || !e.path || e.type === 'verification.round' || e.type === 'pr.opened' || e.type === 'workspace.created')
    })
    .flatMap((e) => {
      const line = lineOf(e)
      return line ? [{ at: e.ts, ...line, ...(line.more?.trim() ? {} : { more: undefined }) }] : []
    })
}

/** The facts of a card that is no step of the run: the task itself, and what happens on GitHub and in the tracker. */
export function cardFacts(card: string, row: TaskRow, run: Run | undefined, into: string): Fact[] {
  const out: Fact[] = []
  const add = (label: string, value: string | number | undefined | null): void => void (value !== undefined && value !== null && value !== '' && out.push([label, String(value)]))
  const pull = row.pullRequest ? `#${row.pullRequest.number} in ${row.pullRequest.repo}` : undefined
  const evidence = row.evidence?.at(-1)
  if (card === 'task' || card === 'fixes') {
    if (card === 'task') {
      add('Task', row.taskId)
      add('State in its tool', row.agentState)
      add('Size', row.size)
    }
    if (run) {
      add('Run', run.id)
      add('Started', new Date(run.startedAt).toLocaleString())
      add('Ended', run.finishedAt ? new Date(run.finishedAt).toLocaleString() : 'Not yet')
      add('Branch', run.workspace?.branch)
      add('Folder', run.workspace?.path)
      add('Started from', [run.workspace?.base, run.baseCommit?.slice(0, 10)].filter(Boolean).join(' at '))
      add('Continues the run', run.resumedFrom)
      add('Chose to check', run.verification?.categories.map((c) => VERIFICATION_LABEL[c]).join(', '))
      add('Tokens', `${formatTokens(run.usage.inputTokens)} read, ${formatTokens(run.usage.outputTokens)} written`)
      if (run.usage.costUsd !== undefined) add('Cost', money(run.usage.costUsd))
    }
    if (card === 'task') add('Fixes after the pull request', row.fixAttempts)
    return out
  }
  if (!isOutside(card)) return out
  add('Pull request', pull ?? 'Not open yet')
  add('Into', row.baseBranch ?? into)
  if (card === 'ci') {
    add('Fixes started', row.fixAttempts ?? 0)
    if (evidence) {
      add('Last commit checked', evidence.sha.slice(0, 10))
      add('Passed in the app', evidence.passed.map((c) => VERIFICATION_LABEL[c]).join(', '))
      add('Did not pass in the app', evidence.failed.map((c) => VERIFICATION_LABEL[c]).join(', '))
    }
  }
  if (card === 'approval' || card === 'merge') {
    add('Reviewers asked', row.reviewersRequested ? 'Yes' : 'Not yet')
    if (row.needsPerson?.length) add('A person has to decide on', row.needsPerson.map((c) => VERIFICATION_LABEL[c]).join(', '))
    add('Merged', row.mergedAt ? new Date(row.mergedAt).toLocaleString() : 'Not yet')
    add('Merge commit', row.mergedSha)
  }
  if (card === 'writeback') {
    add('State in its tool', row.agentState)
    add('New tasks it wrote', row.followUps?.join(', '))
    add('Worktree', row.worktreeRemoved ? 'Removed' : 'Still there')
  }
  add('Why it stands here', row.reason)
  return out
}
