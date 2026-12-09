/**
 * Skills: reusable instruction bundles (a folder with a `SKILL.md`, optional reference files) that a step can
 * inline into its system prompt. Browser-safe; imported by `domain.ts`, the API contract, the core and the UI.
 *
 * A skill is untrusted text: nothing in a skill folder is ever executed, and a skill is only used after its
 * exact content (a sha256 over everything that would be inlined) has been trusted. See ADR-0020.
 */
import { z } from 'zod'
import { SKILL_NAME_PATTERN } from './skills-helpers'
import type { SkillFinding, SkillScanCounts } from './skill-scan'
export type { SkillFinding, SkillFindingSeverity, SkillScanCounts } from './skill-scan'
export * from './skills-helpers'

export const SkillNameSchema = z.string().regex(SKILL_NAME_PATTERN, 'Skill names use letters, digits, ".", "_" and "-" (max 64).')

/** Where a skill comes from. When two skills share a name the earlier source in `SKILL_SOURCES` wins. */
export const SkillSourceSchema = z.enum(['project', 'user', 'imported'])
export type SkillSource = z.infer<typeof SkillSourceSchema>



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
  /** What the content scan found, as counts; absent when it found nothing. The findings themselves come with a preview. */
  scan?: SkillScanCounts
  /** Imported skills: where they came from. */
  origin?: { url: string; commit: string; path: string; importedAt: number; /** `owner/name`, so skills from one repository can be handled as a pack. */ repo?: string }
}

/** One skill's outcome in `trustMany`: either the updated skill or why it was not trusted. */
export interface SkillTrustResult {
  ref: SkillRef
  skill?: SkillSummary
  error?: string
}

/** Whether the optional skill scanner can be used right now. Never carries the key. */
export interface SkillScannerStatus {
  enabled: boolean
  command: string
  cloud: boolean
  /** A key is stored for the cloud analyzer. */
  hasToken: boolean
  /** Enabled, and (when the cloud analyzer is on) it has its key. */
  ready: boolean
  detail: string
}

/** What the optional scanner found in one skill, kept apart from the built-in scan. A hint for a reviewer, never a verdict. */
export interface SkillDeepScan {
  findings: SkillFinding[]
  /** The scanner's own names for what it ran. */
  analyzers: string[]
  /** Its cloud analyzer was used: the skill's text left this computer. */
  cloud: boolean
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
  /** Where the content scan says to look, most severe first. A hint for the reviewer, never a verdict. */
  findings: SkillFinding[]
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
  findings?: SkillFinding[]
  /** An imported skill of this name already exists; saving replaces it and resets its trust. */
  replaces?: { commit: string; sha256: string }
}

/** One skill folder found under a link that holds several. */
export interface SkillImportChoice {
  /** Folder inside the repository. */
  path: string
  /** A link to that folder pinned to `commit`; pass it back to `previewImport`. */
  url: string
}

/** The link pointed at a folder holding several skills: pick one, nothing was downloaded yet. */
export interface SkillImportChoices {
  kind: 'choose'
  repo: string
  commit: string
  choices: SkillImportChoice[]
  /** More skills were found than are listed. */
  truncated: boolean
}

export type SkillImportResult = SkillImportPreview | SkillImportChoices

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
