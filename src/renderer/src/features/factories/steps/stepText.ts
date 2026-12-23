import type { Step } from '@shared/domain'
import { DEFAULT_COMMAND_TIMEOUT_SEC } from '../../../lib/steps'
import { conditionSummary, stepHeadline, timeLimitSummary } from '../../../lib/stepSummary'

/*
 * What the list of steps and the closed groups of the editor say about a step. Only what differs from the default is ever said, so a line
 * of text always means something.
 */

/** Instructions as a sentence a person can skim: no headings that only introduce a variable, “…” for what a variable brings in, no code fences. */
export function plainInstructions(prompt: string): string {
  const lines = prompt
    .split('\n')
    .filter((line) => !/^\s*(#{1,6}\s|```)/.test(line))
    .map((line) => line.replace(/\{\{[^{}]*\}\}/g, '…').replace(/`+/g, '').replace(/\s+/g, ' ').trim())
    .filter((line) => /[\p{L}\p{N}]/u.test(line))
  return lines.join(' ')
}

/** The one line under a step's name. */
export function stepLine(step: Step, describeDevice: (step: Step) => string): string {
  if (!isModelKind(step)) return stepHeadline(step, describeDevice)
  const text = plainInstructions(step.prompt)
  if (text) return text
  return step.prompt.trim() ? 'Passes its input on to the model' : 'No instructions yet'
}

const NOT_MODEL: readonly Step['kind'][] = ['loop', 'parallel', 'for-each', 'route', 'command', 'device', 'quality', 'pull-request']
export const isModelKind = (step: Pick<Step, 'kind'>): boolean => !NOT_MODEL.includes(step.kind)

/** Steps that ask before they run, unless the factory trusts commands (a pull request always asks). */
export const asksFirst = (step: Pick<Step, 'kind' | 'gate'>, trusted: boolean): boolean =>
  step.kind === 'pull-request' || ((step.kind === 'command' || step.kind === 'device' || step.kind === 'quality') && (!trusted || step.gate === 'before'))

export function stopText(step: Step, asks: boolean): string | undefined {
  if (step.gate === 'none') return undefined
  const base = step.gate === 'before' ? (asks ? 'always asks first' : 'stops before it runs') : asks ? 'stops to show the result' : 'stops after the answer'
  return `${base}${step.gateWhen ? ', only on a condition' : ''}`
}

/** What "When it runs and stops" has inside that is not the default. */
export function runChanges(step: Step, asks: boolean, titleOf: (id: string) => string): string[] {
  return [stopText(step, asks), step.gate !== 'none' && step.gateChoices ? `you choose ${step.gateChoices.map((c) => c.label).join(' / ')}` : undefined, step.when ? conditionSummary(step.when, titleOf) : undefined]
    .filter((t): t is string => !!t)
    .map(upperFirst)
}

/** What a step asks for or keeps, for the group and for the list. */
export function answerChanges(step: Step): string[] {
  return [step.askQuestions && 'May ask you questions', step.reportFollowUps && 'Lists follow-ups', step.remember && 'Saves its answer to memory'].filter((t): t is string => !!t)
}

/** What "If it fails, and what is kept" has inside that is not the default. */
export function commandResultChanges(step: Step): string[] {
  return [step.allowFailure && 'Keeps going if it fails', step.timeoutSec !== undefined && step.timeoutSec !== DEFAULT_COMMAND_TIMEOUT_SEC && `Stopped after ${timeLimitSummary(step.timeoutSec)}`, step.remember && 'Saves its output to memory'].filter((t): t is string => !!t)
}

/** The quiet facts under a closed step, after its model: only what someone chose. */
export function listFacts(step: Step): string[] {
  const facts = answerChanges(step)
  if (step.when) facts.unshift('Runs only on a condition')
  if (step.kind === 'command' && step.allowFailure) facts.push('Keeps going if it fails')
  return facts
}

const upperFirst = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)
