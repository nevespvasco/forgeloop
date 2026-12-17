import { stripSecretDefaults } from '@shared/context-defaults'
import { stripLocalLevelRows, stripLocalLevels } from '@shared/model-presets'
import { CustomTemplateSchema, newId, type CustomTemplate, type CustomTemplatePatch, type Factory, type FactoryTemplate } from '@shared/domain'

/**
 * A factory's reusable shape. Everything tied to this machine, this project or a decision the user must make again
 * is left out: the project folder, command trust, the schedule, the budget, the pin and the opt-in to the user's own
 * skills. Using the template therefore always yields an untrusted, unscheduled factory (like an import).
 */
export function customTemplateFromFactory(factory: Factory, details: CustomTemplatePatch = {}, now = Date.now()): CustomTemplate {
  const { projectPath: _projectPath, ...context } = factory.context
  return CustomTemplateSchema.parse({
    id: newId('tpl'),
    name: details.name?.trim() || factory.name,
    description: details.description ?? factory.description,
    category: details.category ?? 'build',
    inputHint: factory.inputHint,
    // A template is shared and reused: it never carries a switch that lets credential files into a prompt.
    context: { ...context, ...(context.disabledDefaults ? { disabledDefaults: stripSecretDefaults(context.disabledDefaults) } : {}) },
    steps: stripLocalLevels(structuredClone(factory.steps)),
    ...(factory.roles?.length ? { roles: stripLocalLevels(structuredClone(factory.roles)) } : {}),
    skills: factory.skills,
    ...(factory.modelStrategy ? { modelStrategy: factory.modelStrategy } : {}),
    ...(factory.modelPreset ? { modelPreset: factory.modelPreset } : {}),
    ...(stripLocalLevelRows(factory.tierModels) ? { tierModels: structuredClone(stripLocalLevelRows(factory.tierModels)!) } : {}),
    createdAt: now,
    updatedAt: now
  })
}

/** The gallery shape of a saved template. The outline is the names of the steps that will run. */
export function viewCustomTemplate(template: CustomTemplate): FactoryTemplate {
  return {
    id: template.id,
    name: template.name,
    description: template.description,
    category: template.category,
    custom: true,
    outline: template.steps.filter((s) => !s.disabled).map((s) => s.title),
    inputHint: template.inputHint,
    steps: template.steps,
    context: template.context,
    ...(template.modelStrategy ? { modelStrategy: template.modelStrategy } : {}),
    ...(template.modelPreset ? { modelPreset: template.modelPreset } : {}),
    ...(template.tierModels ? { tierModels: template.tierModels } : {}),
    ...(template.skills ? { skills: template.skills } : {}),
    ...(template.replaces ? { replaces: template.replaces } : {}),
    ...(template.roles?.length ? { roles: template.roles } : {}),
    version: template.version
  }
}
