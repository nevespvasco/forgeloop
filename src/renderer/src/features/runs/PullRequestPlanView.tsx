import type { PullRequestPlan } from '@shared/domain'
import { Badge } from '@/components/Badge'
import { CodeBlock } from '@/components/CodeBlock'
import { KeyValue } from '@/components/KeyValue'
import { MetaRow } from '@/components/MetaRow'
import { pluralize } from '@/lib/format'
import { describeChange } from '@/lib/git'

/** Everything a pull-request step is about to do, read-only. What is shown is what core will write. */
export function PullRequestPlanView({ plan, done = false }: { plan: PullRequestPlan; done?: boolean }) {
  const steps = [
    plan.createBranch ? `create the branch ${plan.head}` : undefined,
    plan.commit ? `commit ${pluralize(plan.files.length, 'file')}` : undefined,
    `push ${plan.head}`,
    `open a ${plan.draft ? 'draft ' : ''}pull request`
  ].filter((s): s is string => !!s)
  return (
    <KeyValue
      className="approval__plan"
      aria-label="Pull request to open"
      items={[
        { label: done ? 'What it did' : 'What will happen', value: `${steps.join(', then ')}.` },
        { label: 'Repository', value: <code>{plan.repo}</code> },
        {
          label: 'Branch',
          value: (
            <MetaRow
              tone="muted"
              items={[
                <span key="b"><code>{plan.head}</code> → <code>{plan.base}</code></span>,
                plan.commitsAhead ? `${pluralize(plan.commitsAhead, 'commit')} already on the branch` : undefined
              ]}
            />
          )
        },
        {
          label: plan.commit ? (done ? 'Files committed' : 'Files to commit') : 'Files',
          value: plan.commit ? (
            <ul className="approval__files" aria-label="Files to commit">
              {plan.files.map((file) => {
                const change = describeChange(file.code)
                return (
                  <li key={file.path}>
                    <Badge tone={change.tone}>{change.label}</Badge>
                    <code>{file.path}</code>
                  </li>
                )
              })}
            </ul>
          ) : (
            <span className="faint">Nothing is committed: the branch is pushed as it is.</span>
          )
        },
        { label: 'Title', value: <strong>{plan.title}</strong> },
        { label: 'Description', value: <CodeBlock label="Pull request description" empty="(no description)">{plan.body}</CodeBlock> }
      ]}
    />
  )
}
