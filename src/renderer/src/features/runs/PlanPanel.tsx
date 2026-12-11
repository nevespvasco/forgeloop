import type { AgentPlanEntry } from '@shared/domain'
import { Icon, type IconName } from '@/components/Icon'
import { SectionHeading } from '@/components/SectionHeading'

const ICON: Record<AgentPlanEntry['status'], IconName> = { pending: 'circle', in_progress: 'play', completed: 'checkCircle' }
const LABEL: Record<AgentPlanEntry['status'], string> = { pending: 'To do', in_progress: 'In progress', completed: 'Done' }

/** The plan an ACP agent reported for the step, as it changes. Text is the agent's own. */
export function PlanPanel({ entries }: { entries: readonly AgentPlanEntry[] | undefined }) {
  if (!entries?.length) return null
  const done = entries.filter((e) => e.status === 'completed').length
  return (
    <section className="plan" aria-label="Agent plan">
      <SectionHeading as="h4" size="sub" count={`${done}/${entries.length}`}>Plan</SectionHeading>
      <ol className="plan__list">
        {entries.map((e, i) => (
          <li key={i} className={`plan__item plan__item--${e.status}`}>
            <Icon name={ICON[e.status]} size={14} aria-label={LABEL[e.status]} />
            <span>{e.content}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}
