import type { ApprovalCommand, ApprovalGateKind, CommandAccess, GateChoice, StepRun } from '@shared/domain'
import type { ApprovalDecision } from '@shared/api'
import { resolveAnswers, type AnsweredQuestion, type StepQuestion } from '@shared/questions'
import { AppError } from '../errors'
import type { PermissionAnswer, PermissionAsk } from '../providers/types'
import { supervisedPolicy } from '@shared/autonomy-helpers'
import { MAX_ASK_TEXT, shownAskText } from '../policy/ask-text'
import { allowKey, decide, describeRequest, judgedByText, type PolicyRequest } from '../policy/decide'
import { toolKindOf } from '../policy/tool-kind'
import { MAX_REJECT_RETRIES, Stop } from './common'
import type { Ctx } from './common'
import type { Fns, RunContext } from './context'

export function makeGate(c: RunContext): Pick<Fns, 'awaitDecision' | 'commandGate' | 'gate'> {
  const { run, host, factory, policy, attended, allowAlways } = c
  const emit: Fns['emit'] = (...args: Parameters<Fns['emit']>) => c.fns.emit(...args)

  /** Opens a gate and waits for the human's decision. Several gates can be open at once (parallel steps), so the run is "awaiting" until the last one closes. */
  const awaitDecision = async (step: StepRun, which: ApprovalGateKind, ctx: Ctx, command?: ApprovalCommand, questions?: StepQuestion[], choices?: GateChoice[]): Promise<ApprovalDecision> => {
    step.status = 'awaiting-approval'
    step.gate = which
    step.pendingCommand = command
    step.questions = questions
    step.choices = choices
    c.pendingGates++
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
      step.choices = undefined
      if (--c.pendingGates === 0) run.status = 'running'
    }
    step.status = 'running'
    step.gate = undefined
    return decision
  }

  /** The program a refused command starts with: its file name only, and only when it is one plain word. Arguments never leave the call. */
  const refusedProgram = (text: string | undefined): string | undefined => {
    const first = (text ?? '').trim().split(/\s+/)[0]?.split('/').pop() ?? ''
    return /^[A-Za-z0-9._+-]{1,40}$/.test(first) ? first : undefined
  }

  /**
   * A CLI provider asked whether it may run something during a model step (ADR-0034). The step waits, the user answers,
   * and the answer goes back to the tool: a refusal is told to the model and the step carries on, it does not stop the run.
   */
  const commandGate = async (step: StepRun, ask: PermissionAsk, ctx: Ctx, access?: { commandAccess?: CommandAccess; allowEdits: boolean }): Promise<PermissionAnswer> => {
    const toolKind = ask.toolKind ?? toolKindOf(ask.tool)
    // The policy and "always allow" work on the text as it was sent; what a person sees is the same text with hidden characters marked.
    const request: PolicyRequest = { kind: 'tool', tool: ask.tool, toolKind, text: ask.text }
    const command: ApprovalCommand = { tool: ask.tool, text: shownAskText(ask.text) }
    const tooLong = ask.text.length > MAX_ASK_TEXT
    /** Too long to be read whole: refused without asking, never cut and shown (ADR-0034). The model is told, so it can send less at once. */
    const refuseTooLong = async (): Promise<PermissionAnswer> => {
      const program = judgedByText(toolKind) ? refusedProgram(ask.text.slice(0, 200)) : undefined
      await emit({ type: 'policy.decision', path: step.path, request: describeRequest(request), verdict: 'deny', ruleId: 'ask.too-long', ...(program ? { program } : {}) })
      return { allow: false, reason: `Refused: this is ${ask.text.length} characters long, and a request over ${MAX_ASK_TEXT} characters cannot be read in full before it is approved. Split it into shorter ones.` }
    }
    // An ACP agent names what each call does and asks about all of them, so it is always judged: by the run's policy, or by
    // `supervised` when there is none. The Claude CLI only asks what its own rules leave open, and keeps its legacy path.
    const effective = policy ?? (ask.toolKind ? supervisedPolicy() : undefined)
    // A file outside the project folder is never allowed by a rule (ADR-0140): with nobody to ask it is refused, else a person decides.
    if (ask.outsideProject && !attended) {
      await emit({ type: 'policy.decision', path: step.path, request: describeRequest(request), verdict: 'deny', ruleId: 'files.outside-project' })
      return { allow: false, reason: 'Refused: the file is outside the project folder.' }
    }
    // A command, or an unknown tool, over the limit is refused at every level. A large file edit is still settled by its kind below.
    if (tooLong && judgedByText(toolKind)) return refuseTooLong()
    if (effective && !ask.outsideProject) {
      const d = decide(request, { policy: effective, commandAccess: access?.commandAccess, attended, allowEdits: access?.allowEdits ?? true, allowAlways, paused: host.autonomy?.paused() === true })
      if (d.verdict === 'allow' || d.verdict === 'deny') {
        const program = d.verdict === 'deny' ? refusedProgram(ask.text) : undefined
        await emit({ type: 'policy.decision', path: step.path, request: describeRequest(request), verdict: d.verdict, ruleId: d.ruleId, ...(program ? { program } : {}) })
        if (d.verdict === 'allow') return { allow: true }
        // A refusal that names what is allowed lets the model pick a command that will run instead of trying the next guess (ADR-0151).
        const allowed = d.ruleId === 'commands.unmatched' && access?.commandAccess?.level === 'allowed' ? access.commandAccess.allowed.slice(0, 20) : []
        return { allow: false, reason: `Refused by the autonomy policy (${d.ruleId}).${allowed.length > 0 ? ` Allowed commands: ${allowed.join('; ')}.` : ''}` }
      }
    }
    if (tooLong) return refuseTooLong()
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
    /** What the policy is asked; an ordinary gate when left out. A pull-request step's approval is `pull-request` (ADR-0033). */
    requested?: PolicyRequest,
    /** False for gates the policy must not settle (a skill whose content is not trusted, ADR-0020). */
    policyMayDecide = true,
    /** Questions the model asked (ADR-0061): the gate then waits for answers, and the autonomy policy never settles it. */
    questions?: StepQuestion[],
    /** A person picks one of these (ADR-0145). */
    choices?: GateChoice[]
  ): Promise<{ retry: false; decision: Extract<ApprovalDecision, { action: 'approve' }>; answered?: AnsweredQuestion[] } | { retry: true; reason: string }> => {
    const request: PolicyRequest = requested ?? { kind: 'gate', gate: which }
    // A choice is a person's: no policy settles it, and with nobody there to choose the step fails rather than guess (ADR-0145).
    if (choices && !attended && policy?.unattended.whenNobody !== 'wait') {
      const message = `"${step.title}" needs a person to choose, and nobody was there.`
      step.status = 'failed'
      step.error = message
      step.finishedAt = Date.now()
      await emit({ type: 'step.finished', step: { ...step } })
      throw new Stop('failed', message)
    }
    if (policy && policyMayDecide && !questions && !choices) {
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
    let decision = await awaitDecision(step, which, ctx, undefined, questions, choices)
    // The manager checks answers and choices before it hands them over; a wrong one that still gets here asks again instead of guessing.
    const badChoice = (d: ApprovalDecision): boolean => choices !== undefined && d.action === 'approve' && !choices.some((ch) => ch.value === d.choice)
    while (decision.action === 'answer' || badChoice(decision)) {
      if (decision.action !== 'answer') {
        decision = await awaitDecision(step, which, ctx, undefined, questions, choices)
        continue
      }
      const checked = questions ? resolveAnswers(questions, decision.answers) : undefined
      if (checked?.ok) {
        await emit({ type: 'approval.resolved', path: step.path, action: 'approve', edited: false })
        return { retry: false, decision: { action: 'approve' }, answered: checked.answered }
      }
      decision = await awaitDecision(step, which, ctx, undefined, questions, choices)
    }

    if (decision.action === 'approve') {
      const choice = choices ? decision.choice : undefined
      if (choice !== undefined) step.gateAnswer = choice
      await emit({
        type: 'approval.resolved',
        path: step.path,
        action: 'approve',
        edited: decision.editedOutput !== undefined && decision.editedOutput !== step.output,
        ...(choice !== undefined ? { choice } : {})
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

  return { awaitDecision, commandGate, gate }
}
