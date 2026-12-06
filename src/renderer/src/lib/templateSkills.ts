import type { FactoryTemplate, Step } from '@shared/domain'

export type TemplateSkillHint = NonNullable<FactoryTemplate['skillHint']>

/** The skills a template suggests: one or several. A template that only has the older single hint counts as a list of one. */
export function templateSkillHints(template: Pick<FactoryTemplate, 'skillHint' | 'skillHints'>): TemplateSkillHint[] {
  return template.skillHints ?? (template.skillHint ? [template.skillHint] : [])
}

function withSkill(steps: Step[], ids: readonly string[], skill: string): Step[] {
  return steps.map((s) => ({
    ...s,
    ...(ids.includes(s.id) ? { skills: [skill] } : {}),
    ...(s.steps ? { steps: withSkill(s.steps, ids, skill) } : {})
  }))
}

/** Puts each chosen skill on the steps its hint names. A hint with no choice leaves its steps alone. */
export function withSkills(steps: Step[], hints: readonly TemplateSkillHint[], chosen: Readonly<Record<number, string | undefined>>): Step[] {
  return hints.reduce((acc, hint, i) => {
    const skill = chosen[i]
    return skill ? withSkill(acc, hint.stepIds, skill) : acc
  }, steps)
}
