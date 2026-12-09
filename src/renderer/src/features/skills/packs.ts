import type { SkillSummary } from '@shared/skills'

/** The imported skills that came from one repository, handled together: reviewed in a queue, trusted in one go. */
export interface SkillPack {
  /** `owner/name`. */
  repo: string
  /** The commit most of the pack is pinned to (a pack can hold skills from different imports). */
  commit: string
  skills: SkillSummary[]
  needsReview: number
}

const REPO_IN_URL = /^https:\/\/[^/]+\/([^/]+)\/([^/#?]+)/

/** The repository an imported skill came from: the recorded one, else read from its link. Undefined for anything else. */
export function repoOf(skill: SkillSummary): string | undefined {
  if (!skill.origin) return undefined
  if (skill.origin.repo) return skill.origin.repo
  const match = REPO_IN_URL.exec(skill.origin.url)
  return match ? `${match[1]}/${match[2]}` : undefined
}

/** Groups imported skills by repository, packs by name and skills by name. Skills with no known repository come back apart. */
export function groupPacks(skills: readonly SkillSummary[]): { packs: SkillPack[]; loose: SkillSummary[] } {
  const byRepo = new Map<string, SkillSummary[]>()
  const loose: SkillSummary[] = []
  for (const skill of skills) {
    const repo = repoOf(skill)
    if (!repo) loose.push(skill)
    else byRepo.set(repo, [...(byRepo.get(repo) ?? []), skill])
  }
  const byName = (a: SkillSummary, b: SkillSummary): number => a.name.localeCompare(b.name)
  const packs = [...byRepo.entries()]
    .map(([repo, list]): SkillPack => {
      const commits = new Map<string, number>()
      for (const s of list) commits.set(s.origin?.commit ?? '', (commits.get(s.origin?.commit ?? '') ?? 0) + 1)
      const commit = [...commits.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
      return { repo, commit, skills: [...list].sort(byName), needsReview: list.filter((s) => !s.trusted).length }
    })
    .sort((a, b) => a.repo.localeCompare(b.repo))
  return { packs, loose: loose.sort(byName) }
}

/** Skills that still need a decision, across all packs, in the order a reviewer would meet them. */
export function reviewQueue(skills: readonly SkillSummary[]): SkillSummary[] {
  const { packs, loose } = groupPacks(skills)
  return [...packs.flatMap((p) => p.skills), ...loose].filter((s) => !s.trusted)
}
