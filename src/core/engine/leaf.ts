import { estimateTokens } from '@shared/domain-helpers'
import type { AppRunConfig, Step, StepRun } from '@shared/domain'
import { appRunOf, describeAppRun } from '@shared/domain-helpers'
import { promptBreakdown } from '@shared/prompt-breakdown'
import { ACCEPTANCE_DIFF_BUDGET } from '@shared/verification'
import { FILE_NOTES_ID } from '@shared/artifacts'
import { NO_CHANGED_SPECS, changedSpecArgs, commandTokens } from '@shared/changed-specs'
import { parseBuildPlan } from '@shared/build-plan'
import { renderTemplate } from '@shared/template'
import { stepOutputVariables } from '@shared/slices'
import { FOLLOW_UPS_RULE, acceptFollowUps, followUpsOf } from '@shared/follow-ups'
import { steerBlock } from '@shared/steer'
import { BASE_CHECK_RULE, WRONG_BASE_ERROR, parseBaseCheck, readsBase } from '@shared/base-check'
import { MAX_QUESTION_ROUNDS, QUESTIONS_RULE, formatAnswers, parseQuestions, recommendedAnswers, resolveAnswers, stripQuestions, type AnsweredQuestion } from '@shared/questions'
import type { ResolvedSkill } from '@shared/skills'
import { errorMessage, isAbort } from '../errors'
import { LEAF_TRAITS, leafKindOf, leafProblem, type LeafKind } from './leaf-kinds'
import { buildSkillSection } from '../skills/render'
import { commandOutputForPrompt } from '../prompt-output'
import { stablePrefix } from './cache-plan'
import type { ResolvedProvider } from './engine'
import { FEEDBACK_SUFFIX, Stop, evaluateCondition, mentionsText } from './common'
import { gateAnswersOf } from '@shared/condition-helpers'
import { isModelStepKind } from '@shared/model-strategy'
import type { Ctx } from './common'
import type { ProduceCall } from './common'
import type { Fns, RunContext } from './context'
import { changeStampsOf } from './stamps'

export function makeLeaf(c: RunContext): Pick<Fns, 'recordFollowUps' | 'runLeaf'> {
  const { run, host, factory, outputs, attended, stepScope } = c
  /** The whole end-to-end script runs at most once in a run, when no spec covers a change to the UI (ADR-0167). */
  let wholeSuiteRan = false
  /** The last restore of protected files asked for: the next one waits for it. */
  let guarding: Promise<unknown> = Promise.resolve()
  const outputsOf: Fns['outputsOf'] = (...args: Parameters<Fns['outputsOf']>) => c.fns.outputsOf(...args)
  const closeStepMcp: Fns['closeStepMcp'] = (...args: Parameters<Fns['closeStepMcp']>) => c.fns.closeStepMcp(...args)
  const filesBlock: Fns['filesBlock'] = (...args: Parameters<Fns['filesBlock']>) => c.fns.filesBlock(...args)
  const vaultBlock: Fns['vaultBlock'] = (...args: Parameters<Fns['vaultBlock']>) => c.fns.vaultBlock(...args)
  const memoryBlock: Fns['memoryBlock'] = (...args: Parameters<Fns['memoryBlock']>) => c.fns.memoryBlock(...args)
  const diffBlock: Fns['diffBlock'] = (...args: Parameters<Fns['diffBlock']>) => c.fns.diffBlock(...args)
  const itemBlock: Fns['itemBlock'] = (...args: Parameters<Fns['itemBlock']>) => c.fns.itemBlock(...args)
  const emit: Fns['emit'] = (...args: Parameters<Fns['emit']>) => c.fns.emit(...args)
  const cancelStop: Fns['cancelStop'] = (...args: Parameters<Fns['cancelStop']>) => c.fns.cancelStop(...args)
  const checkAbort: Fns['checkAbort'] = (...args: Parameters<Fns['checkAbort']>) => c.fns.checkAbort(...args)
  const checkBudget: Fns['checkBudget'] = (...args: Parameters<Fns['checkBudget']>) => c.fns.checkBudget(...args)
  const upsert: Fns['upsert'] = (...args: Parameters<Fns['upsert']>) => c.fns.upsert(...args)
  const gate: Fns['gate'] = (...args: Parameters<Fns['gate']>) => c.fns.gate(...args)

  /**
   * Whether the step's own gate opens (ADR-0145): always without `gateWhen`; else when it holds on `text` (the input before the step, its
   * output after). A judged `gateWhen` is not offered; one that came in anyway opens the gate: when in doubt, a person looks.
   */
  const ownGateOpens = (step: Step, text: string, ctx: Ctx): boolean => {
    const when = step.gateWhen
    if (!when || when.op === 'judged') return true
    return evaluateCondition(when, text, outputsOf(ctx), gateAnswersOf(run.stepRuns)).pass
  }
  const selectorOf: Fns['selectorOf'] = (...args: Parameters<Fns['selectorOf']>) => c.fns.selectorOf(...args)
  const planCache: Fns['planCache'] = (...args: Parameters<Fns['planCache']>) => c.fns.planCache(...args)
  const produceText: Fns['produceText'] = (...args: Parameters<Fns['produceText']>) => c.fns.produceText(...args)
  const producePullRequest: Fns['producePullRequest'] = (...args: Parameters<Fns['producePullRequest']>) => c.fns.producePullRequest(...args)
  const openPullRequest: Fns['openPullRequest'] = (...args: Parameters<Fns['openPullRequest']>) => c.fns.openPullRequest(...args)
  const produceCommand: Fns['produceCommand'] = (...args: Parameters<Fns['produceCommand']>) => c.fns.produceCommand(...args)
  const produceDevice: Fns['produceDevice'] = (...args: Parameters<Fns['produceDevice']>) => c.fns.produceDevice(...args)
  const produceQuality: Fns['produceQuality'] = (...args: Parameters<Fns['produceQuality']>) => c.fns.produceQuality(...args)

  /** One way of producing a step's output per leaf kind: a new kind does not compile until it is listed here. */
  const producers: Record<LeafKind, (call: ProduceCall) => Promise<void>> = {
    command: ({ step, stepRun, command, argv, ctx }) => produceCommand(step, stepRun, command as string, ctx, argv),
    device: ({ step, stepRun, ctx }) => produceDevice(step, stepRun, ctx),
    quality: ({ step, stepRun, ctx }) => produceQuality(step, stepRun, ctx),
    'pull-request': ({ step, stepRun, resolved, system, previous, iteration, ctx }) =>
      producePullRequest(step, stepRun, LEAF_TRAITS['pull-request'].usesModel(step) ? resolved : undefined, system, previous, iteration, ctx),
    model: async ({ step, stepRun, resolved, system, skills, previous, ctx }) => {
      stepScope.set(stepRun.path, { skills, previous })
      // Only the Claude CLI takes an effort (ADR-0135); recorded on the step so the run says what it asked for.
      if (step.effort && (resolved as ResolvedProvider | undefined)?.continuesSessions) stepRun.effort = step.effort
      if (step.maxTurns && (resolved as ResolvedProvider | undefined)?.continuesSessions) stepRun.maxTurns = step.maxTurns
      try {
        await produceText(stepRun, resolved as ResolvedProvider, system, ctx, step.maxDurationSec)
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

  /**
   * What a `changedSpecs` command step runs (ADR-0156): its own plain tokens, then the end-to-end specs the change adds or changes. The
   * host's list is filtered again here. No spec means the step is skipped; anything that cannot be run safely fails it.
   */
  const changedSpecsCall = async (step: Step): Promise<{ skip: string } | { line: string; argv: { file: string; args: string[] }; specs: string[] }> => {
    const tokens = commandTokens(step.command)
    if (!tokens) throw new Stop('failed', 'This step runs the changed end-to-end specs, and its command is not a plain script name with its arguments.')
    if (step.target) throw new Stop('failed', 'A step that runs the changed end-to-end specs cannot run on a device target.')
    if (!host.changedSpecs) throw new Stop('failed', 'This build cannot list the end-to-end specs a change touches.')
    let listed: string[]
    try {
      // The plan's own list of specs that cover the screens it changes joins git's; the host checks both the same way (ADR-0159).
      listed = await host.changedSpecs(factory, run.workspace?.base, parseBuildPlan(outputs.get('plan') ?? '').e2eSpecs)
    } catch (e) {
      throw new Stop('failed', `Could not list the end-to-end specs this change touches: ${errorMessage(e)}`)
    }
    const specs = changedSpecArgs(listed)
    const [file, ...rest] = tokens as [string, ...string[]]
    // A change that touches the UI and no spec covers it: the project's whole end-to-end script runs, once per run (ADR-0167).
    if (specs.length === 0 && step.changedSpecsFallback && !wholeSuiteRan && run.verification?.categories.includes('ui')) {
      wholeSuiteRan = true
      return { line: tokens.join(' '), argv: { file, args: rest }, specs: [] }
    }
    if (specs.length === 0) return { skip: NO_CHANGED_SPECS }
    return { line: [...tokens, ...specs].join(' '), argv: { file, args: [...rest, ...specs] }, specs }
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

      // A reviewer reads the project as the task found it plus the allowed changes: what the agent may not touch (its own instructions, CI,
      // lockfiles) is put back first, so the rules it is judged by cannot be the ones it wrote (ADR-0126).
      if (step.verifies && host.guardChanges) {
        // One at a time: reviewers in a parallel group share the folder, and two restores of the same files must not cross.
        const guard = guarding.then(() => host.guardChanges!(factory)).catch(() => [] as { file: string; reason: string }[])
        guarding = guard
        const putBack = await guard
        for (const item of putBack.slice(0, 50)) await emit({ type: 'artifact.refused', file: item.file, reason: 'protected', detail: item.reason })
        if (putBack.length > 0) {
          c.fns.resetDiff()
          c.fns.resetFiles()
        }
      }

      // Half-filled steps and builds that lack what the step needs fail now, before any approval is asked and before anything boots.
      const problem = leafProblem(step, factory, { pullRequests: Boolean(host.pullRequests), devices: Boolean(host.devices), web: Boolean(host.web), quality: Boolean(host.quality) })
      if (problem) throw new Stop('failed', problem)
      // Command text is never rendered: it is exactly what was written (and approved), whatever earlier steps produced. A step that runs
      // the changed specs (ADR-0156) adds the checked paths as separate arguments, before any approval, so the gate shows what will run.
      const specs = leaf === 'command' && step.changedSpecs ? await changedSpecsCall(step) : undefined
      if (specs && 'skip' in specs) {
        stepRun.status = 'skipped'
        stepRun.skipReason = specs.skip
        stepRun.finishedAt = Date.now()
        await emit({ type: 'step.finished', step: { ...stepRun } })
        return previous
      }
      if (specs) stepRun.specs = specs.specs
      const argv = specs?.argv
      const command = specs ? specs.line : leaf === 'command' ? step.command : undefined
      if (command !== undefined) {
        stepRun.command = command
        stepRun.prompt = command
      }
      if (leaf === 'quality') stepRun.prompt = 'Scan the project folder with the local code quality server and keep the findings.'
      if (leaf === 'device') stepRun.prompt = describeAppRun(appRunOf(step) as AppRunConfig).join('\n')

      let promptPrefixChars = 0
      /** Render prompt + system for the current attempt (files/memory/diff are computed lazily and cached). */
      const render = async (): Promise<string> => {
        const vars: Record<string, string> = {
          input: run.input,
          files: mentions('files') ? await filesBlock() : '',
          vault: mentions('vault') ? await vaultBlock() : '',
          memory: mentions('memory') ? await memoryBlock() : '',
          diff: mentions('diff') ? await diffBlock(step.verifies === 'acceptance' ? ACCEPTANCE_DIFF_BUDGET : undefined) : '',
          item: mentions('item') ? await itemBlock() : '',
          previous,
          iteration: String(iteration ?? 1),
          feedback: review?.feedback ?? '',
          rejected: review?.rejected ?? '',
          // The item of a for-each copy: model output from an earlier step, used as a value only (rendering is single-pass).
          each: ctx.each?.text ?? '',
          'each.index': ctx.each ? String(ctx.each.index) : '',
          'each.total': ctx.each ? String(ctx.each.total) : '',
          // A slice loop's ledger (ADR-0133): the titles of the slices done and to come, plain text from the plan.
          'each.done': ctx.each?.done ?? '',
          'each.todo': ctx.each?.todo ?? ''
        }
        Object.assign(vars, stepOutputVariables(outputsOf(ctx), mentions))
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
      /** An Autopilot implement step checks the run's base first, and says so in a fixed block when the code is elsewhere (ADR-0138). */
      const checkingBase = usesModel && leaf !== 'pull-request' && readsBase(step, run.trigger, iteration)
      // What a person said to the task since the last step: read once, by the first model step that starts after it. The step that only picks
      // the checks and the parallel readers leave it for the step that plans or does the work, which always follows them.
      const passesOver = step.classifies === true || (ctx.group !== undefined && step.kind === 'plan')
      const steered = usesModel && leaf !== 'pull-request' && !passesOver ? (c.options.takeSteer?.() ?? []) : []
      const withSkills = (rendered: string): string => {
        const section = [buildSkillSection(skills), checkingBase ? BASE_CHECK_RULE : '', asking ? QUESTIONS_RULE : '', reporting ? FOLLOW_UPS_RULE : '', steerBlock(steered)].filter(Boolean).join('\n\n')
        if (section && stepRun.promptParts) stepRun.promptParts = [...stepRun.promptParts.filter((p) => p.source !== 'skills'), { source: 'skills', tokens: estimateTokens(section) }]
        return section ? (rendered ? `${rendered}\n\n${section}` : section) : rendered
      }

      let system = ''
      if (usesModel) system = withSkills(await render())
      if (system) stepRun.systemPrompt = system
      for (const text of steered) await emit({ type: 'run.steer', state: 'applied', text, path })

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
      // The step's own gate may open only when its `gateWhen` holds, and then may ask for a choice (ADR-0145); the gates the app always
      // opens (a command or device without trust, an untrusted skill) are not affected by either.
      const ownBefore = step.gate === 'before' && ownGateOpens(step, previous, ctx)
      // Named answers are for model steps only: a command or device approval must show what will run, and a pull request its plan.
      const choosable = isModelStepKind(step.kind)
      const gateBefore = ownBefore || (traits.asksBeforeUnlessTrusted && factory.trustCommands !== true) || skills.some((k) => !k.trusted)
      if (gateBefore)
        await gate(stepRun, 'before', ctx, 0, { kind: 'gate', gate: 'before' }, !skills.some((k) => !k.trusted), undefined, ownBefore && choosable ? step.gateChoices : undefined)
      for (const skill of skills)
        await emit({ type: 'skill.used', path, name: skill.name, source: skill.source, sha256: skill.sha256, files: skill.fileCount, truncated: skill.truncated, trusted: skill.trusted })

      let redo = false
      for (;;) {
        checkAbort(ctx)
        if (redo) {
          redo = false
          checkBudget()
          system = usesModel ? withSkills(await render()) : ''
          if (system) stepRun.systemPrompt = system
          stepRun.output = ''
          stepRun.error = undefined
          await emit({ type: 'step.started', step: { ...stepRun } }) // lets viewers reset the streamed text
        }

        // What a command of the project's checks is about to read: the last round compares against this, not against the end of the round,
        // because what runs after it (the guard, a reviewer) may still change the files (ADR-0172). The same for the task coverage (ADR-0176).
        if (c.verifyMemory && ((leaf === 'command' && step.verifies === 'baseline') || step.verifies === 'acceptance') && iteration !== undefined)
          c.verifyMemory.checkedOn.set(step.id, { round: iteration, stamps: await changeStampsOf(host, factory) })
        if (usesModel && resolved) await planCache(step, stepRun, resolved, promptPrefixChars)
        await producers[leaf]({ step, stepRun, command, ...(argv ? { argv } : {}), resolved, system, skills, previous, iteration, ctx })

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
        const ownAfter = step.gate === 'after' && asked.length === 0 && ownGateOpens(step, stepRun.output, ctx)
        if (traits.alwaysAsksAfter || ownAfter) {
          const choices = ownAfter && choosable ? step.gateChoices : undefined
          const verdict = await gate(stepRun, 'after', ctx, retries, leaf === 'pull-request' ? { kind: 'pull-request' } : { kind: 'gate', gate: 'after' }, true, undefined, choices)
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
      // A wrong base ends the run here, before any file is applied: nothing on this base can close the gap (ADR-0138). The report is
      // kept on the step for the edition, which checks it with git; the error says only that it happened.
      const baseReport = checkingBase ? parseBaseCheck(stepRun.output) : undefined
      if (baseReport) {
        stepRun.baseReport = baseReport
        throw new Stop('failed', WRONG_BASE_ERROR)
      }
      if (leaf === 'pull-request') await openPullRequest(step, stepRun, ctx)

      stepRun.status = 'succeeded'
      stepRun.finishedAt = Date.now()
      let notApplied: string[] | undefined
      if (host.applyProposals && (step.kind === 'generate' || step.kind === 'refine')) {
        const proposals = await host.applyProposals(run, stepRun)
        for (const written of proposals.written) await emit({ type: 'artifact.applied', file: written.file, bytes: written.bytes })
        for (const refused of proposals.refused) await emit({ type: 'artifact.refused', file: refused.file, reason: refused.reason })
        notApplied = proposals.refused.map((r) => r.file)
      }
      // A command's whole output stays on the step; what later prompts and conditions read is the failure-focused version.
      promptText = leaf === 'command' ? commandOutputForPrompt(stepRun.output) : stepRun.output
      // The saved answer stays as the model wrote it. A later fix step reads what was not written, and why, as `{{steps.file-notes.output}}`;
      // a step that wrote everything clears the note, so it never outlives the answer it was about (ADR-0114).
      if (notApplied)
        (ctx.scope ?? outputs).set(
          FILE_NOTES_ID,
          notApplied.length === 0
            ? ''
            : `Forgeloop did not apply ${notApplied.join(', ')}: the answer ended before the file's block closed, so it looks cut short and the project still has the earlier version. Propose ${notApplied.length === 1 ? 'it' : 'them'} again, the whole file.`
        )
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

  return { recordFollowUps, runLeaf }
}
