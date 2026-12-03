import type { PullRequestPlan } from '@shared/domain'
import { describeChange } from '@/lib/git'

/** Everything a pull-request step is about to do, read-only. What is shown is what core will write. */
export function PullRequestPlanView({ plan, done = false }: { plan: PullRequestPlan; done?: boolean }) {
  const steps = [
    plan.createBranch ? `create the branch ${plan.head}` : undefined,
    plan.commit ? `commit ${plan.files.length} ${plan.files.length === 1 ? 'file' : 'files'}` : undefined,
    `push ${plan.head}`,
    `open a ${plan.draft ? 'draft ' : ''}pull request`
  ].filter((s): s is string => !!s)
  return (
    <dl className="approval__command approval__plan" aria-label="Pull request to open">
      <div>
        <dt>{done ? 'What it did' : 'What will happen'}</dt>
        <dd>{steps.join(', then ')}.</dd>
      </div>
      <div>
        <dt>Repository</dt>
        <dd><code>{plan.repo}</code></dd>
      </div>
      <div>
        <dt>Branch</dt>
        <dd>
          <code>{plan.head}</code> → <code>{plan.base}</code>
          {plan.commitsAhead ? <span className="faint"> · {plan.commitsAhead} {plan.commitsAhead === 1 ? 'commit' : 'commits'} already on the branch</span> : null}
        </dd>
      </div>
      {plan.commit ? (
        <div>
          <dt>{done ? 'Files committed' : 'Files to commit'}</dt>
          <dd>
            <ul className="approval__files" aria-label="Files to commit">
              {plan.files.map((file) => {
                const change = describeChange(file.code)
                return (
                  <li key={file.path}>
                    <span className={`approval__file-state approval__file-state--${change.tone}`}>{change.label}</span>
                    <code>{file.path}</code>
                  </li>
                )
              })}
            </ul>
          </dd>
        </div>
      ) : (
        <div>
          <dt>Files</dt>
          <dd className="faint">Nothing is committed: the branch is pushed as it is.</dd>
        </div>
      )}
      <div>
        <dt>Title</dt>
        <dd><strong>{plan.title}</strong></dd>
      </div>
      <div>
        <dt>Description</dt>
        <dd><pre className="approval__prompt" tabIndex={0} aria-label="Pull request description">{plan.body}</pre></dd>
      </div>
    </dl>
  )
}
