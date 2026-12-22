import { costOf, estimateTokens, priceFor } from '@shared/domain-helpers'
import type { Step, StepRun, Usage } from '@shared/domain'
import { isBuiltInTier, isUnattendedTrigger } from '@shared/domain-helpers'
import { withEditsInPlace } from '@shared/artifacts'
import { filesForAgent } from '@shared/agent-context'
import { AppError, errorMessage, isAbort } from '../errors'
import type { PermissionAsk } from '../providers/types'
import { CONTEXT_WARNING } from '../providers/acp/limits'
import { resolveRunAccess } from './run-access'
import { previousSession, sessionScope, sharesSession, tooFullToContinue } from './sessions'
import type { ForgeloopMcp } from '../mcp/host'
import { createToolHandler } from '../mcp/tools'
import { planSlots, readsAhead, stablePrefix } from './cache-plan'
import type { ResolvedProvider } from './engine'
import { toBase64, MAX_STEP_OUTPUT_CHARS, MAX_TOOL_CALLS, MAX_IMAGES, MAX_IMAGE_BYTES, MAX_EVENT_TEXT, OUTPUT_TRUNCATED_NOTE, Stop, outputTokensFor, ZERO, addUsage, formatBudgetPair } from './common'
import type { Ctx } from './common'
import { describeTimeLimit, stepTimeLimitSec } from '@shared/step-time-limits'
import type { Fns, RunContext } from './context'

export function makeText(c: RunContext): Pick<Fns, 'planCache' | 'produceText'> {
  const { options, run, host, factory, policy, attended, usedProviders, stepScope, mcpServers, cacheHints, stableChars, sessionKeys } = c
  const askHuman: Fns['askHuman'] = (...args: Parameters<Fns['askHuman']>) => c.fns.askHuman(...args)
  const emit: Fns['emit'] = (...args: Parameters<Fns['emit']>) => c.fns.emit(...args)
  const sleep: Fns['sleep'] = (...args: Parameters<Fns['sleep']>) => c.fns.sleep(...args)
  const cancelStop: Fns['cancelStop'] = (...args: Parameters<Fns['cancelStop']>) => c.fns.cancelStop(...args)
  const checkAbort: Fns['checkAbort'] = (...args: Parameters<Fns['checkAbort']>) => c.fns.checkAbort(...args)
  const checkBudget: Fns['checkBudget'] = (...args: Parameters<Fns['checkBudget']>) => c.fns.checkBudget(...args)
  const commandGate: Fns['commandGate'] = (...args: Parameters<Fns['commandGate']>) => c.fns.commandGate(...args)
  const buildWorkspace: Fns['buildWorkspace'] = (...args: Parameters<Fns['buildWorkspace']>) => c.fns.buildWorkspace(...args)
  const selectorOf: Fns['selectorOf'] = (...args: Parameters<Fns['selectorOf']>) => c.fns.selectorOf(...args)

  const planCache = async (step: Step, stepRun: StepRun, resolved: ResolvedProvider, promptChars: number): Promise<void> => {
    cacheHints.delete(stepRun.path)
    stableChars.set(stepRun.path, promptChars)
    if (!resolved.provider.supportsPromptCache) return
    const modelKey = (r: Pick<ResolvedProvider, 'providerId' | 'model'>): string => `${r.providerId}\u0000${r.model ?? ''}`
    c.plannedSlots ??= planSlots(factory.steps)
    const later = await readsAhead(stepRun.path, modelKey(resolved), {
      slots: c.plannedSlots,
      attended,
      trustCommands: factory.trustCommands === true,
      factorySkills: factory.skills,
      modelOf: async (slot) => {
        try {
          return modelKey(await host.resolveProvider(selectorOf(slot.step, slot.escalate), factory))
        } catch {
          return undefined
        }
      }
    }).catch(() => false)
    if (!later) return
    const hasBlock = stablePrefix(step.prompt).hasBlock
    cacheHints.set(stepRun.path, hasBlock && promptChars > 0 ? { promptChars } : { system: true })
  }

  /** One model call with transient-error retries; adds usage and cost to the step and the run. */
  const produceText = async (stepRun: StepRun, resolved: ResolvedProvider, system: string, ctx: Ctx, maxDurationSec?: number): Promise<void> => {
    const maxRetries = options.maxRetries ?? 2
    const maxOutput = options.maxOutputChars ?? MAX_STEP_OUTPUT_CHARS
    let attempt = 0
    const price = priceFor(resolved.pricing, resolved.model)
    // Edits and commands only where a person can see them happen: never on scheduled or CI-started runs, unless the
    // factory opted in (ADR-0031, ADR-0022, ADR-0034).
    const projectPath = factory.context.projectPath
    const granted = resolveRunAccess({
      factory,
      providerAccess: resolved.commandAccess,
      supported: resolved.supportsCommandAccess === true,
      trigger: options.run.trigger,
      hasProject: !!projectPath
    })
    // A review reads and judges: it never edits or runs commands, whatever the run allows, so what it checks is what it was given (ADR-0115).
    // With nobody watching, only the steps that write the change (generate, refine) edit: planners, readers and classifiers stay read-only (ADR-0140).
    const unattended = isUnattendedTrigger(options.run.trigger)
    const readOnly = stepRun.kind === 'review' || (unattended && stepRun.kind !== 'generate' && stepRun.kind !== 'refine')
    const { allowEdits, commandAccess } = readOnly ? { allowEdits: false, commandAccess: undefined } : granted
    if (allowEdits && resolved.canEditProject) stepRun.cliEdits = true
    if (allowEdits && resolved.canEditProject && commandAccess) stepRun.cliCommands = commandAccess.level === 'all' ? 'all' : 'allowed'
    // An unattended step that edits in place is not asked to paste whole files as well (ADR-0140): that was most of its output. It opens
    // files in its own folder, so the pasted project is cut to the tree and the instruction files: that was most of its input.
    if (unattended && stepRun.cliEdits && stepRun.prompt) {
      const before = stepRun.prompt
      let after = withEditsInPlace(before)
      const files = after.includes('### File: ') ? await c.fns.filesBlock().catch(() => '') : ''
      const at = files ? after.indexOf(files) : -1
      if (at >= 0) after = after.slice(0, at) + filesForAgent(files) + after.slice(at + files.length)
      stepRun.prompt = after
      // The rule is the same in every call of the run, so a stable prefix that holds it stays stable, only shifted by the change in length.
      const stable = stableChars.get(stepRun.path)
      let first = 0
      while (first < before.length && before[first] === stepRun.prompt[first]) first++
      const shift = (chars: number): number => (first < chars ? Math.max(first, chars + stepRun.prompt!.length - before.length) : chars)
      if (stable !== undefined) stableChars.set(stepRun.path, shift(stable))
      const hint = cacheHints.get(stepRun.path)
      if (hint?.promptChars !== undefined) cacheHints.set(stepRun.path, { ...hint, promptChars: shift(hint.promptChars) })
    }
    // Usage is added as it arrives, so cost the provider reports while an answer streams is counted at once (ADR-0053).
    // Whether the budget is also checked then is the policy's call: without one it stays a step-boundary check (ADR-0011).
    // ACP agents may keep one session across steps (ADR-0055): shared for the run, or shared except for steps that should look fresh.
    usedProviders.add(resolved.provider)
    // The Claude CLI continues its own conversation too (ADR-0132); a conversation that grew too large is handed off to a fresh one.
    const keepsSessions = resolved.asksPermission === true || resolved.continuesSessions === true
    const sharing = keepsSessions && sharesSession(factory.sessions, stepRun.kind, stepRun.path, factory.steps)
    const scope = `${resolved.providerId}:${sessionScope(factory.sessions, stepRun.path, factory.steps)}`
    const earlier = sharing ? previousSession(run.stepRuns, { path: stepRun.path, providerId: resolved.providerId }, factory.sessions, factory.steps) : undefined
    const handoff = earlier ? tooFullToContinue(earlier.context) : undefined
    if (handoff) sessionKeys.set(scope, `${run.id}:${resolved.providerId}:${globalThis.crypto.randomUUID()}`)
    const sessionKey = sessionKeys.get(scope) ?? (factory.sessions === 'by-phase' ? `${run.id}:${scope}` : `${run.id}:${resolved.providerId}`)
    const resumeId = handoff ? undefined : earlier?.agentSessionId
    // Agents know the three built-in levels only; a level the user made says nothing to them.
    const tier = stepRun.modelSource?.tier
    const thoughtLevel = isBuiltInTier(tier) ? tier : undefined
    const sessionConfig = {
      ...(resolved.model ? { model: resolved.model } : {}),
      ...(thoughtLevel ? { thoughtLevel } : {}),
      mode: stepRun.kind
    }
    // Forgeloop's own tools and the person's answers, for agents (ADR-0056).
    let mcpScope: string | undefined
    let mcpSpec: ForgeloopMcp['server'] | undefined
    if (resolved.asksPermission && host.agentTools) {
      mcpScope = sharing ? 'run' : `${stepRun.path}:${globalThis.crypto.randomUUID()}`
      const access = { commandAccess, allowEdits }
      let entry = mcpServers.get(mcpScope)
      if (entry) entry.current = { stepRun, ctx, access }
      else {
        const current = { stepRun, ctx, access }
        const handler = createToolHandler({
          context: () => {
            const c = mcpServers.get(mcpScope as string)?.current ?? current
            return { task: run.input, factory: factory.name, step: c.stepRun.title, kind: c.stepRun.kind, previous: stepScope.get(c.stepRun.path)?.previous ?? '' }
          },
          memoryRead: async () => host.buildMemory(factory),
          memorySave: async (text) => {
            const c = mcpServers.get(mcpScope as string)?.current ?? current
            const answer = await commandGate(c.stepRun, { tool: 'forgeloop memory_save', text, toolKind: 'edit' }, c.ctx, c.access)
            if (!answer.allow) return { saved: false, reason: answer.reason ?? 'Not allowed.' }
            await host.remember(factory, c.stepRun, text)
            return { saved: true }
          },
          skills: () => {
            const c = mcpServers.get(mcpScope as string)?.current ?? current
            return (stepScope.get(c.stepRun.path)?.skills ?? []).filter((k) => k.trusted).map((k) => ({ name: k.name, description: `${k.source} skill`, text: k.text }))
          },
          ask: (question) => {
            const c = mcpServers.get(mcpScope as string)?.current ?? current
            return askHuman(c.stepRun, c.ctx, question)
          }
        })
        const mcp = await host.agentTools.start(handler).catch(() => undefined)
        if (mcp) {
          entry = { mcp, current }
          mcpServers.set(mcpScope, entry)
        }
      }
      mcpSpec = entry?.mcp.server
    }
    const images: { mimeType: string; data: string }[] = []
    if (resolved.asksPermission && factory.attachScreenshots === true && host.screenshots?.read) {
      const shots = [...run.stepRuns].reverse().find((s) => s.screenshots?.length)?.screenshots ?? []
      for (const ref of shots.slice(0, MAX_IMAGES)) {
        const png = await host.screenshots.read(run.id, ref.name).catch(() => null)
        if (png && png.length <= MAX_IMAGE_BYTES) images.push({ mimeType: 'image/png', data: toBase64(png) })
      }
    }
    const files = resolved.asksPermission ? buildWorkspace(stepRun, ctx, projectPath, { commandAccess, allowEdits }) : { workspace: undefined, finish: async (_ok: boolean) => undefined }
    const watchBudget = policy?.budget.midStream === true || policy?.budget.perStepUsd !== undefined
    const stepStartCost = stepRun.usage?.costUsd
    let anyReported = false
    let contextWarned = false
    const addLive = (delta: Partial<Usage>): void => {
      const tokens: Usage = {
        inputTokens: delta.inputTokens ?? 0,
        outputTokens: delta.outputTokens ?? 0,
        ...(delta.cacheReadTokens ? { cacheReadTokens: delta.cacheReadTokens } : {}),
        ...(delta.cacheWriteTokens ? { cacheWriteTokens: delta.cacheWriteTokens } : {}),
        ...(delta.turns ? { turns: delta.turns } : {}),
        ...(delta.cacheWrite5mTokens ? { cacheWrite5mTokens: delta.cacheWrite5mTokens } : {}),
        ...(delta.cacheWrite1hTokens ? { cacheWrite1hTokens: delta.cacheWrite1hTokens } : {}),
        ...(delta.durationMs !== undefined ? { durationMs: delta.durationMs } : {}),
        ...(delta.apiDurationMs !== undefined ? { apiDurationMs: delta.apiDurationMs } : {}),
        ...(delta.firstCacheReadTokens !== undefined ? { firstCacheReadTokens: delta.firstCacheReadTokens } : {})
      }
      const cost = delta.costUsd ?? costOf(tokens, price)
      const priced: Usage = cost === undefined ? tokens : { ...tokens, costUsd: cost }
      stepRun.usage = addUsage(stepRun.usage ?? ZERO, priced)
      run.usage = addUsage(run.usage, priced)
    }
    const liveBudget = (): Stop | undefined => {
      try {
        if (policy?.budget.perStepUsd !== undefined) {
          const spent = (stepRun.usage?.costUsd ?? 0) - (stepStartCost ?? 0)
          if (spent > policy.budget.perStepUsd) {
            const [s, m] = formatBudgetPair(spent, policy.budget.perStepUsd)
            throw new Stop('failed', `Budget exceeded: ${s} of ${m} for this step`)
          }
        }
        checkBudget()
        return undefined
      } catch (error) {
        if (error instanceof Stop) return error
        throw error
      }
    }
    // The wall-clock limit of one call (ADR-0125). The clock stops while a person is asked something and goes on when they answer.
    // A policy that only warns about cost and time (the Autopilot edition) sets no default limit: its run notices say how long it has been, and a step's own `maxDurationSec` still wins.
    const limitSec = stepTimeLimitSec(stepRun.kind, maxDurationSec, !attended && policy?.budget.onExceed !== 'warn')
    const timeout = (): Stop => new Stop('failed', `Timed out: this ${stepRun.kind} step ran for more than ${describeTimeLimit(limitSec as number)} without finishing, so it was stopped.`)
    for (;;) {
      checkAbort(ctx)
      stepRun.output = ''
      let truncated = false
      // The provider is told to stop through its own signal, so a budget stop reaches it without looking like a user's cancel.
      const call = new AbortController()
      const relay = (): void => call.abort()
      ctx.signal.addEventListener('abort', relay, { once: true })
      if (ctx.signal.aborted) call.abort()
      let stopped: Stop | undefined
      let timedOut = false
      let left = (limitSec ?? 0) * 1000
      let armedAt = 0
      let waiting = 0
      let timer: ReturnType<typeof setTimeout> | undefined
      const arm = (): void => {
        if (left <= 0 || timedOut || waiting > 0) return
        armedAt = Date.now()
        timer = setTimeout(() => {
          timedOut = true
          call.abort()
        }, left)
      }
      const pause = (): void => {
        waiting++
        if (timer === undefined) return
        clearTimeout(timer)
        timer = undefined
        left = Math.max(1, left - (Date.now() - armedAt))
      }
      const resume = (): void => {
        waiting = Math.max(0, waiting - 1)
        arm()
      }
      /** Asks a person something with the clock stopped. */
      const whileAsking = async <T>(ask: () => Promise<T>): Promise<T> => {
        pause()
        try {
          return await ask()
        } finally {
          resume()
        }
      }
      arm()
      try {
        for await (const chunk of resolved.provider.generate({
          system: system || undefined,
          prompt: stepRun.prompt as string,
          model: resolved.model,
          ...(stepRun.effort ? { effort: stepRun.effort } : {}),
          ...(stepRun.maxTurns ? { maxTurns: stepRun.maxTurns } : {}),
          maxOutputTokens: outputTokensFor(stepRun.kind),
          ...(cacheHints.get(stepRun.path) ? { cache: cacheHints.get(stepRun.path) } : {}),
          ...(stableChars.get(stepRun.path) ? { stablePromptChars: stableChars.get(stepRun.path) } : {}),
          cwd: projectPath,
          allowEdits,
          ...(unattended ? { unattended: true } : {}),
          ...(options.run.trigger === 'autopilot' ? { disableAdvisor: true } : {}),
          ...(stepRun.kind === 'review' ? { proposeFiles: false } : {}),
          ...(files.workspace ? { workspace: files.workspace } : {}),
          ...(mcpSpec ? { mcpServers: [mcpSpec] } : {}),
          ...(images.length ? { images } : {}),
          ...(resolved.asksPermission ? { onElicit: async (q: { message: string; field: string }) => whileAsking(() => askHuman(stepRun, ctx, q.message)) } : {}),
          ...(resolved.asksPermission ? { session: { ...(sharing ? { key: sessionKey } : {}), ...(resumeId ? { resume: resumeId } : {}), config: sessionConfig } } : {}),
          ...(!resolved.asksPermission && resolved.continuesSessions && sharing ? { session: { key: sessionKey, ...(resumeId ? { resume: resumeId } : {}) } } : {}),
          ...(commandAccess || resolved.asksPermission
            ? { ...(commandAccess ? { commandAccess } : {}), onPermission: (ask: PermissionAsk) => whileAsking(() => commandGate(stepRun, ask, ctx, { commandAccess, allowEdits })) }
            : {}),
          signal: call.signal
        })) {
          if (chunk.type === 'text') {
            if (truncated) continue
            const room = maxOutput - stepRun.output.length
            const text = chunk.text.length <= room ? chunk.text : chunk.text.slice(0, Math.max(room, 0)) + OUTPUT_TRUNCATED_NOTE
            truncated = chunk.text.length > room
            stepRun.output += text
            await emit({ type: 'step.delta', path: stepRun.path, text })
          } else if (chunk.type === 'usage') {
            anyReported = true
            addLive(chunk.usage)
            if (watchBudget) {
              stopped = liveBudget()
              if (stopped) {
                call.abort()
                break
              }
            }
          } else if (chunk.type === 'session') {
            stepRun.agentSessionId = chunk.sessionId
            const notes = [...chunk.notes]
            if (chunk.how !== 'new') notes.unshift(chunk.how === 'resume' ? 'Continued the agent\'s earlier session.' : 'Loaded the agent\'s earlier session.')
            if (handoff) notes.push(handoff)
            if (notes.length) stepRun.agentNotes = notes
          } else if (chunk.type === 'plan') {
            stepRun.plan = chunk.entries
            await emit({ type: 'step.plan', path: stepRun.path, entries: chunk.entries })
          } else if (chunk.type === 'context') {
            stepRun.context = { used: chunk.used, size: chunk.size, ...(chunk.compactWindow ? { compactWindow: chunk.compactWindow } : {}) }
            if (chunk.size > 0 && chunk.used / chunk.size >= CONTEXT_WARNING && !contextWarned) {
              contextWarned = true
              stepRun.agentNotes = [...(stepRun.agentNotes ?? []), `The agent's context is ${Math.round((chunk.used / chunk.size) * 100)}% full: it may start forgetting earlier work.`]
            }
          } else if (chunk.type === 'thought') {
            await emit({ type: 'step.thought', path: stepRun.path, text: chunk.text.slice(0, MAX_EVENT_TEXT) })
          } else if (chunk.type === 'quota') {
            host.quota?.observe(resolved.providerId, chunk.windows)
          } else if (chunk.type === 'compacted') {
            // The CLI summarised the conversation to keep going (ADR-0133): the step says so, since earlier detail may be gone.
            stepRun.compactions = (stepRun.compactions ?? 0) + 1
            const at = chunk.preTokens ? ` at ${Math.round(chunk.preTokens / 1000)}k tokens` : ''
            stepRun.agentNotes = [...(stepRun.agentNotes ?? []), `The CLI compacted the conversation${at}${chunk.trigger === 'manual' ? ' on request' : ''}: details from earlier turns may be summarised.`].slice(-20)
          } else {
            const calls = (stepRun.toolCalls ??= [])
            const at = calls.findIndex((c) => c.id === chunk.call.id)
            if (at >= 0) calls[at] = chunk.call
            else if (calls.length < MAX_TOOL_CALLS) calls.push(chunk.call)
            await emit({ type: 'step.tool', path: stepRun.path, call: chunk.call })
          }
        }
        await files.finish(!stopped && !timedOut)
        if (stopped) throw stopped
        if (timedOut && !ctx.signal.aborted) throw timeout()
        if (!anyReported) {
          anyReported = true
          addLive({ inputTokens: estimateTokens(stepRun.prompt ?? ''), outputTokens: estimateTokens(stepRun.output) })
        }
        break
      } catch (error) {
        await files.finish(false).catch(() => undefined)
        if (error instanceof Stop) throw error
        if (timedOut && !ctx.signal.aborted) throw timeout()
        if (ctx.signal.aborted || isAbort(error)) throw cancelStop(ctx)
        const retryable = error instanceof AppError && error.retryable && stepRun.output === ''
        if (retryable && attempt < maxRetries) {
          attempt++
          await sleep((options.retryDelayMs ?? 1500) * attempt, ctx.signal)
          continue
        }
        throw new Stop('failed', errorMessage(error))
      } finally {
        if (timer !== undefined) clearTimeout(timer)
        ctx.signal.removeEventListener('abort', relay)
      }
    }
  }

  return { planCache, produceText }
}
