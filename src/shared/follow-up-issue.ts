import type { PublishTarget, Run } from './domain'
import { REPO_PATTERN } from './ci-helpers'
import { followUpsOf, inertBlock, inertInline } from './follow-ups'

export type FollowUpIssueTarget = Extract<PublishTarget, { kind: 'github-issue' }>

export interface IssueDraft {
  title: string
  body: string
  /** The step that reported the follow-up: where the audit event says the issue came from. */
  path: string
}

/**
 * The issue for one follow-up (ADR-0084), worked out from the stored run and nothing else. The title and the text are the
 * model's, so they are hostile: the detail goes into a fence the text cannot close and the reason into a code span, where a
 * mention, a `#` reference or a link does nothing. The only link made is to the pull request the run itself opened.
 * Shared by core and the mock, which turn a refusal into their own kind of error.
 */
export function buildIssueDraft(run: Run, target: FollowUpIssueTarget, footer: string): { ok: true; draft: IssueDraft } | { ok: false; code: 'invalid' | 'not-found'; message: string } {
  if (!REPO_PATTERN.test(target.repo)) return { ok: false, code: 'invalid', message: 'That is not a valid GitHub repository.' }
  const step = run.stepRuns.find((s) => s.followUps?.some((f) => f.id === target.followUpId))
  const followUp = followUpsOf(run).find((f) => f.id === target.followUpId)
  if (!step || !followUp) return { ok: false, code: 'not-found', message: 'That follow-up is not on this run.' }
  if (followUp.dismissedAt) return { ok: false, code: 'invalid', message: 'This follow-up was dismissed.' }

  const opened = run.stepRuns.find((s) => s.pullRequest?.result)?.pullRequest
  const pr = opened?.result && REPO_PATTERN.test(opened.plan.repo) ? `${opened.plan.repo}#${opened.result.number}` : undefined
  const parts = [
    '**A follow-up proposed during a Forgeloop run.** A model wrote it, and nobody has checked it yet.',
    followUp.detail ? inertBlock(followUp.detail) : '',
    followUp.reason ? `Why it was left out: ${inertInline(followUp.reason)}` : '',
    pr ? `Raised while working on ${pr}.` : ''
  ]
  return { ok: true, draft: { title: followUp.title, body: `${parts.filter(Boolean).join('\n\n')}${footer}`, path: step.path } }
}
