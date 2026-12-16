import { trimChars } from '../../../shared/paths'
import { scanSkillFiles } from '../../../shared/skill-scan'
import { isVerificationCategory, VERIFICATION_LABEL } from '../../../shared/verification'
import { LEARN_THRESHOLD, recordPattern } from '../../../editions/autopilot/shared/skills-policy'

/**
 * Skills the agent writes from what repeats (ADR-0101). The text is built here from recorded facts, never from a model's free text, so
 * there is nothing hostile in it; it still goes through the skill scan, and it reaches the project only as a pull request to the
 * integration branch that a person reads and merges.
 */

const PROPOSED = 'proposed:'

export interface LearnStep {
  counts: Record<string, string[]>
  /** Set when this pattern just reached the threshold and was not proposed before. */
  propose?: { key: string; tasks: string[] }
}

export function learnFrom(counts: Record<string, string[]>, pattern: string, taskId: string): LearnStep {
  const key = pattern.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 200)
  if (!key || counts[`${PROPOSED}${key}`]) return { counts }
  const step = recordPattern(counts, pattern, taskId)
  if (!step.ready) return { counts: step.counts }
  return { counts: { ...step.counts, [`${PROPOSED}${key}`]: [] }, propose: { key, tasks: step.counts[key] ?? [] } }
}

export interface DraftedSkill {
  name: string
  path: string
  content: string
}

const slug = (text: string): string => trimChars(trimChars(text.toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 40), '-', 'end')

/** The check name is the only text taken from outside, and it is reduced to letters and digits before it is used. */
export function draftSkill(key: string, tasks: readonly string[]): DraftedSkill | undefined {
  const found = /^review found: ([a-z]+)$/.exec(key)
  if (found) return draftReviewSkill(found[1] ?? '', tasks)
  const check = key.replace(/^ci check failed:\s*/, '')
  const name = `before-pr-${slug(check) || 'checks'}`
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(name)) return undefined
  // A check name with anything unusual in it is not turned into text at all.
  if (!/^[A-Za-z0-9 ._:/()-]{1,80}$/.test(check)) return undefined
  const safeCheck = check
  const ids = tasks.map((t) => t.replace(/[^A-Za-z0-9-]/g, '').slice(0, 20)).filter(Boolean).slice(0, 5).join(', ')
  const content = `---
name: ${name}
description: The check "${safeCheck}" failed on the pull requests of ${tasks.length} tasks. Run what it runs before opening a pull request.
---

# Before opening a pull request: ${safeCheck}

The check named "${safeCheck}" failed on pull requests for these tasks: ${ids}.

* Find what that check runs in the project's own CI configuration and run the same command locally, in the worktree, before the pull request step.
* If it fails, fix it in the same change; do not leave it for a fix run.
* Do not change the check itself to make it pass.
`
  if (scanSkillFiles([{ path: 'SKILL.md', text: content }]).some((f) => f.severity !== 'low')) return undefined
  return { name, path: `.claude/skills/${name}/SKILL.md`, content }
}

/**
 * A review category that did not pass on the pull requests of several tasks (ADR-0108). Built only from the category (one of a fixed set)
 * and the task ids: no text a reviewer or a model wrote ever reaches the skill.
 */
function draftReviewSkill(category: string, tasks: readonly string[]): DraftedSkill | undefined {
  if (!isVerificationCategory(category) || category === 'baseline') return undefined
  const label = VERIFICATION_LABEL[category]
  const name = `before-pr-${category}-review`
  const ids = tasks.map((t) => t.replace(/[^A-Za-z0-9-]/g, '').slice(0, 20)).filter(Boolean).slice(0, 5).join(', ')
  const content = `---
name: ${name}
description: The ${label.toLowerCase()} did not pass on the pull requests of ${tasks.length} tasks. Check for it before opening a pull request.
---

# Before opening a pull request: ${label.toLowerCase()}

The ${label.toLowerCase()} did not pass on pull requests for these tasks: ${ids}.

* Before the pull request step, look at your own diff once for what that review looks for, and fix it in the same change.
* Do not change a check or a review to make it pass.
`
  if (scanSkillFiles([{ path: 'SKILL.md', text: content }]).some((f) => f.severity !== 'low')) return undefined
  return { name, path: `.claude/skills/${name}/SKILL.md`, content }
}
