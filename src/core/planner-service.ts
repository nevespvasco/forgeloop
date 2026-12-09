import type { BreakdownRequest, EditStepsRequest, ProposeSetupRequest, RefinePromptRequest, TierSuggestionRequest } from '@shared/api'
import { FactorySchema, newId, type Factory } from '@shared/domain'
import { AppError } from './errors'
import { buildProjectContext } from './context/project-context'
import type { TypesafeAssist } from './integrations/service'
import { EditStepsRequestSchema, editStepsFromRequest, ProposeSetupRequestSchema, RefinePromptRequestSchema, TierSuggestionRequestSchema, refinePassage, breakdownGoal, proposeSetupFromTask, suggestSkillsJudged, suggestStepTiers, suggestStepTiersJudged } from './planner'
import type { ProviderRegistry } from './providers/registry'
import type { createSkillService } from './skills/service'
import type { SettingsStore } from './store/stores'

export interface PlannerServiceDeps {
  registry: Pick<ProviderRegistry, 'resolve'>
  settings: Pick<SettingsStore, 'get'>
  skills: Pick<ReturnType<typeof createSkillService>, 'list'>
  /** TypeSafe's judgments for the planner, behind its own switch (ADR-0067). */
  assist: Pick<TypesafeAssist, 'available' | 'score' | 'noulMany'>
  /** How long one planner call may take before it is cancelled. Default two minutes. */
  timeoutMs?: number
}

export interface PlannerService {
  breakdown(request: BreakdownRequest): ReturnType<typeof breakdownGoal>
  proposeSetup(input: ProposeSetupRequest): ReturnType<typeof proposeSetupFromTask>
  editSteps(input: EditStepsRequest): ReturnType<typeof editStepsFromRequest>
  suggestTiers(input: TierSuggestionRequest): ReturnType<typeof suggestStepTiers>
  refinePrompt(input: RefinePromptRequest): Promise<{ text: string }>
}

const PLANNER_TIMEOUT_MS = 120_000
const MAX_GOAL_CHARS = 20_000
const MAX_REFINE_PASSAGE = 8_000
/** Bytes of project overview a planner call may carry. */
const OVERVIEW_BYTES = 8000

/**
 * The AI planner: breaking a goal into steps, proposing a setup for a task, rating steps by difficulty. A request is
 * only a task or a goal sent as data; nothing it answers is run (the UI applies what the user ticks). Every call has
 * the same timeout and, when it wants a project overview, the same capped one.
 */
export function createPlannerService(deps: PlannerServiceDeps): PlannerService {
  const { registry, settings, skills, assist } = deps
  const timeoutMs = deps.timeoutMs ?? PLANNER_TIMEOUT_MS

  /** The planner has no factory of its own: a blank one lets the registry pick the default provider and model. */
  const shell = (): Factory => FactorySchema.parse({ id: newId('fac'), name: 'planner', createdAt: Date.now(), updatedAt: Date.now() })

  const resolve = (request: { providerId?: string; model?: string }) => registry.resolve({ providerId: request.providerId, model: request.model }, shell())

  const overviewOf = async (projectPath: string | undefined): Promise<string> =>
    projectPath
      ? (await buildProjectContext(projectPath, { include: [], exclude: [], maxBytes: OVERVIEW_BYTES, includeTree: true }, (await settings.get()).contextIgnore)).text
      : ''

  /** Runs `fn` with a signal that is aborted after the planner's timeout. */
  const withTimeout = async <T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      return await fn(controller.signal)
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async refinePrompt(input) {
      const parsed = RefinePromptRequestSchema.safeParse(input)
      if (!parsed.success) throw new AppError(`Select a passage to work on (up to ${MAX_REFINE_PASSAGE.toLocaleString('en-US')} characters).`, 'invalid')
      const resolved = await resolve(parsed.data)
      return { text: await withTimeout((signal) => refinePassage(resolved.provider, parsed.data, resolved.model, signal)) }
    },

    async breakdown(request) {
      if (!request.goal.trim()) throw new AppError('Describe the goal first.', 'invalid')
      // The same limit as proposing a setup: a goal is sent to the model whole, so it must not be unbounded.
      if (request.goal.length > MAX_GOAL_CHARS) throw new AppError(`The goal is too long (over ${MAX_GOAL_CHARS.toLocaleString('en-US')} characters). Shorten it.`, 'invalid')
      const resolved = await resolve(request)
      const overview = await overviewOf(request.projectPath)
      return withTimeout((signal) => breakdownGoal(resolved.provider, request.goal, resolved.model, overview, signal))
    },

    async proposeSetup(input) {
      const parsed = ProposeSetupRequestSchema.safeParse(input)
      if (!parsed.success) throw new AppError('Write the task first: it has to be text of a reasonable length.', 'invalid')
      const request = parsed.data
      const resolved = await resolve(request)
      const overview = await overviewOf(request.projectPath)
      // Only the names of skills that could be used are offered to the model: never their text, never the user's own unless allowed.
      const listing = await skills.list({ projectPath: request.projectPath, allowUserSkills: false }).catch(() => undefined)
      return withTimeout(async (signal) => {
        const names = listing?.skills.map((s) => s.name) ?? []
        const proposal = await proposeSetupFromTask(resolved.provider, request.task, resolved.model, overview, names, signal)
        // With TypeSafe on for the planner, its yes/no judgments choose the skills; any failure keeps the model's list (ADR-0067).
        if (await assist.available()) {
          try {
            return { ...proposal, skills: await suggestSkillsJudged(assist, request.task, names, signal) }
          } catch {
            return proposal
          }
        }
        return proposal
      })
    },

    async editSteps(input) {
      const parsed = EditStepsRequestSchema.safeParse(input)
      if (!parsed.success) throw new AppError('Say what you want changed, in text of a reasonable length, and pick a place that exists in the flow.', 'invalid')
      const request = parsed.data
      const resolved = await resolve(request)
      const overview = await overviewOf(request.projectPath)
      const listing = await skills.list({ projectPath: request.projectPath, allowUserSkills: false }).catch(() => undefined)
      // The ids stay in the app: the model only sees positions (s1, s2, …); a condition it writes is mapped back to the real id.
      return withTimeout((signal) => editStepsFromRequest(resolved.provider, request, request.steps.map((s) => s.id), resolved.model, overview, listing?.skills.map((s) => s.name) ?? [], signal))
    },

    async suggestTiers(input) {
      const parsed = TierSuggestionRequestSchema.safeParse(input)
      if (!parsed.success) throw new AppError('Those steps cannot be rated: the request is not valid.', 'invalid')
      const request = parsed.data
      const resolved = await resolve(request)
      return withTimeout(async (signal) => {
        // With TypeSafe on for the planner, each step is rated with a Score; steps it cannot rate, or any failure, use the model.
        if (await assist.available()) {
          try {
            const judged = await suggestStepTiersJudged(assist, request, signal)
            const rated = new Set(judged.map((j) => j.id))
            const rest = request.steps.filter((s) => !rated.has(s.id))
            if (rest.length === 0) return judged
            const more = await suggestStepTiers(resolved.provider, { ...request, steps: rest }, resolved.model, signal).catch(() => [])
            return [...judged, ...more]
          } catch {
            /* fall back to the model below */
          }
        }
        return await suggestStepTiers(resolved.provider, request, resolved.model, signal)
      })
    }
  }
}
