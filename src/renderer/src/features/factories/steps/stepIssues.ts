import { useMemo } from 'react'
import type { Step } from '@shared/domain'
import { appPlatformsOf, appRunIssues, appRunOf } from '@shared/domain-helpers'
import { DEFAULT_NO_BELOW, DEFAULT_YES_ABOVE, judgedConditionProblem } from '@shared/condition-helpers'
import { validateCondition } from '@/lib/condition'
import { conditionSources, lintContextFor, siblingsOf } from '@/lib/steps'
import { routeProblem } from '@shared/route-helpers'
import { lintTemplate, type LintContext } from '@/lib/templateLint'

export type LintIssues = ReturnType<typeof lintTemplate>

export interface StepIssues {
  ctx: LintContext
  prompt: LintIssues
  system: LintIssues
  prTitle: LintIssues
  prBody: LintIssues
  condition?: string
  /** A route step whose choices cannot be followed (ADR-0144). */
  route?: string
  /** The step's gate condition or answers cannot be used (ADR-0145). */
  gate?: string
  /** A loop's AI stop rule that cannot be used (no question, bad limits). */
  stopRule?: string
  command?: string
  /** Problems the device editor shows next to its own fields. */
  device: number
  needsFolder: boolean
  count: number
}

/** The problem with a step's `when`, if any. */
export function conditionProblem(step: Step, rootSteps: readonly Step[]): string | undefined {
  if (!step.when) return undefined
  if (!conditionSources(rootSteps, step.id).some((s) => s.id === step.when?.source)) return 'The step this condition reads does not run before this step.'
  return validateCondition(step.when)
}

/** Everything the card flags for one step, so the header, the rows and the fields agree. */
export function useStepIssues(step: Step, rootSteps: readonly Step[], projectPath: string | undefined): StepIssues {
  const ctx = useMemo(() => lintContextFor(rootSteps, step.id), [rootSteps, step.id])
  const isModelPr = step.kind === 'pull-request' && step.pullRequest?.writer === 'model'
  const templated = step.kind !== 'loop' && step.kind !== 'parallel' && step.kind !== 'for-each' && step.kind !== 'route' && step.kind !== 'command' && step.kind !== 'device' && step.kind !== 'quality' && (step.kind !== 'pull-request' || isModelPr)
  const prTemplates = step.kind === 'pull-request' && !isModelPr
  const prompt = useMemo(() => (templated ? lintTemplate(step.prompt, ctx) : []), [templated, step.prompt, ctx])
  const system = useMemo(() => (templated && step.system ? lintTemplate(step.system, { ...ctx, field: 'system' }) : []), [templated, step.system, ctx])
  const prTitle = useMemo(() => (prTemplates && step.pullRequest?.title ? lintTemplate(step.pullRequest.title, ctx) : []), [prTemplates, step.pullRequest?.title, ctx])
  const prBody = useMemo(() => (prTemplates && step.pullRequest?.body ? lintTemplate(step.pullRequest.body, ctx) : []), [prTemplates, step.pullRequest?.body, ctx])
  const condition = useMemo(() => conditionProblem(step, rootSteps), [step, rootSteps])
  const gate = useMemo(() => {
    if (step.gate === 'none') return undefined
    if (step.gateChoices?.some((c) => !c.label.trim())) return 'Every answer needs words on its button.'
    if (step.gateWhen) return validateCondition(step.gateWhen)
    return undefined
  }, [step.gate, step.gateChoices, step.gateWhen])
  const route = useMemo(() => {
    if (step.kind !== 'route') return undefined
    const { siblings, parent } = siblingsOf(rootSteps, step.id)
    const sources = conditionSources(rootSteps, step.id)
    for (const r of step.routes ?? []) {
      if (!r.when) continue
      if (!sources.some((s) => s.id === r.when?.source)) return 'A route reads a step that does not run before it.'
      const bad = validateCondition(r.when)
      if (bad) return bad
    }
    return routeProblem(step, siblings, parent === 'parallel')
  }, [step, rootSteps])
  const judgedStop = step.stopWhenJudged
  const stopRule = judgedStop ? judgedConditionProblem(judgedStop.question, judgedStop.yesAbove ?? DEFAULT_YES_ABOVE, judgedStop.noBelow ?? DEFAULT_NO_BELOW) : undefined
  const command = step.kind === 'command' && (step.command ?? '').trim() === '' ? 'Enter the command to run.' : undefined
  const device = useMemo(
    () => {
      const app = step.kind === 'device' ? appRunOf(step) : undefined
      if (!app) return 0
      // A phone or emulator that has not been picked yet counts too: the step cannot run without one.
      const unpicked = (['android', 'ios'] as const).filter((platform) => app[platform] && !app[platform]?.target).length
      return Object.keys(appRunIssues(app)).length + unpicked
    },
    [step.kind, step.device, step.app]
  )
  const needsFolder = (step.kind === 'command' || step.kind === 'quality' || step.kind === 'pull-request') && !projectPath
  const count = prompt.length + system.length + prTitle.length + prBody.length + (condition ? 1 : 0) + (route ? 1 : 0) + (gate ? 1 : 0) + (stopRule ? 1 : 0) + (command ? 1 : 0) + device + (needsFolder ? 1 : 0)
  return { ctx, prompt, system, prTitle, prBody, condition, route, gate, stopRule, command, device, needsFolder, count }
}
