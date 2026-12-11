import type { Factory, ModelStrategy, ProviderView, Settings, Step } from '@shared/domain'
import { isCommandProvider, isProviderAdded, modelLevels } from '@shared/domain-helpers'
import { withPresetModels } from '@shared/model-presets'
import { providerBlockers, type ProviderBlocker } from '@shared/provider-usage'
import type { ModelLevel } from '@shared/domain-helpers'
import { plannedProviders } from '@shared/spend'
import { SETUP_TABS, type FactoryTab, type SetupTab } from './router'

/** The order a factory is walked through. Schedule is outside the flow. */
const FLOW: readonly FactoryTab[] = SETUP_TABS

/** What the "Next" and "Back" buttons of a tab lead to. Nothing is ever required: every tab stays one click away. */
export function neighbours(tab: FactoryTab): { previous?: FactoryTab; next?: FactoryTab } {
  const i = FLOW.indexOf(tab)
  if (i < 0) return {}
  const previous = FLOW[i - 1]
  const next = FLOW[i + 1]
  return { ...(previous ? { previous } : {}), ...(next ? { next } : {}) }
}

/** The providers a run of this factory would call that cannot run work, and why. */
export interface ProviderProblems {
  /** Providers the steps resolve to (factory, app default, a tier row or a step) that are off, keyless or without a command. */
  notReady: { id: string; name: string; reason: string; factoryDefault: boolean }[]
  /** A step has no provider at any layer and no provider is ready to take it. */
  noneReady: boolean
}

/**
 * Which providers stand in the way of a run, worked out with the same resolver the engine uses (`plannedProviders`). A
 * disabled app default is skipped by the resolver in favour of the first ready provider, so it is not a problem; a
 * provider the factory, a tier row or a step names is used as named, so it is.
 */
export function providerProblems(
  factory: Pick<Factory, 'steps' | 'providerId' | 'model' | 'modelStrategy'> & Partial<Pick<Factory, 'tierModels' | 'modelPreset'>>,
  providers: readonly ProviderView[],
  settings: Pick<Settings, 'defaultProviderId' | 'providerTierModels'> & Partial<Pick<Settings, 'savedPresets' | 'builtInPresetModels' | 'modelLevels'>> | null | undefined,
  isUsable: (provider: ProviderView) => boolean
): ProviderProblems {
  const planned = plannedProviders({
    // The providers the preset names count too: a run uses the preset's models (ADR-0059, ADR-0060).
    factory: withPresetModels(factory, settings?.savedPresets, settings?.builtInPresetModels),
    levels: modelLevels(settings?.modelLevels),
    providers,
    ...(settings?.defaultProviderId ? { defaultProviderId: settings.defaultProviderId } : {}),
    ...(settings?.providerTierModels ? { providerTierModels: settings.providerTierModels } : {})
  })
  const notReady = planned.providerIds.flatMap((id) => {
    const provider = providers.find((p) => p.id === id)
    const factoryDefault = factory.providerId === id
    if (!provider) return [{ id, name: id, reason: 'removed', factoryDefault }]
    if (isUsable(provider)) return []
    const reason = !provider.enabled ? 'disabled' : isCommandProvider(provider) ? 'no command set' : 'no API key stored'
    return [{ id, name: provider.name, reason, factoryDefault }]
  })
  const noneReady = planned.auto && !providers.some((p) => isProviderAdded(p) && isUsable(p))
  return { notReady, noneReady }
}

type ProviderSettings = Pick<Settings, 'defaultProviderId' | 'providerTierModels'> & Partial<Pick<Settings, 'savedPresets' | 'builtInPresetModels' | 'modelLevels'>>

/**
 * The providers a run of this factory would call that are deleted or switched off, its preset's models included: an attended
 * run waits until another provider is chosen for each of them (the engine would fail the step, or skip a preset's row and
 * quietly use another provider).
 */
export function runBlockers(
  factory: Pick<Factory, 'steps' | 'providerId' | 'model' | 'modelStrategy'> & Partial<Pick<Factory, 'tierModels' | 'modelPreset'>>,
  providers: readonly ProviderView[],
  settings: ProviderSettings | null | undefined
): ProviderBlocker[] {
  return providerBlockers(withPresetModels(factory, settings?.savedPresets, settings?.builtInPresetModels), providers, {
    levels: modelLevels(settings?.modelLevels),
    defaultProviderId: settings?.defaultProviderId,
    providerTierModels: settings?.providerTierModels
  })
}

/** One sentence per blocker, saying what names the provider and where to choose another. */
export function describeBlocker(blocker: ProviderBlocker, providers: readonly Pick<ProviderView, 'id' | 'name'>[], levels: readonly ModelLevel[]): string {
  const name = providers.find((p) => p.id === blocker.providerId)?.name ?? blocker.providerId
  const state = blocker.reason === 'removed' ? 'was deleted' : 'is switched off'
  if (blocker.where === 'level') {
    const level = levels.find((l) => l.id === blocker.tier)?.label ?? blocker.tier ?? 'a level'
    return `The preset uses ${name} for “${level}”, but ${name} ${state}. Choose another provider for that level in Settings → Models.`
  }
  if (blocker.where === 'factory') return `This factory’s provider, ${name}, ${state}. Choose another one under Default provider.`
  return `A step names ${name}, which ${state}. Choose another provider for it in the Steps tab.`
}

/** What a factory still lacks before it can run. Some of it is only a warning: the Run button never lies about why it waits. */
export interface Readiness {
  ready: boolean
  /** Short reasons the factory cannot run yet, in the order to fix them. */
  missing: string[]
}

export function readiness(factory: Pick<Factory, 'task' | 'steps'>, providerUsable: boolean, providerGone = false): Readiness {
  const missing: string[] = []
  if (!factory.task?.trim()) missing.push('Write the task')
  if (!factory.steps.some((s) => !s.disabled)) missing.push('Add a step')
  if (providerGone) missing.push('Choose another provider')
  else if (!providerUsable) missing.push('Set up a provider')
  return { ready: missing.length === 0, missing }
}

/**
 * Tabs worth a look because they are done: a mark of progress, never a gate. Only the parts a factory cannot do without
 * count; skills, the model choice and the settings are optional and carry no mark.
 */
export function doneTabs(factory: Pick<Factory, 'steps' | 'task'>): ReadonlySet<SetupTab> {
  const done = new Set<SetupTab>()
  if (factory.task?.trim()) done.add('task')
  if (factory.steps.length > 0) done.add('steps')
  return done
}

/** The parts of a proposed setup the user chose to take. Anything left out is not touched. */
export interface SetupChange {
  modelStrategy?: ModelStrategy
  steps?: { steps: Step[]; mode: 'append' | 'replace' }
  skills?: string[]
}

/**
 * A condition only works when its source ran earlier. After the user unticks steps, or the proposed ones land after others, a
 * `when` that points at a step that is not before it (or `previous` on the very first step) is dropped instead of skipping forever.
 */
function pruneConditions(before: readonly Step[], added: readonly Step[]): Step[] {
  const seen = new Set<string>()
  const collect = (steps: readonly Step[]): void => {
    for (const s of steps) {
      seen.add(s.id)
      if (s.steps) collect(s.steps)
    }
  }
  collect(before)
  let count = before.length
  return added.map((step) => {
    const { when, ...rest } = step
    const ok = !when || (when.source === 'previous' ? count > 0 : seen.has(when.source))
    seen.add(step.id)
    count++
    return ok ? step : rest
  })
}

/** Applies the chosen parts of a proposed setup to a factory; pure, so the Task tab and the Steps tab share it. */
export function applySetupChange<F extends Factory>(f: F, change: SetupChange): F {
  const replace = change.steps?.mode === 'replace'
  const steps = change.steps ? pruneConditions(replace ? [] : f.steps, change.steps.steps) : undefined
  return {
    ...f,
    ...(change.modelStrategy ? { modelStrategy: change.modelStrategy } : {}),
    ...(change.skills ? { skills: change.skills } : {}),
    ...(steps ? { steps: replace ? steps : [...f.steps, ...steps] } : {})
  }
}

/** One AI-written edit of a flow: steps added after a position, or one top-level step replaced. */
export type StepEdit = { kind: 'insert'; after: number | null; steps: Step[] } | { kind: 'change'; index: number; step: Step }

/**
 * Applies an edit to the top-level steps; pure. An insert lands right after `after` (null: first); a change keeps the replaced
 * step's id, so conditions of later steps that point at it still work, and stays skipped if it was skipped. A condition on a step
 * that does not come before it is dropped, as for a proposed setup.
 */
export function applyStepEdit<F extends Factory>(f: F, edit: StepEdit): F {
  if (edit.kind === 'insert') {
    const at = edit.after === null ? 0 : Math.min(edit.after + 1, f.steps.length)
    const before = f.steps.slice(0, at)
    return { ...f, steps: [...before, ...pruneConditions(before, edit.steps), ...f.steps.slice(at)] }
  }
  const old = f.steps[edit.index]
  if (!old) return f
  const [next] = pruneConditions(f.steps.slice(0, edit.index), [{ ...edit.step, id: old.id, ...(old.disabled ? { disabled: true } : {}) }])
  return { ...f, steps: f.steps.map((s, i) => (i === edit.index && next ? next : s)) }
}

/** A name for a factory from its task when the model gave none: the first line, cut at a word. */
export function nameFromTask(task: string): string {
  let line = (task.split('\n').find((l) => l.trim() !== '') ?? '').trim()
  while (line !== '' && '.!?:;,'.includes(line.slice(-1))) line = line.slice(0, -1)
  if (line.length <= 60) return line || 'New factory'
  const cut = line.slice(0, 60)
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 20)).trim()
}
