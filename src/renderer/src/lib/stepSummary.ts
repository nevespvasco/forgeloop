import type { Condition, Gate, Step } from '@shared/domain'
import { describeTarget } from '@shared/domain-helpers'
import { describeCondition } from './condition'
import { excerpt } from './format'
import { tierOptionLabel } from './modelStrategy'

/*
 * One plain-language line per setting of a step. The editor shows these instead of the controls until the
 * user opens a row, so every line says what the step will do, not what the field is called.
 */

type PullRequest = NonNullable<Step['pullRequest']>

export function modelSummary(step: Pick<Step, 'tier' | 'providerId' | 'model'>, providerName?: string): string {
  // A fixed model is used as it is: no tier applies, so none is shown.
  if (step.model?.trim()) return `Always ${step.model}${step.providerId ? ` · ${providerName ?? step.providerId}` : ''}`
  const level = step.tier ? tierOptionLabel(step.tier) : 'Automatic'
  if (!step.providerId) return `${level} · model strategy`
  return `${level} · ${providerName ?? step.providerId}`
}

/** What the approval gate means for this step. `asks` is a step that asks before it runs unless the factory trusts commands. */
export function reviewSummary(gate: Gate, asks = false): string {
  if (gate === 'before') return 'Pauses first, so you read the request before it runs'
  if (gate === 'after') return asks ? 'Asks first, then pauses to check the result' : 'Pauses after the answer, so you can read and edit it'
  return asks ? 'Asks before it runs, unless this factory trusts commands' : 'Runs without stopping'
}

export function conditionSummary(when: Condition | undefined, labelOf?: (source: string) => string): string {
  return when ? `Only when ${describeCondition(when, labelOf)}` : 'Always'
}

export function skillsSummary(skills: readonly string[] | undefined, factorySkills: readonly string[]): string {
  if (skills === undefined) return factorySkills.length === 0 ? 'Factory default (none)' : `Factory default (${factorySkills.join(', ')})`
  return skills.length === 0 ? 'None' : skills.join(', ')
}

export function runsOnSummary(step: Pick<Step, 'target'>): string {
  return step.target ? describeTarget(step.target) : 'This computer'
}

export function timeLimitSummary(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600} h`
  if (seconds % 60 === 0) return `${seconds / 60} min`
  return `${seconds} s`
}

export function branchSummary(pr: Pick<PullRequest, 'base' | 'branch'>): string {
  const into = `Into ${pr.base?.trim() || 'the default branch'}`
  return pr.branch?.trim() ? `${into} · pushes ${pr.branch.trim()} as it is` : `${into} · commits the run's changes`
}

export function afterOpenSummary(pr: Pick<PullRequest, 'afterOpen'>): string {
  const after = pr.afterOpen
  if (!after?.follow) return 'Does nothing more'
  return after.autoFix ? 'Follows its checks and proposes a fix when they fail' : 'Follows its checks'
}

/** What the Questions setting does, in a few words. */
export function questionsSummary(ask: boolean | undefined, whenNobody: 'wait' | 'recommended' | undefined): string {
  if (!ask) return 'Off'
  return whenNobody === 'wait' ? 'May ask · waits for you when unattended' : 'May ask · uses its suggestions when unattended'
}

export function rememberSummary(remember: boolean): string {
  return remember ? 'Saves the whole output (up to 2,000 characters) to this factory’s memory after each run' : 'Off'
}

/** Short facts shown under a collapsed card, in the order a reader cares about. */
export function stepFacts(step: Step, providerName?: string): string[] {
  const facts: string[] = []
  const modelRun = step.kind !== 'command' && step.kind !== 'device' && step.kind !== 'quality' && step.kind !== 'loop' && step.kind !== 'parallel' && step.kind !== 'for-each' && step.kind !== 'route' && !(step.kind === 'pull-request' && step.pullRequest?.writer !== 'model')
  if (modelRun) facts.push(modelSummary(step, providerName))
  if (step.kind === 'pull-request') facts.push('asks before writing')
  else if (step.gate === 'before') facts.push('pauses before')
  else if (step.gate === 'after') facts.push('pauses after')
  if (step.askQuestions && modelRun) facts.push('may ask questions')
  if (step.reportFollowUps && modelRun) facts.push('lists follow-ups')
  if (step.when) facts.push('conditional')
  if (step.remember) facts.push('remembers output')
  return facts
}

/** The main line of a collapsed card: what the step is. */
export function stepHeadline(step: Step, describeDevice: (step: Step) => string): string {
  const count = (step.steps ?? []).length
  const plural = `${count} step${count === 1 ? '' : 's'}`
  switch (step.kind) {
    case 'command':
      return `$ ${excerpt(step.command ?? '', 120) || '(no command)'}`
    case 'device':
      return describeDevice(step)
    case 'quality':
      return 'Scans the project with the local code quality server and passes what it found on'
    case 'pull-request':
      return `${step.pullRequest?.writer === 'model' ? 'A model writes the title and description' : excerpt(step.pullRequest?.title ?? '', 100) || 'Title from the item or the factory name'} · ${step.pullRequest?.draft === false ? 'ready for review' : 'draft'}`
    case 'loop':
      return `Repeats ${plural}, up to ${step.maxIterations ?? 3} times${step.stopWhen ? `, stops at “${step.stopWhen}”` : ''}${step.stopWhenJudged ? `${step.stopWhen ? ' or' : ','} stops when the AI says yes to “${step.stopWhenJudged.question}”` : ''}`
    case 'parallel':
      return `${plural} at the same time`
    case 'for-each':
      return `${plural} for each item of ${step.forEach?.source && step.forEach.source !== 'previous' ? `“${step.forEach.source}”` : 'the previous output'}, up to ${step.forEach?.maxItems ?? 10}, ${step.forEach?.concurrency ?? 3} at a time`
    case 'route':
      return routeHeadline(step)
    default:
      return excerpt(step.prompt, 140) || 'Empty prompt'
  }
}

/** A route's main line: where it may send the run, in order, and where it goes when nothing holds (ADR-0144). Targets are step ids here. */
export function routeHeadline(step: Pick<Step, 'routes' | 'otherwise'>, titleOf: (id: string) => string = (id) => id): string {
  const name = (id: string): string => (id === 'end' ? 'the end' : `“${titleOf(id)}”`)
  const routes = step.routes ?? []
  if (routes.length === 0) return 'No routes yet'
  const parts = routes.map((r) => `${name(r.to)}${r.when ? ` when ${describeCondition(r.when)}` : ''}`)
  return `Goes to ${parts.join(', else ')}; otherwise ${step.otherwise ? name(step.otherwise) : 'the next step'}`
}
