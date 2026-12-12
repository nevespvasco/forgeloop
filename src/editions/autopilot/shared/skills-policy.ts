/**
 * Where a skill may come from and when it is used without a person (ADR-0101). The project's own skills always win; an outside one
 * needs a repository the person listed, pinned to a commit, and a clean scan of its exact content.
 */

export type SkillOrigin = 'project' | 'learned' | 'external'

export interface RepoPin {
  owner: string
  repo: string
  /** Full 40-hex commit. A branch or a tag is not a pin: it moves. */
  sha: string
}

const PIN = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})@([0-9a-f]{40})$/

export function parseRepoPin(text: string): RepoPin | undefined {
  const m = PIN.exec(text.trim())
  return m ? { owner: m[1] as string, repo: m[2] as string, sha: m[3] as string } : undefined
}

export function isAllowedSource(source: { owner: string; repo: string; sha: string }, allowList: readonly string[]): boolean {
  return allowList.some((entry) => {
    const pin = parseRepoPin(entry)
    return !!pin && pin.owner.toLowerCase() === source.owner.toLowerCase() && pin.repo.toLowerCase() === source.repo.toLowerCase() && pin.sha === source.sha
  })
}

export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical'
const RANK: Record<Severity, number> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 }

/** A scan trusts a hash only if nothing it found is medium or worse. An unreadable or missing scan is no trust at all. */
export function trustFromScan(scan: { ok: boolean; findings: readonly { severity: Severity }[] } | undefined): 'trusted' | 'rejected' {
  if (!scan || !scan.ok) return 'rejected'
  return scan.findings.every((f) => (RANK[f.severity] ?? 4) < RANK.medium) ? 'trusted' : 'rejected'
}

export interface SkillCandidate {
  name: string
  origin: SkillOrigin
  hash: string
}

/** One skill per name: the project's wins over a learned one, which wins over an external one. */
export function orderSkills(candidates: readonly SkillCandidate[]): SkillCandidate[] {
  const rank: Record<SkillOrigin, number> = { project: 0, learned: 1, external: 2 }
  const byName = new Map<string, SkillCandidate>()
  for (const c of candidates) {
    const current = byName.get(c.name)
    if (!current || rank[c.origin] < rank[current.origin]) byName.set(c.name, c)
  }
  return [...byName.values()].sort((a, b) => rank[a.origin] - rank[b.origin] || a.name.localeCompare(b.name))
}

/** Counts a repeated check or pattern across tasks. At the threshold it is worth writing down as a skill. */
export const LEARN_THRESHOLD = 3

export function recordPattern(counts: Record<string, string[]>, pattern: string, taskId: string): { counts: Record<string, string[]>; ready: boolean } {
  const key = pattern.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 200)
  if (!key) return { counts, ready: false }
  const tasks = new Set(counts[key] ?? [])
  tasks.add(taskId)
  return { counts: { ...counts, [key]: [...tasks].slice(-20) }, ready: tasks.size >= LEARN_THRESHOLD }
}
