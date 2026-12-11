import { useMemo } from 'react'
import { AgentTrail } from '@nevespvasco/dark-ui-kit'
import type { AgentPlanEntry } from '@shared/domain'
import { planToTrail } from '@/kit/run'

/** The plan an ACP agent reported for the step, as the kit's trail: finished, being worked on, to do. Text is the agent's own. */
export function PlanPanel({ entries }: { entries: readonly AgentPlanEntry[] | undefined }) {
  const steps = useMemo(() => planToTrail(entries ?? []), [entries])
  if (steps.length === 0) return null
  const done = steps.filter((s) => s.status === 'done').length
  return <AgentTrail className="plan" title={`Plan · ${done}/${steps.length}`} steps={steps} />
}
