import type { Factory, Run } from '@shared/domain'
import { isOpenFollowUp, type FollowUp } from '@shared/follow-ups'

export type FollowUpStatus = 'open' | 'started' | 'dismissed'

/** What became of a follow-up: nothing yet, a run was started from it, or a person set it aside (ADR-0084). */
export function followUpStatus(f: FollowUp): FollowUpStatus {
  return f.startedRunId !== undefined ? 'started' : f.dismissedAt !== undefined ? 'dismissed' : 'open'
}

/** The text a run started from a follow-up begins with: its title, then what to do. The person edits it before starting. */
export function followUpTask(f: Pick<FollowUp, 'title' | 'detail'>): string {
  return f.detail.trim() ? `${f.title}\n\n${f.detail.trim()}` : f.title
}

export const openFollowUpCount = (items: readonly FollowUp[]): number => items.filter(isOpenFollowUp).length

export function followUpsLabel(count: number): string {
  return count === 0 ? 'No follow-ups' : count === 1 ? '1 follow-up' : `${count} follow-ups`
}

/**
 * The factories a follow-up may start a run on: those of the run's project (the folder and the files belong to the project, so
 * another project's factory would work somewhere else), never an archived one, the run's own factory first. `chosen` is what the
 * picker starts on: that factory when it is still there, else the first of the project.
 */
export function chooseFollowUpFactory(factories: readonly Factory[], projectId: string | undefined, runFactoryId: string): { options: Factory[]; chosen: string | undefined } {
  const ofProject = factories.filter((f) => f.projectId === projectId && !f.archivedAt)
  const own = ofProject.filter((f) => f.id === runFactoryId)
  const options = [...own, ...ofProject.filter((f) => f.id !== runFactoryId)]
  return { options, chosen: options[0]?.id }
}

/** The repository a follow-up's issue most likely belongs in: where the run's item lives, else where its pull request was opened. Undefined: ask. */
export function issueRepoOf(run: Pick<Run, 'origin' | 'stepRuns'>): string | undefined {
  if (run.origin?.ref.source === 'github') return run.origin.ref.repo
  return run.stepRuns.find((s) => s.pullRequest)?.pullRequest?.plan.repo
}
