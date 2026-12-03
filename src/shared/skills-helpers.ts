/**
 * The runtime helpers of the skills model that do not need Zod: limits, labels and the suggestion scoring.
 * `skills.ts` re-exports them; the renderer imports them from here so it does not load Zod for them.
 */
import type { SkillSource, SkillSummary } from './skills'

/** Letters, digits, `.`, `_`, `-`; at most 64 characters. Names are also folder names, so no separators. */
export const SKILL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export const SKILL_SOURCES: readonly SkillSource[] = ['project', 'user', 'imported']

export const SKILL_SOURCE_LABEL: Record<SkillSource, string> = {
  project: 'Project',
  user: 'My skills',
  imported: 'Imported'
}

/** Most skills one step (or factory) can name. */
export const MAX_SKILLS_PER_STEP = 8

/** Default and bounds for the characters of skill text inlined into one step's system prompt. */
export const DEFAULT_SKILL_BUDGET_CHARS = 48_000
export const MIN_SKILL_BUDGET_CHARS = 2_000
export const MAX_SKILL_BUDGET_CHARS = 400_000

export const SECURITY_KEYWORDS = ['security', 'vulnerab', 'audit', 'threat', 'owasp', 'pentest', 'exploit']

/** Words that make a skill's description relevant to a kind of step. Suggestions only: the user always chooses. */
export const STEP_KIND_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  review: ['review', 'audit', 'quality', 'security', 'lint', 'critique'],
  generate: ['implement', 'build', 'code', 'develop', 'feature', 'refactor'],
  refine: ['implement', 'refactor', 'fix', 'code', 'review'],
  plan: ['plan', 'design', 'architect', 'spec'],
  test: ['test', 'coverage', 'tdd'],
  document: ['document', 'docs', 'readme', 'writing'],
  custom: []
}

export function skillMatchScore(skill: Pick<SkillSummary, 'name' | 'description'>, keywords: readonly string[]): number {
  const haystack = `${skill.name} ${skill.description}`.toLowerCase()
  let score = 0
  for (const word of keywords) if (haystack.includes(word)) score += skill.name.toLowerCase().includes(word) ? 2 : 1
  return score
}

/** Skills worth suggesting for a step kind, best first. Shadowed skills are never suggested. */
export function suggestSkills<T extends Pick<SkillSummary, 'name' | 'description' | 'shadowedBy'>>(
  skills: readonly T[],
  keywords: readonly string[],
  limit = 3
): T[] {
  return skills
    .filter((s) => !s.shadowedBy)
    .map((s) => ({ s, score: skillMatchScore(s, keywords) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name))
    .slice(0, limit)
    .map((x) => x.s)
}
