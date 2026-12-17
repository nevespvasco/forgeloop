/**
 * Following a template's versions (ADR-0149). Zod-free and shared, so the core and the preview offer and apply the same update.
 *
 * A factory remembers the version of the template it was made from. When the template moves on, the factory may take its new steps
 * and model choices, on a press only. Applying never touches what a person decides for this factory or machine (command access, the
 * autonomy policy, the budget, the schedule, the project, the workspace, the files the model sees, roles or scorers), except that
 * command trust is switched off when the update brings a command or device step whose text is new here.
 */
import type { Factory, FactoryTemplate, Step } from './domain'
import { scrubStepProviders, stripAfterOpenAutoFix } from './factory-portability'
import { stripLocalLevels } from './model-presets'
import { MAX_ROLES } from './roles-helpers'

export interface TemplateUpdate {
  templateId: string
  templateName: string
  from: number
  to: number
  /** Step titles only in the template's new version. */
  added: string[]
  /** Step titles the factory has and the new version does not. */
  removed: string[]
  /** Step titles in both whose kind, instructions, review or condition differ. */
  changed: string[]
  /** The model strategy or preset differs. */
  models: boolean
  /**
   * A command or device step is new or runs different text. Applying then switches command trust off, as an import does
   * (ADR-0010): text nobody on this machine has read never runs without asking.
   */
  commands: boolean
}

/** The template a factory follows: the user's copy that replaces a shipped one wins, then a template with that id. */
export function templateFor(templateId: string | undefined, templates: readonly FactoryTemplate[]): FactoryTemplate | undefined {
  if (!templateId) return undefined
  return templates.find((t) => t.replaces === templateId) ?? templates.find((t) => t.id === templateId)
}

const flat = (steps: readonly Step[]): Step[] => steps.flatMap((s) => [s, ...(s.steps ? flat(s.steps) : [])])
const ASKS = new Set<Step['kind']>(['command', 'device'])
const runText = (s: Step): string => JSON.stringify([s.kind, s.command ?? null, s.device ?? null, s.target ?? null])
/** Whether `next` holds a command or device step that `before` does not have with exactly the same text. */
export function bringsNewCommands(before: readonly Step[], next: readonly Step[]): boolean {
  const known = new Set(flat(before).filter((s) => ASKS.has(s.kind)).map(runText))
  return flat(next).some((s) => ASKS.has(s.kind) && !known.has(runText(s)))
}
const shape = (s: Step): string => JSON.stringify([s.kind, s.prompt, s.system, s.gate, s.when ?? null, s.command ?? null, s.routes ?? null, s.gateWhen ?? null, s.gateChoices ?? null])

/** What a newer version of the template would change in the factory, or undefined when the factory is up to date. */
export function templateUpdateFor(factory: Pick<Factory, 'templateId' | 'templateVersion' | 'steps' | 'modelStrategy' | 'modelPreset'>, templates: readonly FactoryTemplate[]): TemplateUpdate | undefined {
  const template = templateFor(factory.templateId, templates)
  if (!template) return undefined
  const from = factory.templateVersion ?? 1
  const to = template.version ?? 1
  if (to <= from) return undefined
  const mine = new Map(flat(factory.steps).map((s) => [s.title, s]))
  const theirs = new Map(flat(template.steps).map((s) => [s.title, s]))
  return {
    templateId: factory.templateId as string,
    templateName: template.name,
    from,
    to,
    added: [...theirs.keys()].filter((t) => !mine.has(t)),
    removed: [...mine.keys()].filter((t) => !theirs.has(t)),
    changed: [...theirs.entries()].filter(([t, s]) => mine.has(t) && shape(mine.get(t) as Step) !== shape(s)).map(([t]) => t),
    models: (template.modelStrategy ?? null) !== (factory.modelStrategy ?? null) || (template.modelPreset ?? null) !== (factory.modelPreset ?? null),
    commands: bringsNewCommands(factory.steps, template.steps)
  }
}

function missingRoles(factory: Factory, template: FactoryTemplate, known: ReadonlySet<string> | undefined): NonNullable<Factory['roles']> {
  const have = new Set((factory.roles ?? []).map((r) => r.id))
  return scrubStepProviders(stripLocalLevels(structuredClone((template.roles ?? []).filter((r) => !have.has(r.id)))), known)
}

/**
 * The factory with the template's current steps and model choices, at the template's version. Providers this machine does not have
 * are cleared, levels only another machine has go back to "Auto", and a pull request never fixes checks by itself, as on import.
 */
export function applyTemplateUpdate(factory: Factory, template: FactoryTemplate, known?: ReadonlySet<string>, now = Date.now()): Factory {
  const knownTiers = template.tierModels && known
    ? Object.fromEntries(Object.entries(template.tierModels).filter(([, c]) => !c?.providerId || known.has(c.providerId)))
    : template.tierModels
  return {
    ...factory,
    steps: stripAfterOpenAutoFix(scrubStepProviders(stripLocalLevels(structuredClone(template.steps)), known)),
    inputHint: template.inputHint,
    ...(template.skills ? { skills: [...template.skills] } : {}),
    ...(template.modelStrategy ? { modelStrategy: template.modelStrategy } : {}),
    ...(template.modelPreset ? { modelPreset: template.modelPreset } : {}),
    ...(knownTiers && Object.keys(knownTiers).length ? { tierModels: knownTiers } : {}),
    // The factory's own roles stay as they are; a role the new steps take and the factory lacks comes with them (ADR-0146).
    ...(missingRoles(factory, template, known).length ? { roles: [...(factory.roles ?? []), ...missingRoles(factory, template, known)].slice(0, MAX_ROLES) } : {}),
    // New command text has not been read here: trust goes back to asking, as on import (ADR-0010). Trust is never switched on.
    ...(bringsNewCommands(factory.steps, template.steps) ? { trustCommands: false } : {}),
    templateVersion: template.version ?? 1,
    updatedAt: now
  }
}
