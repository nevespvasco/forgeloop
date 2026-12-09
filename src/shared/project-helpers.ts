/**
 * Zod-free helpers for saved projects (ADR-0043, simplified by ADR-0046).
 *
 * Every factory belongs to one project and uses the project's folder, file settings and workspace, live. A factory never
 * keeps settings of its own for those: they are edited on the project. Nothing here ever writes to a project.
 */
import type { ContextConfig, Factory, Project, Step, WorkspaceConfig } from './domain'

type ProjectShape = Pick<Project, 'path' | 'context' | 'workspace'>

/** What the factory schema fills in for a context nobody chose: the inherited fields are reset to this when a factory is stored. */
const CONTEXT_FALLBACK: Pick<ContextConfig, 'include' | 'exclude' | 'maxBytes' | 'includeTree'> = {
  include: [],
  exclude: [],
  maxBytes: 60_000,
  includeTree: true
}

/**
 * The factory a run, the scheduler and the UI should see: the project's folder and settings. A factory without a project,
 * or whose project is gone, is returned as it is.
 */
export function resolveFactory<F extends Factory>(factory: F, project: ProjectShape | null | undefined): F {
  if (!factory.projectId || !project) return factory
  const { workspace: _own, ...rest } = factory
  const context: ContextConfig = {
    ...factory.context,
    projectPath: project.path,
    include: project.context.include ?? CONTEXT_FALLBACK.include,
    exclude: project.context.exclude ?? CONTEXT_FALLBACK.exclude,
    maxBytes: project.context.maxBytes ?? CONTEXT_FALLBACK.maxBytes,
    includeTree: project.context.includeTree ?? CONTEXT_FALLBACK.includeTree
  }
  if (project.context.disabledDefaults) context.disabledDefaults = project.context.disabledDefaults
  else delete context.disabledDefaults
  const next = { ...rest, context } as F
  const workspace: WorkspaceConfig | undefined = project.workspace
  return workspace ? { ...next, workspace } : next
}

/** What to store for a factory in a project: nothing the project owns (folder, files, workspace). */
export function toStoredFactory<F extends Factory>(factory: F): F {
  if (!factory.projectId) return factory
  const { workspace: _w, ...rest } = factory
  const context: ContextConfig = { ...factory.context, ...CONTEXT_FALLBACK }
  delete context.projectPath
  delete context.disabledDefaults
  return { ...rest, context } as F
}

/** Templates ordered for a project: the ones it lists first (in its own order), then the rest as they came. */
export function projectTemplatesFirst<T extends { id: string }>(templates: readonly T[], project: Pick<Project, 'templateIds'> | null | undefined): T[] {
  if (!project || project.templateIds.length === 0) return [...templates]
  const rank = new Map(project.templateIds.map((id, i) => [id, i]))
  const linked = templates.filter((t) => rank.has(t.id)).sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
  return [...linked, ...templates.filter((t) => !rank.has(t.id))]
}

/** Projects that list a template, for the template's details. */
export const projectsForTemplate = <P extends Pick<Project, 'templateIds'>>(projects: readonly P[], templateId: string): P[] =>
  projects.filter((p) => p.templateIds.includes(templateId))

/**
 * Resume: the frozen snapshot of a run's factory with the model choices as they are now (ADR-0074). Only how models are picked
 * is taken from `current` (provider, model, strategy, preset, tier table, and each step's provider, model and tier); the
 * steps, prompts and everything else stay as the run had them, so finished steps still line up with their seeds. A step the
 * current factory no longer has keeps the snapshot's choice.
 */
export function withCurrentModelChoice<F extends Factory>(snapshot: F, current: Factory | null | undefined): F {
  if (!current) return snapshot
  const pick = <K extends string>(from: object, keys: readonly K[]): Partial<Record<K, unknown>> => {
    const out: Partial<Record<K, unknown>> = {}
    for (const key of keys) out[key] = (from as Record<string, unknown>)[key]
    return out
  }
  const FACTORY_KEYS = ['providerId', 'model', 'modelStrategy', 'modelPreset', 'tierModels'] as const
  const STEP_KEYS = ['providerId', 'model', 'tier'] as const
  const byId = new Map<string, Step>()
  const index = (steps: readonly Step[] | undefined): void => {
    for (const step of steps ?? []) {
      byId.set(step.id, step)
      index(step.steps)
    }
  }
  index(current.steps)
  const overlay = (steps: Step[]): Step[] =>
    steps.map((step) => {
      const now = byId.get(step.id)
      const merged = { ...step, ...(now ? pick(now, STEP_KEYS) : {}) } as Step
      for (const key of STEP_KEYS) if (merged[key] === undefined) delete merged[key]
      if (step.steps) merged.steps = overlay(step.steps)
      return merged
    })
  const next = { ...snapshot, ...pick(current, FACTORY_KEYS), steps: overlay(snapshot.steps) } as F
  for (const key of FACTORY_KEYS) if (next[key] === undefined) delete next[key]
  return next
}
