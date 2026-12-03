/**
 * Skills: reusable instruction bundles (a folder with a `SKILL.md`, optional reference files) that a step can
 * inline into its system prompt. Browser-safe; imported by `domain.ts`, the API contract, the core and the UI.
 *
 * A skill is untrusted text: nothing in a skill folder is ever executed, and a skill is only used after its
 * exact content (a sha256 over everything that would be inlined) has been trusted. See ADR-0020.
 */
import { z } from 'zod'

/** Letters, digits, `.`, `_`, `-`; at most 64 characters. Names are also folder names, so no separators. */
export const SKILL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
export const SkillNameSchema = z.string().regex(SKILL_NAME_PATTERN, 'Skill names use letters, digits, ".", "_" and "-" (max 64).')

/** Where a skill comes from. When two skills share a name the earlier source in `SKILL_SOURCES` wins. */
export const SkillSourceSchema = z.enum(['project', 'user', 'imported'])
export type SkillSource = z.infer<typeof SkillSourceSchema>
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

export interface SkillRef {
  name: string
  source: SkillSource
}

/** Which project's skills to look at, and whether the user's own skills are allowed (in addition to the global setting). */
export interface SkillQuery {
  projectPath?: string
  allowUserSkills?: boolean
}

export interface SkillSummary extends SkillRef {
  description: string
  /** sha256 over everything that would be inlined. Trust is tied to it. */
  sha256: string
  /** Display-only place, e.g. `.claude/skills/review`, `~/.claude/skills/review`, `imported`. Never an absolute path. */
  location: string
  fileCount: number
  bytes: number
  /** This exact content (hash) has been trusted. */
  trusted: boolean
  /** A skill with the same name from a higher-priority source is used instead of this one. */
  shadowedBy?: SkillSource
  /** Imported skills: where they came from. */
  origin?: { url: string; commit: string; path: string; importedAt: number }
}

export interface SkillProblem {
  location: string
  message: string
}

export interface SkillListing {
  skills: SkillSummary[]
  problems: SkillProblem[]
  /** `disabled`: the user's own skills are off (default). `missing`: allowed, but there is no folder. */
  userSkills: 'enabled' | 'disabled' | 'missing'
}

export interface SkillFilePreview {
  path: string
  bytes: number
  /** Will be inlined (subject to the per-step budget). Other files are listed but never read or run. */
  loaded: boolean
  note?: string
}

export interface SkillPreview extends SkillSummary {
  /** SKILL.md without its frontmatter. */
  body: string
  files: SkillFilePreview[]
}

export interface SkillImportPreview {
  /** Pass to `commitImport`. Expires; the preview content is exactly what will be saved. */
  token: string
  name: string
  description: string
  url: string
  repo: string
  /** Full commit SHA the skill is pinned to. */
  commit: string
  path: string
  sha256: string
  bytes: number
  body: string
  files: SkillFilePreview[]
  /** An imported skill of this name already exists; saving replaces it and resets its trust. */
  replaces?: { commit: string; sha256: string }
}

/** The skill as it was used by a step run (audit trail, approval panel). */
export interface UsedSkill extends SkillRef {
  sha256: string
  /** Trusted before the step ran; otherwise the step waited for an approval. */
  trusted: boolean
}

/** What the engine receives from the host for one skill. `text` is already budgeted and is never template-rendered. */
export interface ResolvedSkill extends UsedSkill {
  text: string
  fileCount: number
  truncated: boolean
}

/* ------------------------------ suggestions ------------------------------ */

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
