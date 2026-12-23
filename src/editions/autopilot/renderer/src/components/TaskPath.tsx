import { CheckCheck, ClipboardList, Code2, GitBranch, GitMerge, GitPullRequest, ShieldCheck, Undo2 } from 'lucide-react'

/** The fixed path every task follows (ADR-0094), in words. */
const PATH = [
  ['Take the task', 'It is ready and assigned to you.'],
  ['Make a worktree', 'A copy of the project cut from the integration branch, never your own folder.'],
  ['Plan and implement', 'The model is chosen per step.'],
  ['Verify until clean', "The project's own checks, and the reviews the task needs."],
  ['Open the pull request', 'Into the integration branch.'],
  ['Follow the checks', 'Fixed until they are green, or the task is blocked.'],
  ['Merge', 'After an approval, or by itself when nobody approves. Never into production.'],
  ['Write back', 'The state of the task and any new tasks; the worktree is removed.']
] as const

const ICONS = [ClipboardList, GitBranch, Code2, ShieldCheck, GitPullRequest, CheckCheck, GitMerge, Undo2] as const
const KINDS = ['task', 'implement', 'implement', 'check', 'pull-request', 'ci', 'merge', 'tracker'] as const

/** The path as a drawing: one card after the other, joined by a line. */
export function TaskPath() {
  return (
    <ol className="ap-path">
      {PATH.map(([title, text], i) => {
        const Icon = ICONS[i] ?? ClipboardList
        return <li key={title}><span className="ap-tile" data-kind={KINDS[i]} aria-hidden="true"><Icon /></span><div><strong>{title}</strong><span>{text}</span></div></li>
      })}
    </ol>
  )
}
