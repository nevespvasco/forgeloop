import type { Factory, FactoryTemplate } from '@shared/domain'

/**
 * A template as a factory-shaped draft, so the factory tabs (steps, models, skills) can edit it. It is never stored as
 * a factory: only `templates.saveFromShape` receives it, and core drops the project folder, task, trust, schedule and budget
 * whatever the draft holds (ADR-0045).
 */
export function templateToDraft(template: FactoryTemplate): Factory {
  return {
    id: template.id,
    name: template.name,
    description: template.description,
    context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true, ...template.context },
    inputHint: template.inputHint,
    steps: structuredClone(template.steps),
    ...(template.roles?.length ? { roles: structuredClone(template.roles) } : {}),
    ...(template.skills ? { skills: [...template.skills] } : {}),
    ...(template.modelStrategy ? { modelStrategy: template.modelStrategy } : {}),
    ...(template.modelPreset ? { modelPreset: template.modelPreset } : {}),
    ...(template.tierModels ? { tierModels: structuredClone(template.tierModels) } : {}),
    createdAt: 0,
    updatedAt: 0,
    pinned: false
  }
}

/**
 * Whether only the card of one of your templates changed (name, description, category). Those are saved apart: they are not a new version
 * of the steps, so factories made from it are not told there is one.
 */
export function onlyCardChanged(template: FactoryTemplate, draft: Factory): boolean {
  if (!template.custom) return false
  const { name: _name, description: _description, ...before } = templateToDraft(template)
  const { name: _draftName, description: _draftDescription, ...after } = draft
  return JSON.stringify(before) === JSON.stringify(after)
}

/** The shipped template a card stands in for, when it is your edited copy of one. */
export const editedFrom = (template: FactoryTemplate, all: readonly FactoryTemplate[]): string | undefined =>
  template.replaces ? (all.find((t) => t.id === template.replaces)?.name ?? template.replaces) : undefined
