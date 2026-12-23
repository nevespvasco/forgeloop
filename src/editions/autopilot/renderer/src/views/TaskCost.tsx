import { ContextWindow, CostWaterfall, EmptyState } from 'aifactory-ui'
import type { Run } from '@shared/domain'
import { contextOf, costStepsOf } from '../lib/cost'

/** What the task's run cost, step by step, and what filled the model's window at its last step (ADR-0091). */
export function TaskCost({ run }: { run: Run | undefined }) {
  if (!run) return <EmptyState className="ap-empty" variant="bare" title="Nothing spent yet" description="The cost of each step shows here once the task has started." />
  const context = contextOf(run)
  return (
    <div className="ap-cost-pair">
      <CostWaterfall title="Cost of each step" steps={costStepsOf(run)} autoPlay={false} live={run.status === 'running'} emptyLabel="No step has run yet." />
      {context?.limit ? (
        <ContextWindow title="What the model read last" model={{ name: context.model }} categories={context.categories} limit={context.limit} warnAt={0.8} showAction={false} />
      ) : (
        <p className="ap-muted">{context ? `${context.model} did not report how much it can read at once.` : 'No step has recorded what the model read yet.'}</p>
      )}
    </div>
  )
}
