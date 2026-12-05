import type { Factory, FactoryTemplate } from '@shared/domain'

/**
 * A template as a factory-shaped draft, so the factory tabs (model strategy, steps, skills) can edit it. It is never stored as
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
    ...(template.skills ? { skills: [...template.skills] } : {}),
    ...(template.modelStrategy ? { modelStrategy: template.modelStrategy } : {}),
    ...(template.kindModels ? { kindModels: structuredClone(template.kindModels) } : {}),
    ...(template.tierModels ? { tierModels: structuredClone(template.tierModels) } : {}),
    createdAt: 0,
    updatedAt: 0,
    pinned: false
  }
}

/** The shipped template a card stands in for, when it is your edited copy of one. */
export const editedFrom = (template: FactoryTemplate, all: readonly FactoryTemplate[]): string | undefined =>
  template.replaces ? (all.find((t) => t.id === template.replaces)?.name ?? template.replaces) : undefined
