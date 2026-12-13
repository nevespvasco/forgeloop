import type { ApprovalCommand, StepRun } from '@shared/domain'
import { addVerification, classifyByRules, newVerification, type RunVerification, type VerificationCategory, type VerificationSource } from '@shared/verification'
import { runLimitExceeded } from '@shared/spend'
import { errorMessage } from '../errors'
import type { EngineEvent } from './engine'
import { Stop, formatBudgetPair } from './common'
import type { Ctx } from './common'
import type { Fns, RunContext } from './context'

export function makeBase(c: RunContext): Pick<Fns, 'outputsOf' | 'closeStepMcp' | 'askHuman' | 'filesBlock' | 'resetFiles' | 'vaultBlock' | 'memoryBlock' | 'diffBlock' | 'resetDiff' | 'itemBlock' | 'emit' | 'planVerification' | 'widenVerification' | 'sleep' | 'cancelStop' | 'checkAbort' | 'checkBudget' | 'upsert'> {
  const { options, run, host, factory, outputs, policy, attended, mcpServers } = c
  const awaitDecision: Fns['awaitDecision'] = (...args: Parameters<Fns['awaitDecision']>) => c.fns.awaitDecision(...args)

  /** What a step in this context reads as `steps.<id>.output`: a for-each copy's own outputs over the run's. */
  const outputsOf = (ctx: Ctx): ReadonlyMap<string, string> => (ctx.scope ? new Map([...outputs, ...ctx.scope]) : outputs)

  /** The MCP servers made for one step's own session end with the step; the shared one lasts for the run. */
  const closeStepMcp = async (path: string): Promise<void> => {
    for (const [key, entry] of [...mcpServers]) {
      if (!key.startsWith(`${path}:`)) continue
      mcpServers.delete(key)
      await entry.mcp.close().catch(() => undefined)
    }
  }

  /** A question for the person, through the usual gate. Nobody there (a scheduled or CI run) means no answer, unless the policy waits. */
  const askHuman = async (stepRun: StepRun, ctx: Ctx, question: string): Promise<string | undefined> => {
    if (!attended && policy?.unattended.whenNobody !== 'wait') return undefined
    const command: ApprovalCommand = { tool: 'ask', text: question.slice(0, 2000) }
    const decision = await awaitDecision(stepRun, 'command', ctx, command)
    await emit({ type: 'approval.resolved', path: stepRun.path, action: decision.action === 'approve' ? 'approve' : 'reject', edited: false, command })
    return decision.action === 'approve' ? (decision.editedOutput ?? '') : undefined
  }

  const lazy = <T>(load: () => Promise<T>): (() => Promise<T>) => {
    let cached: Promise<T> | undefined
    return () => (cached ??= load())
  }

  // The files are read again at the start of every pass of a loop (like the diff): a step that applied files in the pass before must be
  // seen by the next one, or a fix proposes whole files from the code as it was before the work and undoes it (ADR-0121).
  let filesCached: Promise<string> | undefined
  const filesBlock = (): Promise<string> =>
    (filesCached ??= host.buildFiles(factory).catch((e) => {
      throw new Stop('failed', errorMessage(e))
    }))
  const resetFiles = (): void => {
    filesCached = undefined
  }

  const vaultBlock = lazy(() => (host.buildVault ? host.buildVault(factory) : Promise.resolve('(No Obsidian vault is linked to this project.)')).catch((e) => `(The Obsidian vault could not be read: ${errorMessage(e)})`))

  const memoryBlock = lazy(() => host.buildMemory(factory))

  // The diff is read again at the start of every verification round: reviewers must see what the last fix changed, not the first diff.
  // One copy per budget: the task coverage review gets a larger one than the other reviewers (see ACCEPTANCE_DIFF_BUDGET).
  const diffCached = new Map<number | undefined, Promise<string>>()
  const diffBlock = (budget?: number): Promise<string> => {
    let cached = diffCached.get(budget)
    if (!cached) {
      cached = host.buildDiff(factory, budget).catch(() => '')
      diffCached.set(budget, cached)
    }
    return cached
  }
  const resetDiff = (): void => {
    diffCached.clear()
  }

  const itemBlock = lazy(() => {
    const origin = run.origin
    if (!origin) return Promise.resolve('(No issue, pull request, page or note is attached to this run.)')
    return host.buildItem(origin).catch((e) => {
      throw new Stop('failed', `Could not load ${origin.title ? `"${origin.title}"` : 'the linked item'}: ${errorMessage(e)}`)
    })
  })

  const emit = async (event: EngineEvent) => {
    await host.emit(event)
  }

  const planVerification = async (): Promise<RunVerification> => {
    if (c.verification) return c.verification
    const text = `${run.input}\n${run.origin ? await itemBlock().catch(() => '') : ''}`
    c.verification = addVerification(newVerification(), classifyByRules(text).map((hit) => hit.category), 'rules').plan
    run.verification = c.verification
    await emit({ type: 'verification.planned', categories: [...c.verification.categories], sources: structuredClone(c.verification.sources) })
    return c.verification
  }

  const widenVerification = async (categories: Iterable<VerificationCategory>, source: VerificationSource): Promise<void> => {
    const current = await planVerification()
    const next = addVerification(current, categories, source).plan
    if (JSON.stringify(next) === JSON.stringify(current)) return
    c.verification = next
    run.verification = next
    await emit({ type: 'verification.planned', categories: [...next.categories], sources: structuredClone(next.sources) })
  }

  const sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      const onAbort = (): void => (clearTimeout(t), resolve())
      const t = setTimeout(() => (signal.removeEventListener('abort', onAbort), resolve()), ms)
      signal.addEventListener('abort', onAbort, { once: true })
    })

  const cancelStop = (ctx: Ctx) =>
    new Stop('cancelled', ctx.group?.siblingStopped && !options.signal.aborted ? 'Cancelled: another step in the parallel group stopped' : 'Cancelled by user')

  const checkAbort = (ctx: Ctx) => {
    if (ctx.signal.aborted) throw cancelStop(ctx)
  }

  /** Enforce `factory.budget`, and the daily limits frozen on the run, which no run budget can loosen (ADR-0058). Called before each leaf step and after it finishes. */
  const checkBudget = () => {
    const daily = runLimitExceeded(run)
    if (daily) throw new Stop('failed', daily)
    const budget = factory.budget
    if (!budget) return
    if (budget.maxCostUsd !== undefined && run.usage.costUsd !== undefined && run.usage.costUsd > budget.maxCostUsd) {
      const [spent, max] = formatBudgetPair(run.usage.costUsd, budget.maxCostUsd)
      throw new Stop('failed', `Budget exceeded: ${spent} of ${max}`)
    }
    const tokens = run.usage.inputTokens + run.usage.outputTokens
    if (budget.maxTokens !== undefined && tokens > budget.maxTokens)
      throw new Stop('failed', `Budget exceeded: ${tokens.toLocaleString('en-US')} of ${budget.maxTokens.toLocaleString('en-US')} tokens`)
  }

  const upsert = (step: StepRun) => {
    const index = run.stepRuns.findIndex((s) => s.path === step.path)
    if (index === -1) run.stepRuns.push(step)
    else run.stepRuns[index] = step
  }

  return { outputsOf, closeStepMcp, askHuman, filesBlock, resetFiles, vaultBlock, memoryBlock, diffBlock, resetDiff, itemBlock, emit, planVerification, widenVerification, sleep, cancelStop, checkAbort, checkBudget, upsert }
}
