import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { neighbours } from '@/lib/factoryFlow'
import { navigate, type FactoryTab } from '@/lib/router'
import { useUi } from '@/state/ui'

export const TAB_LABEL: Record<FactoryTab, string> = {
  basics: 'Basics',
  project: 'Project',
  task: 'Task',
  steps: 'Steps',
  skills: 'Skills',
  safety: 'Safety and budget',
  run: 'Run',
  schedule: 'Schedule'
}

/** Back and Next at the foot of a setup tab: a suggested order, not a requirement. */
export function FlowFooter({ factoryId, tab }: { factoryId: string; tab: FactoryTab }) {
  const { previous, next } = neighbours(tab)
  if (!previous && !next) return null
  const go = (to: FactoryTab): void => navigate({ page: 'factory', id: factoryId, tab: to })
  return (
    <nav className="flow-footer" aria-label="Set up in order">
      {previous ? <Button variant="ghost" icon="chevronLeft" onClick={() => go(previous)}>Back: {TAB_LABEL[previous]}</Button> : <span />}
      <span className="spacer" />
      {next ? (
        <Button variant={next === 'run' ? 'primary' : 'secondary'} onClick={() => go(next)}>
          {next === 'run' ? 'Ready to run' : `Next: ${TAB_LABEL[next]}`} →
        </Button>
      ) : null}
    </nav>
  )
}

/** A short note on a brand-new factory: the tabs are a path, not a form. Dismissed for good once closed. */
export function NewFactoryNote({ factoryId }: { factoryId: string }) {
  const guideFor = useUi((s) => s.guideFor)
  const setGuideFor = useUi((s) => s.setGuideFor)
  if (guideFor !== factoryId) return null
  return (
    <div className="callout callout--info flow-note" role="note">
      <Icon name="info" size={16} />
      <div className="callout__body">
        <strong>New factory.</strong> Follow the tabs from left to right, or jump to any of them. Nothing is required and everything is saved as you go.
      </div>
      <Button size="sm" variant="ghost" onClick={() => setGuideFor(null)}>Got it</Button>
    </div>
  )
}
