import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { neighbours } from '@/lib/factoryFlow'
import { navigate, type FactoryTab } from '@/lib/router'
import { useUi } from '@/state/ui'
import { Callout } from '@nevespvasco/dark-ui-kit'

export const TAB_LABEL: Record<FactoryTab, string> = {
  task: 'Task',
  steps: 'Steps',
  model: 'Model strategy',
  skills: 'Skills',
  safety: 'Safety and budget',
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
        <Button variant="secondary" onClick={() => go(next)}>
          Next: {TAB_LABEL[next]} →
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
    <Callout tone="info" role="note" icon={<Icon name="info" size={16} />} className="flow-note" action={<Button size="sm" variant="ghost" onClick={() => setGuideFor(null)}>Got it</Button>}>
        <strong>New factory.</strong> Follow the tabs from left to right, or jump to any of them. Nothing is required and everything is saved as you go.
      
</Callout>
  )
}
