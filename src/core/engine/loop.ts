import type { LoopEnd, Step, StepRun } from '@shared/domain'
import { ADDRESS_IN_USE_MARK, NO_CHANGE_MARK, UNJUDGED_ERROR_PREFIX, VERIFICATION_ERROR_PREFIX } from '@shared/autopilot-helpers'
import { extractArtifacts } from '@shared/artifacts'
import { BASE_CHECKS_ID, compareChecks, comparisonFindings, parseMeasure } from '@shared/base-checks'
import { finishedRounds, loopPasses, seedsUnder } from '@shared/resume-helpers'
import { SLICE_SPARE_PASSES, advanceLedger, currentSlice, ledgerComplete, newLedger, parseSliceList, sliceView, type SliceLedger } from '@shared/slices'
import { allowsNoTests, layerFindings } from '@shared/test-layers'
import { criteriaFindings, extractCriteria } from '@shared/task-criteria'
import { allowsTestRemoval, findTestTampering, TAMPERING_HEADING } from '@shared/test-tampering'
import { REMEMBERED_PASS_PREFIX, VERIFICATION_LABEL, classifyByRules, commandVerdict, generalChecks, parseVerificationVerdict, verificationStalled, verificationDrifting, isDocsPath, DRIFT_ROUNDS, STALL_ROUNDS, type VerificationCategory } from '@shared/verification'
import { commandFailure } from '../command-failure'
import { errorMessage } from '../errors'
import { Stop } from './common'
import type { Ctx } from './common'
import type { Fns, RunContext, VerifyMemory } from './context'
import { changeStampsOf, provenSame, sameStamps } from './stamps'

export function makeLoop(c: RunContext): Pick<Fns, 'verificationSuites' | 'prepareVerificationRound' | 'verificationResults' | 'runLoop'> {
  const { run, host, factory } = c
  const emit: Fns['emit'] = (...args: Parameters<Fns['emit']>) => c.fns.emit(...args)
  const planVerification: Fns['planVerification'] = (...args: Parameters<Fns['planVerification']>) => c.fns.planVerification(...args)
  const widenVerification: Fns['widenVerification'] = (...args: Parameters<Fns['widenVerification']>) => c.fns.widenVerification(...args)
  const upsert: Fns['upsert'] = (...args: Parameters<Fns['upsert']>) => c.fns.upsert(...args)
  const judge: Fns['judge'] = (...args: Parameters<Fns['judge']>) => c.fns.judge(...args)
  const askAboutCondition: Fns['askAboutCondition'] = (...args: Parameters<Fns['askAboutCondition']>) => c.fns.askAboutCondition(...args)
  const judgedLimits: Fns['judgedLimits'] = (...args: Parameters<Fns['judgedLimits']>) => c.fns.judgedLimits(...args)
  const resetDiff: Fns['resetDiff'] = () => c.fns.resetDiff()
  const diffBlock: Fns['diffBlock'] = (...args: Parameters<Fns['diffBlock']>) => c.fns.diffBlock(...args)
  const resetFiles: Fns['resetFiles'] = () => c.fns.resetFiles()
  const itemBlock: Fns['itemBlock'] = () => c.fns.itemBlock()
  const runSteps: Fns['runSteps'] = (...args: Parameters<Fns['runSteps']>) => c.fns.runSteps(...args)

  /** The verification suites of a loop body, with their path below the pass (a parallel group's children are `group/child`). */
  const verificationSuites = (steps: readonly Step[], base: string): { step: Step; rel: string }[] =>
    steps.flatMap((s) => [
      ...(s.verifies && !s.disabled ? [{ step: s, rel: `${base}${s.id}` }] : []),
      ...(s.kind === 'parallel' ? verificationSuites(s.steps ?? [], `${base}${s.id}/`) : [])
    ])

  /** The criteria the task lists, read by code when a round starts (ADR-0161). Empty when it lists none. */
  let taskCriteria: string[] = []

  /** Before a pass of a verified loop: widen the plan from what the run changed so far, and refuse a plan the factory cannot check. */
  const prepareVerificationRound = async (suites: { step: Step }[]): Promise<void> => {
    resetDiff()
    const paths = (await host.changedPaths?.(factory).catch(() => [] as string[])) ?? []
    if (paths.length > 0) await widenVerification(classifyByRules('', paths).map((hit) => hit.category), 'diff')
    // The task coverage and the code review come from rules, and only where this loop has a suite for them: a factory made before they
    // existed keeps working. The task text is the run's input and the linked item, the same text the first plan was made from.
    const has = (category: VerificationCategory): boolean => suites.some((s) => s.step.verifies === category)
    if (has('acceptance') || has('review')) {
      const text = `${run.input}\n${run.origin ? await itemBlock().catch(() => '') : ''}`
      taskCriteria = has('acceptance') ? extractCriteria(text) : []
      const general = generalChecks(text, paths).filter((hit) => has(hit.category))
      const coverage = general.filter((hit) => hit.category === 'acceptance').map((hit) => hit.category)
      const review = general.filter((hit) => hit.category === 'review').map((hit) => hit.category)
      if (coverage.length > 0) await widenVerification(coverage, 'rules')
      if (review.length > 0) await widenVerification(review, 'diff')
    }
    const missing = (await planVerification()).categories.filter((c) => !suites.some((s) => s.step.verifies === c))
    if (missing.length > 0) throw new Stop('failed', `${VERIFICATION_ERROR_PREFIX}: this factory has no check for ${missing.map((c) => VERIFICATION_LABEL[c]).join(', ')}, which this task needs.`)
  }

  /**
   * The project's checks against what the same checks did on the base before the task changed anything (ADR-0150). Only when the checks
   * ran apart and the base was measured; otherwise it is the old rule: the command passes on exit code 0.
   */
  const baselineVerdict = (output: string): { verdict: 'pass' | 'fail'; findings: string[]; warnings?: string[] } => {
    const root = factory.context.projectPath
    const now = parseMeasure(output, root)
    const baseRun = run.stepRuns.find((r) => r.stepId === BASE_CHECKS_ID && r.status === 'succeeded')
    const base = baseRun ? parseMeasure(baseRun.output, root) : undefined
    if (!now || !base) return commandVerdict(output, 'baseline')
    const { findings, warnings } = comparisonFindings(compareChecks(now, base))
    return { verdict: findings.length > 0 ? 'fail' : 'pass', findings, ...(warnings.length > 0 ? { warnings } : {}) }
  }

  /**
   * A command suite judged on the engine's exit line alone. When it failed, the finding names the step and carries the line that says
   * why, made inert (ADR-0169): "Project checks: exit code 1" told nobody that the specs never started.
   */
  const commandSuiteVerdict = (step: Step, output: string, category: VerificationCategory): { verdict: 'pass' | 'fail'; findings: string[]; addressInUse?: true } => {
    const v = commandVerdict(output, category)
    if (v.verdict === 'pass') return v
    const failure = commandFailure(step.title, output)
    return { verdict: 'fail', findings: [failure.finding], ...(failure.addressInUse ? { addressInUse: true as const } : {}) }
  }

  /**
   * What this round's diff did to the project's tests (ADR-0160, ADR-0163): tests removed, skipped or made to say less, and layers that changed with no test. Found by the app from the diff,
   * in fixed words, and never by a model; a task that carries the label may remove tests.
   */
  const tamperingFindings = async (): Promise<string[]> => {
    const { findings } = findTestTampering(await diffBlock(400_000).catch(() => ''))
    const paths = (await host.changedPaths?.(factory).catch(() => [] as string[])) ?? []
    // Only the autopilot's own runs (ADR-0163): a person's factory decides for itself whether a change needs a test.
    const layers = run.trigger === 'autopilot' ? layerFindings(paths) : []
    if (findings.length === 0 && layers.length === 0) return []
    const text = `${run.input}\n${run.origin ? await itemBlock().catch(() => '') : ''}`
    return [...(allowsTestRemoval(text) ? [] : findings), ...(allowsNoTests(text) ? [] : layers)]
  }

  /** The tampering is a finding of the project's checks: this round fails, and the fix step reads it at the top of the checks' output. */
  const withTampering = (results: ReturnType<typeof verificationResults>, findings: string[], suites: { step: Step; rel: string }[], prefix: string): ReturnType<typeof verificationResults> => {
    if (findings.length === 0) return results
    const own = suites.find((x) => x.step.verifies === 'baseline' && !x.step.changedSpecs)
    const stepRun = own ? run.stepRuns.find((r) => r.path === `${prefix}${own.rel}`) : undefined
    const note = `${TAMPERING_HEADING}\n${findings.map((f) => `- ${f}`).join('\n')}\n\n`
    if (stepRun && own && !stepRun.output.startsWith(TAMPERING_HEADING)) {
      upsert({ ...stepRun, output: `${note}${stepRun.output}` })
      // The fix step of the next round reads the checks as `steps.<id>.output`, which is this map and not the step run.
      c.outputs.set(own.step.id, `${note}${c.outputs.get(own.step.id) ?? ''}`)
    }
    // What the app found in the diff is about the code: the round is no longer one that only commands failed.
    return results.map((r) => {
      if (r.category !== 'baseline') return r
      const { environment: _environment, commandOnly: _commandOnly, ...rest } = r
      return { ...rest, verdict: 'fail' as const, findings: [...findings, ...r.findings].slice(0, 20) }
    })
  }

  /** What every selected category came to in one pass. A category with no suite that ran, or a verdict not clearly pass, is a failure. */
  const verificationResults = (suites: { step: Step; rel: string }[], prefix: string): { category: VerificationCategory; verdict: 'pass' | 'fail'; unjudged?: true; environment?: true; commandOnly?: true; findings: string[]; warnings?: string[] }[] =>
    (c.verification?.categories ?? []).map((category) => {
      const ran = suites
        .filter((s) => s.step.verifies === category)
        .map((s) => ({ step: s.step, stepRun: run.stepRuns.find((r) => r.path === `${prefix}${s.rel}`) }))
        .filter((x) => x.stepRun && x.stepRun.status !== 'skipped')
      if (ran.length === 0) {
        // A suite that was skipped says why (the code review waits for the task coverage): that is more useful than "nothing ran".
        const reasons = suites.filter((s) => s.step.verifies === category).map((s) => run.stepRuns.find((r) => r.path === `${prefix}${s.rel}`)?.skipReason).filter((r): r is string => !!r)
        // Skipped because it passed in an earlier round and nothing asked for it again (ADR-0116): that is a pass, not a missing check.
        // The project's checks keep the warnings of the round they ran in: the evidence is read from the last round only (ADR-0172).
        if (reasons.some((r) => r.startsWith(REMEMBERED_PASS_PREFIX))) {
          const warnings = category === 'baseline' ? (c.verifyMemory?.checkWarnings ?? []) : []
          return { category, verdict: 'pass' as const, findings: [] as string[], ...(warnings.length > 0 ? { warnings } : {}) }
        }
        return { category, verdict: 'fail' as const, findings: [reasons[0] ?? `No check for ${VERIFICATION_LABEL[category]} ran in this round.`] }
      }
      const failed = ran.flatMap(({ step: s, stepRun }) => {
        const sr = stepRun as StepRun
        // A reviewer that did not finish (it timed out or crashed) said nothing about the code; a command that did not finish is a failed check.
        if (sr.status !== 'succeeded') return [{ verdict: 'fail' as const, ...(s.kind === 'command' || s.kind === 'device' ? {} : { unjudged: true as const }), findings: [`${s.title} did not finish${sr.error ? `: ${sr.error}` : ''}.`] }]
        // A device step that finished succeeded in every action it was asked to do; one that failed is a step that did not finish (above, ADR-0121).
        // The changed specs (ADR-0156) are judged on the engine's exit-code line only: a spec the model wrote could print a result block.
        const v = s.kind === 'command' ? (category === 'baseline' && !s.changedSpecs ? baselineVerdict(sr.output) : commandSuiteVerdict(s, sr.output, category)) : s.kind === 'device' ? { verdict: 'pass' as const, findings: [] as string[] } : parseVerificationVerdict(sr.output, category)
        // The task coverage answers each criterion the task lists; a criterion that is not met, or not answered, fails the round whatever the verdict said (ADR-0161).
        const unmet = category === 'acceptance' && s.kind !== 'command' && s.kind !== 'device' && !('unjudged' in v && v.unjudged) ? criteriaFindings(sr.output, taskCriteria) : []
        if (unmet.length > 0) return [{ ...v, verdict: 'fail' as const, findings: [...unmet, ...v.findings].slice(0, 20) }]
        return [s.kind === 'command' ? { ...v, command: true as const } : v]
      })
      const failing = failed.filter((v) => v.verdict === 'fail')
      // Only commands failed here, and (below) whether every one of them could not start on a taken address (ADR-0169).
      const commandOnly = failing.length > 0 && failing.every((v) => 'command' in v && v.command === true)
      const environment = commandOnly && failing.every((v) => 'addressInUse' in v && v.addressInUse === true)
      // One suite that found something wrong is a real failure whatever the others did; only when every failure is a missing answer is the category unjudged.
      const unjudged = failing.length > 0 && failing.every((v) => 'unjudged' in v && v.unjudged === true)
      const warnings = failed.flatMap((v) => ('warnings' in v ? (v.warnings ?? []) : [])).slice(0, 20)
      return { category, verdict: failing.length > 0 ? ('fail' as const) : ('pass' as const), ...(unjudged ? { unjudged: true as const } : {}), ...(environment ? { environment: true as const } : {}), ...(commandOnly ? { commandOnly: true as const } : {}), findings: failing.flatMap((v) => v.findings).slice(0, 20), ...(warnings.length > 0 ? { warnings } : {}) }
    })

  /** The titles of the command suites of the failing categories that did not pass in this round, for the line that says why the loop stopped. */
  const failedCommandTitles = (suites: { step: Step; rel: string }[], prefix: string, failing: readonly VerificationCategory[]): string[] =>
    suites
      .filter((s) => s.step.kind === 'command' && s.step.verifies !== undefined && failing.includes(s.step.verifies))
      .filter((s) => {
        const sr = run.stepRuns.find((r) => r.path === `${prefix}${s.rel}`)
        if (!sr || sr.status === 'skipped') return false
        if (sr.status !== 'succeeded') return true
        return (s.step.verifies === 'baseline' && !s.step.changedSpecs ? baselineVerdict(sr.output) : commandVerdict(sr.output, s.step.verifies as VerificationCategory)).verdict === 'fail'
      })
      .map((s) => s.step.title.replace(/\s+/g, ' ').trim().slice(0, 80))
      .filter(Boolean)

  /** What each changed file holds now (ADR-0155); undefined when the host cannot say, which makes every remembered category run again. */
  const stampChanges = (): ReturnType<typeof changeStampsOf> => changeStampsOf(host, factory)

  /**
   * The remembered categories the last round must look at again (ADR-0155): those whose concern a fix touched since each one passed, by
   * the same path rules that pick a category from a diff, plus the task coverage always. Without the stamps of both rounds, all of them.
   */
  const rerunInLastRound = (remembered: ReadonlySet<VerificationCategory>, passedRound: ReadonlyMap<VerificationCategory, number>, stamps: ReadonlyMap<number, Record<string, string | null> | undefined>, now: Record<string, string | null> | undefined): Set<VerificationCategory> => {
    const again = new Set<VerificationCategory>()
    for (const category of remembered) {
      const round = passedRound.get(category)
      const then = round === undefined ? undefined : stamps.get(round)
      if (category === 'acceptance' || !then || !now) {
        again.add(category)
        continue
      }
      const touched = [...new Set([...Object.keys(then), ...Object.keys(now)])].filter((p) => !(p in then && p in now) || then[p] === null || then[p] !== now[p])
      if (touched.length === 0) continue
      const concerns = new Set([...classifyByRules('', touched), ...generalChecks('', touched)].map((hit) => hit.category))
      if (concerns.has(category)) again.add(category)
    }
    return again
  }

  /**
   * What a pull request held for a person has to say, when a loop that would block may end that way instead (ADR-0176); undefined when it
   * may not. Only an autopilot run whose task coverage is part of the plan, that had a round with nothing failing, and whose last round
   * left the project's checks and the security review passing and no criterion of the task open. Decided from the record, never by a model.
   */
  const heldFindings = (suites: { step: Step; rel: string }[], prefix: string, results: ReturnType<typeof verificationResults>, wasGreen: boolean, stale: ReadonlySet<VerificationCategory>): NonNullable<LoopEnd['held']> | undefined => {
    if (run.trigger !== 'autopilot' || !wasGreen) return undefined
    const of = (category: VerificationCategory) => results.find((r) => r.category === category)
    const ranIn = (category: VerificationCategory): StepRun[] =>
      suites.filter((s) => s.step.verifies === category).map((s) => run.stepRuns.find((r) => r.path === `${prefix}${s.rel}`)).filter((r): r is StepRun => !!r && r.status !== 'skipped')
    const coverage = of('acceptance')
    if (!coverage || of('baseline')?.verdict !== 'pass') return undefined
    if (of('security')?.verdict === 'fail' || stale.has('security')) return undefined
    // Without a list of criteria there is nothing that says the core of the task is done: a coverage that fails then blocks as before.
    if (coverage.verdict === 'fail' && (taskCriteria.length === 0 || ranIn('acceptance').some((r) => criteriaFindings(r.output, taskCriteria).length > 0))) return undefined
    const failed = results.filter((r) => r.verdict === 'fail')
    // A command or a device check that failed is a fact, not an opinion: it blocks, also when a reviewer of its category failed too.
    const measured = suites.filter((s) => (s.step.kind === 'command' || s.step.kind === 'device') && failed.some((r) => r.category === s.step.verifies))
    if (measured.some((s) => {
      const sr = run.stepRuns.find((r) => r.path === `${prefix}${s.rel}`)
      return sr && sr.status !== 'skipped' && (sr.status !== 'succeeded' || (s.step.kind === 'command' && commandVerdict(sr.output, s.step.verifies as VerificationCategory).verdict === 'fail'))
    })) return undefined
    return [
      ...failed.map((r) => ({ category: r.category, findings: ranIn(r.category).length > 0 ? r.findings : ['It did not read the final change.'] })),
      ...[...stale].filter((category) => !failed.some((r) => r.category === category)).map((category) => ({ category, findings: ['It did not read the change again after the last fix.'] }))
    ]
  }

  /** A loop: its body, in order, up to `maxIterations` times or until `stopWhen` appears. */
  const runLoop = async (step: Step, path: string, iteration: number | undefined, ctx: Ctx, previousIn: string, seeds?: StepRun[]): Promise<string> => {
    let previous = previousIn
    const loopRun: StepRun = { path, stepId: step.id, title: step.title, kind: 'loop', iteration, status: 'running', output: '', startedAt: Date.now() }
    upsert(loopRun)
    await emit({ type: 'step.started', step: { ...loopRun } })
    const max = loopPasses(step)
    const body = step.steps ?? []
    const stopLabel = step.stopWhen?.trim()
    const stopText = stopLabel?.toLowerCase()
    const judgedStop = step.stopWhenJudged
    const verified = step.stopWhenVerified === true
    const suites = verified ? verificationSuites(body, '') : []
    let stoppedVerified = false
    let failing: VerificationCategory[] = []
    let ran = 0
    let stoppedOnText = false
    let stalledOn: VerificationCategory[] | undefined
    // A round another round cannot help (ADR-0169): the fixed words of why, and the steps that failed.
    let hopeless: { why: 'address' | 'no-change'; titles: string[] } | undefined
    let driftedOn: VerificationCategory[] | undefined
    let stoppedJudged = false
    let stoppedItems = false
    // What a person has to decide, when the last round allows a pull request held for one (ADR-0176).
    let held: LoopEnd['held']
    // A slice loop (ADR-0133): the engine keeps the ledger of which slice is built. A list it cannot read leaves the loop as it was.
    let ledger: SliceLedger | undefined
    const checkId = [...body].reverse().find((s) => s.kind === 'command' && !s.disabled)?.id
    /** Whether the pass with this prefix left the project's checks passing (no command step in the body: the pass counts). */
    const passChecksPassed = (prefix: string): boolean => {
      if (!checkId) return true
      const check = run.stepRuns.find((r) => r.path === `${prefix}${checkId}`)
      // The same rule as the verification: a formatter the base already failed does not hold a slice back (ADR-0150).
      return check?.status === 'succeeded' && baselineVerdict(check.output).verdict === 'pass'
    }
    const eachOf = (l: SliceLedger): Ctx['each'] => {
      const view = sliceView(l)
      return view ? { text: view.text, index: view.index, total: view.total, done: view.done, todo: view.todo } : undefined
    }
    const recordLedger = async (l: SliceLedger): Promise<void> => {
      ledger = l
      loopRun.ledger = l
      await emit({ type: 'step.ledger', path, ledger: l })
    }
    try {
      if (step.itemsFrom) {
        const source = run.stepRuns.find((r) => r.path === step.itemsFrom && r.status === 'succeeded')?.output ?? ''
        const parsed = parseSliceList(source)
        if (parsed) await recordLedger(newLedger(parsed.items))
      }
      // A resume (ADR-0113): the rounds the earlier run finished are copied, in order, so the next one sees what they left (the previous
      // output, each step's output, the findings). The loop goes on at the round after them, or inside the one that stopped half way, and
      // gets its full number of rounds again from there: a person pressed Resume, so the limit counts from that press.
      const finished = seeds ? finishedRounds(body, path, seeds) : 0
      for (let k = 1; seeds && k <= finished; k++) {
        const each = ledger ? eachOf(ledger) : undefined
        previous = await runSteps(body, `${path}#${k}/`, each ? { ...ctx, each } : ctx, previous, k, seedsUnder(seeds, `${path}#${k}`))
        // The ledger is rebuilt from the rounds copied: the same rule as when they ran.
        const index = ledger ? currentSlice(ledger) : undefined
        if (ledger && index !== undefined) ledger = advanceLedger(ledger, index, passChecksPassed(`${path}#${k}/`))
      }
      if (ledger && finished > 0) await recordLedger(ledger)
      const first = finished + 1
      ran = finished
      // Which categories failed in each round of this run, oldest first: a loop that goes nowhere stops early (ADR-0116). The rounds an
      // earlier run did are not counted, so a person who presses Resume always gets a fresh start (ADR-0113).
      const history: VerificationCategory[][] = []
      // Whether each round's fixes were only documentation: reviewers never run out of nits in prose.
      const docsOnly: boolean[] = []
      // The rounds the loop may run. One more is allowed, once, for the last round that looks at everything again.
      // A slice loop runs one pass per slice still to build and a few spare for retries, never more than its limit allows plus those.
      let end = first + (ledger ? Math.max(1, Math.min(max + SLICE_SPARE_PASSES, ledger.items.length - ledger.done.length + SLICE_SPARE_PASSES)) : max)
      let bonusUsed = false
      // The round that fixes what a confirming round found at the limit, granted once per run (ADR-0175).
      let lateFixRound: number | undefined
      const memory: VerifyMemory | undefined = verified ? { skip: new Set(), passedRound: new Map(), confirming: false, checkedOn: new Map(), checkWarnings: [] } : undefined
      // What the changed files held at the end of each round of this run, for the last round to compare against (ADR-0155).
      const stamps = new Map<number, Record<string, string | null> | undefined>()
      c.verifyMemory = memory
      for (let i = first; i < end; i++) {
        const prefix = `${path}#${i}/`
        if (ledger && ledgerComplete(ledger)) {
          stoppedItems = true
          break
        }
        const sliceIndex = ledger ? currentSlice(ledger) : undefined
        // What the passes before wrote is on disk now: `{{files}}` is read again for this one (ADR-0121).
        resetFiles()
        if (verified) await prepareVerificationRound(suites)
        // Later passes mean the earlier ones did not settle it: from `escalateAfter + 1` on, ask for the strong tier.
        const escalated = step.escalateAfter !== undefined && i > step.escalateAfter ? { ...ctx, escalate: true } : ctx
        // Steps that verify a category fail the round, not the run, in a verified loop; a loop inside it starts over from its own setting.
        const verifiedCtx = verified ? { ...escalated, verified: true } : escalated.verified ? { ...escalated, verified: false } : escalated
        const each = ledger ? eachOf(ledger) : undefined
        const passCtx = each ? { ...verifiedCtx, each } : verifiedCtx
        // Only the round a resume starts in has records to go on from; the steps of it that finished are copied, the rest run.
        const inRound = i === first && seeds ? seedsUnder(seeds, `${path}#${i}`) : []
        previous = await runSteps(body, prefix, passCtx, previous, i, inRound.length > 0 ? inRound : undefined)
        ran = i
        // What this round's fix step proposed: only documentation, however much code the run changed before (unrelated edits stay in the diff).
        const proposed = extractArtifacts(run.stepRuns.find((r) => r.path === `${prefix}fixes`)?.output ?? '')
        docsOnly.push(proposed.length > 0 && proposed.every((a) => isDocsPath(a.file)))
        const produced = body
          .map((s) => run.stepRuns.find((r) => r.path === `${prefix}${s.id}` && r.status === 'succeeded')?.output)
          .filter((o): o is string => o !== undefined)
        loopRun.output = produced[produced.length - 1] ?? ''
        if (verified) {
          const results = withTampering(verificationResults(suites, prefix), await tamperingFindings(), suites, prefix)
          await emit({ type: 'verification.round', path, round: i, results: results.map(({ commandOnly: _commandOnly, ...shown }) => shown) })
          // A reviewer that gave no usable answer has not said the code is wrong (ADR-0122). Another round would send the agent to change
          // code it was never told about, so the loop stops here: no fix, no stall count, and the run fails with a line that says so.
          const unjudged = results.filter((r) => r.unjudged).map((r) => r.category)
          if (unjudged.length > 0)
            throw new Stop('failed', `${UNJUDGED_ERROR_PREFIX}: the review of ${unjudged.map((c) => VERIFICATION_LABEL[c]).join(', ')} gave no usable answer in round ${i}, so nothing was sent to fix and nothing can be merged. Check the reviewer, then resume.`)
          failing = results.filter((r) => r.verdict === 'fail').map((r) => r.category)
          history.push(failing)
          const mem = memory as NonNullable<typeof memory>
          mem.checkWarnings = results.find((r) => r.category === 'baseline')?.warnings ?? []
          stamps.set(i, await stampChanges())
          // Only what the last round said may hold a pull request.
          held = undefined
          if (failing.length === 0) {
            // Some categories were not run in this round, only remembered: one last round looks again at those a fix touched since they
            // passed, and the task coverage again, before the loop ends (ADR-0155). When none is left, this round already saw the end
            // state: a remembered task coverage is always in `again`, so with none left it ran in this round.
            const again = mem.skip.size > 0 && !mem.confirming ? rerunInLastRound(mem.skip, mem.passedRound, stamps, stamps.get(i)) : new Set<VerificationCategory>()
            if (again.size > 0) {
              // What ran in this round passed on exactly what the last round would see (it fixes nothing): it is remembered from here.
              const passed = results.filter((r) => r.verdict === 'pass' && r.category !== 'baseline').map((r) => r.category)
              for (const category of passed) if (!mem.skip.has(category)) mem.passedRound.set(category, i)
              mem.confirming = true
              // The task coverage too, when the files are proven to be the ones it just passed: asked twice about the same change it may
              // answer differently, and that is no finding (ADR-0176). Any doubt about the files asks it again.
              const coverage = suites.filter((s) => s.step.verifies === 'acceptance')
              const coverageStands = coverage.length > 0 && coverage.every((s) => {
                const seen = mem.checkedOn.get(s.step.id)
                return seen?.round === i && seen.stamps !== undefined && provenSame(seen.stamps, stamps.get(i))
              })
              mem.skip = new Set(passed.filter((category) => !again.has(category) && (category !== 'acceptance' || coverageStands)))
              if (!bonusUsed && i + 1 >= end) {
                end = i + 2
                bonusUsed = true
              }
              continue
            }
            stoppedVerified = true
            break
          }
          // A round that only confirms already ran what a fix touched; any other round leaves remembered reviews that have not seen its fix.
          const stale = mem.confirming ? new Set<VerificationCategory>() : rerunInLastRound(mem.skip, mem.passedRound, stamps, stamps.get(i))
          held = heldFindings(suites, prefix, results, history.some((round) => round.length === 0), stale)
          // Only commands failed, and nothing a fix step writes can make them pass (ADR-0169): every one could not start because an
          // address was taken on the machine, or they failed again on files the fix step of this round left exactly as they were.
          const failed = results.filter((r) => r.verdict === 'fail')
          if (failed.every((r) => r.commandOnly)) {
            const before = stamps.get(i - 1)
            const now = stamps.get(i)
            const fixRan = i > first && run.stepRuns.some((r) => r.path === `${prefix}fixes` && r.status === 'succeeded')
            const why = failed.every((r) => r.environment) ? ('address' as const) : fixRan && before && now && sameStamps(before, now) ? ('no-change' as const) : undefined
            if (why) {
              hopeless = { why, titles: failedCommandTitles(suites, prefix, failing) }
              break
            }
          }
          // What passed is not run again until the last round; what failed is.
          const stalled = verificationStalled(history)
          if (stalled) {
            stalledOn = stalled
            break
          }
          const drifted = verificationDrifting(history, docsOnly)
          if (drifted) {
            driftedOn = drifted
            break
          }
          // A confirming round runs no fix, so what it finds at the limit could never be fixed: one round fixes it and one confirms
          // the fix (ADR-0175). A fix round that does not fix it ends the loop.
          if (lateFixRound === i) break
          if (mem.confirming && lateFixRound === undefined && i + 1 >= end) {
            lateFixRound = i + 1
            end = i + 3
          }
          // A category that ran and passed in this round passed on what this round saw; one only remembered keeps the round it last ran in.
          const remembered = mem.skip
          mem.confirming = false
          mem.skip = new Set(results.filter((r) => r.verdict === 'pass' && r.category !== 'baseline').map((r) => r.category))
          for (const category of [...mem.passedRound.keys()]) if (failing.includes(category)) mem.passedRound.delete(category)
          for (const category of mem.skip) if (!remembered.has(category) || !mem.passedRound.has(category)) mem.passedRound.set(category, i)
          continue
        }
        if (ledger && sliceIndex !== undefined) {
          await recordLedger(advanceLedger(ledger, sliceIndex, passChecksPassed(prefix)))
          if (ledgerComplete(ledger)) {
            stoppedItems = true
            break
          }
          // With a ledger the engine decides when the slices are done: a stop text the model wrote does not end the loop.
          continue
        }
        if (stopText && produced.some((o) => o.toLowerCase().includes(stopText))) {
          stoppedOnText = true
          break
        }
        // The text check is free, so it goes first. Then TypeSafe is asked about the pass's last output; doubt asks a person, and
        // with nobody there the loop simply goes on (`maxIterations` still ends it).
        if (judgedStop && loopRun.output) {
          const { question, yesAbove, noBelow } = judgedLimits(judgedStop)
          const j = await judge(path, question, loopRun.output, { yesAbove, noBelow }, ctx)
          if (j.outcome === 'yes') stoppedJudged = true
          else if (j.outcome !== 'no') stoppedJudged = (await askAboutCondition(loopRun, ctx, question, j, `Stop the loop after pass ${i}?`)) === true
          if (stoppedJudged) break
        }
      }
      if (verified && !stoppedVerified && driftedOn)
        throw new Stop(
          'failed',
          `${VERIFICATION_ERROR_PREFIX}: only documentation was changed in the last ${DRIFT_ROUNDS} rounds and ${driftedOn.map((c) => VERIFICATION_LABEL[c]).join(', ')} kept finding something new, so the loop stopped after ${ran} ${ran === 1 ? 'round' : 'rounds'}. A task that asks for a concept or a design is being checked like code: decide whether it should be built, or run it without these reviews, before resuming.`
        )
      if (verified && !stoppedVerified && hopeless) {
        const names = hopeless.titles.join(', ') || failing.map((c) => VERIFICATION_LABEL[c]).join(', ')
        const rounds = `${ran} ${ran === 1 ? 'round' : 'rounds'}`
        throw new Stop(
          'failed',
          hopeless.why === 'address'
            ? `${VERIFICATION_ERROR_PREFIX}: ${names} could not start because ${ADDRESS_IN_USE_MARK}, so the loop stopped after ${rounds}. No change to the code frees it: stop the program that holds the address, then resume.`
            : `${VERIFICATION_ERROR_PREFIX}: ${names} failed again and ${NO_CHANGE_MARK}, so the loop stopped after ${rounds}. Another round would run the same command on the same files: read its output and decide what to change before resuming.`
        )
      }
      if (verified && !stoppedVerified && stalledOn)
        throw new Stop(
          'failed',
          `${VERIFICATION_ERROR_PREFIX}: ${stalledOn.map((c) => VERIFICATION_LABEL[c]).join(', ')} failed in each of the last ${STALL_ROUNDS} rounds and the number of failing checks did not go down, so the loop stopped after ${ran} ${ran === 1 ? 'round' : 'rounds'}. Read the findings and decide what to change before resuming.`
        )
      if (verified && !stoppedVerified && !held)
        throw new Stop('failed', `${VERIFICATION_ERROR_PREFIX}: ${failing.map((c) => (c === 'review' && failing.includes('acceptance') ? `${VERIFICATION_LABEL[c]} (not reached: it waits for the task coverage)` : VERIFICATION_LABEL[c])).join(', ')} still failing after ${ran} ${ran === 1 ? 'round' : 'rounds'}.`)
      const judgedQuestion = judgedStop?.question.trim() || undefined
      loopRun.loopEnd = stoppedVerified
        ? { reason: 'verified', iterations: ran }
        : verified && held
        ? { reason: 'held', iterations: ran, held }
        : stoppedItems
        ? { reason: 'items', iterations: ran }
        : stoppedOnText
        ? { reason: 'stop-text', iterations: ran, stopText: stopLabel }
        : stoppedJudged
          ? { reason: 'judged', iterations: ran, ...(judgedQuestion ? { stopQuestion: judgedQuestion } : {}) }
          : stopLabel || judgedQuestion
            ? { reason: 'limit', iterations: ran, ...(stopLabel ? { stopText: stopLabel } : {}), ...(judgedQuestion ? { stopQuestion: judgedQuestion } : {}) }
            : { reason: 'completed', iterations: ran }
      loopRun.status = 'succeeded'
    } catch (error) {
      loopRun.status = error instanceof Stop && error.status === 'cancelled' ? 'cancelled' : 'failed'
      loopRun.error = errorMessage(error)
      throw error
    } finally {
      if (verified) c.verifyMemory = undefined
      loopRun.finishedAt = Date.now()
      await emit({ type: 'step.finished', step: { ...loopRun } })
    }
    return previous
  }

  return { verificationSuites, prepareVerificationRound, verificationResults, runLoop }
}
