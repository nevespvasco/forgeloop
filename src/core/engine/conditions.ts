import type { Condition, Run, Step, StepRun } from '@shared/domain'
import { FILE_NOTES_ID } from '@shared/artifacts'
import { REMEMBERED_PASS_PREFIX, VERIFICATION_LABEL, parseVerificationVerdict } from '@shared/verification'
import { DEFAULT_NO_BELOW, DEFAULT_YES_ABOVE, formatProbability, gateAnswersOf, judgeOutcome, judgedConditionProblem } from '@shared/condition-helpers'
import { errorMessage } from '../errors'
import { decide } from '../policy/decide'
import { Stop, clip, evaluateCondition } from './common'
import type { Ctx, Judgement } from './common'
import type { Fns, RunContext } from './context'
import { changeStampsOf, provenSame } from './stamps'

export function makeConditions(c: RunContext): Pick<Fns, 'judge' | 'doubtText' | 'askAboutCondition' | 'judgedLimits' | 'evaluateJudged' | 'skip' | 'skipIfNeeded'> {
  const { host, policy, attended, judged, run, factory } = c
  const outputsOf: Fns['outputsOf'] = (...args: Parameters<Fns['outputsOf']>) => c.fns.outputsOf(...args)
  const emit: Fns['emit'] = (...args: Parameters<Fns['emit']>) => c.fns.emit(...args)
  const planVerification: Fns['planVerification'] = (...args: Parameters<Fns['planVerification']>) => c.fns.planVerification(...args)
  const checkAbort: Fns['checkAbort'] = (...args: Parameters<Fns['checkAbort']>) => c.fns.checkAbort(...args)
  const upsert: Fns['upsert'] = (...args: Parameters<Fns['upsert']>) => c.fns.upsert(...args)
  const awaitDecision: Fns['awaitDecision'] = (...args: Parameters<Fns['awaitDecision']>) => c.fns.awaitDecision(...args)

  /** Asks TypeSafe and records the answer. A failure is not an error here: it becomes `unavailable`, which asks a person (ADR-0066). */
  const judge = async (path: string, question: string, text: string, limits: { yesAbove: number; noBelow: number }, ctx: Ctx): Promise<Judgement> => {
    let judgement: Judgement
    if (!host.judge) judgement = { outcome: 'unavailable', reason: 'TypeSafe is not available here.' }
    else {
      try {
        const memoKey = `${question}\0${text}`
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
  const evaluateJudged = async (step: Step, when: Condition, path: string, iteration: number | undefined, previous: string, ctx: Ctx, ask = 'Run this step?'): Promise<{ pass: boolean; reason?: string }> => {
    const source = when.source || 'previous'
    const text = source === 'previous' ? previous : outputsOf(ctx).get(source)
    if (text === undefined) return { pass: false, reason: `Condition not met: step "${source}" has no output.` }
    const { question, yesAbove, noBelow } = judgedLimits(when)
    const j = await judge(path, question, text, { yesAbove, noBelow }, ctx)
    if (j.outcome === 'yes') return { pass: true }
    if (j.outcome === 'no') return { pass: false, reason: `Condition not met: the AI answered no to "${clip(question)}" (${formatProbability(j.probability ?? 0)} yes).` }
    const waiting: StepRun = { path, stepId: step.id, title: step.title, kind: step.kind, iteration, status: 'running', output: '', startedAt: Date.now() }
    const approved = await askAboutCondition(waiting, ctx, question, j, ask)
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
    const memory = c.verifyMemory
    if (memory && step.verifies && step.verifies !== 'baseline' && memory.skip.has(step.verifies)) {
      const round = memory.passedRound.get(step.verifies) ?? '?'
      // In the last round a remembered category is one no fix touched since it passed (ADR-0155); the prefix still makes it a pass.
      await skip(step, path, iteration, memory.confirming ? `${REMEMBERED_PASS_PREFIX} ${round}; no fix since then touched what it checks.` : `${REMEMBERED_PASS_PREFIX} ${round}; it runs again in the last round if a fix touches what it checks.`)
      return true
    }
    // The project's checks passed in the round before, and the files are the ones the command read: it would print the same (ADR-0172).
    if (memory?.confirming && step.kind === 'command' && step.verifies === 'baseline') {
      const checked = memory.checkedOn.get(step.id)
      if (checked?.stamps && checked.round + 1 === iteration && provenSame(checked.stamps, await changeStampsOf(host, factory))) {
        await skip(step, path, iteration, `${REMEMBERED_PASS_PREFIX} ${checked.round}; no file changed since the command ran.`)
        return true
      }
    }
    // The last round only confirms: nothing is fixed in it, every category is looked at once more.
    if (memory?.confirming && step.kind === 'refine') {
      await skip(step, path, iteration, 'Nothing to fix: this round only checks that everything still passes.')
      return true
    }
    // The first round of a verified loop has nothing to fix yet: no check has run. A fix step then only re-proposes files an earlier
    // answer did not get written, so without such a note it is skipped instead of paying a model to say "Nothing to fix yet."
    if (memory && !memory.confirming && iteration === 1 && step.kind === 'refine' && !outputsOf(ctx).get(FILE_NOTES_ID)?.trim()) {
      const pass = path.slice(0, path.lastIndexOf('/') + 1)
      if (!run.stepRuns.some((r) => r.iteration === iteration && r.path !== path && r.path.startsWith(pass) && r.status !== 'skipped')) {
        await skip(step, path, iteration, 'Nothing to fix yet: no check has run in this round.')
        return true
      }
    }
    if (step.verifies && !(await planVerification()).categories.includes(step.verifies)) {
      await skip(step, path, iteration, `Not needed for this task: ${VERIFICATION_LABEL[step.verifies]} was not chosen.`)
      return true
    }
    // The code review is only worth a model's time once the diff does everything the task asked: if the task coverage failed in this
    // pass, the next fix changes the diff anyway.
    if (step.verifies === 'review' && !memory?.skip.has('acceptance') && (await planVerification()).categories.includes('acceptance')) {
      // Beside the review, or, when the reviewers run as a parallel group, one level up in the same pass of the loop.
      const hash = path.lastIndexOf('#')
      const beside = `${path.slice(0, path.lastIndexOf('/') + 1)}acceptance`
      const inPass = `${hash < 0 ? '' : path.slice(0, path.indexOf('/', hash) + 1)}acceptance`
      const acceptance = run.stepRuns.find((r) => r.path === beside) ?? run.stepRuns.find((r) => r.path === inPass)
      if (!acceptance || acceptance.status !== 'succeeded' || parseVerificationVerdict(acceptance.output, 'acceptance').verdict !== 'pass') {
        await skip(step, path, iteration, 'Waits for the task coverage: part of the task is still missing, so the diff will change and a review of it now would be wasted.')
        return true
      }
    }
    if (!step.when) return false
    let verdict: { pass: boolean; reason?: string }
    try {
      verdict = step.when.op === 'judged' && step.when.of !== 'gate' ? await evaluateJudged(step, step.when, path, iteration, previous, ctx) : evaluateCondition(step.when, previous, outputsOf(ctx), gateAnswersOf(run.stepRuns))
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

  return { judge, doubtText, askAboutCondition, judgedLimits, evaluateJudged, skip, skipIfNeeded }
}
