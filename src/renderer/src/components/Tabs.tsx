import { Tabs as KitTabs, TabsList, TabsTrigger } from 'aifactory-ui'
import { Icon, type IconName } from './Icon'

export interface TabItem<Id extends string> {
  id: Id
  label: string
  icon?: IconName
  badge?: number
  /** What the count means, for a screen reader ("2 to fix"). */
  badgeLabel?: string
  /** The count asks something of the person: it gets the accent. Any other count is neutral. */
  attention?: boolean
  /** A quiet mark of progress next to the label. Never blocks anything. */
  done?: boolean
}

interface TabsProps<Id extends string> {
  label: string
  tabs: readonly TabItem<Id>[]
  value: Id
  onChange(id: Id): void
  /** Prefix used for tab/panel ids; panels use `${idPrefix}-panel-${id}`. */
  idPrefix: string
}

export function tabPanelProps(idPrefix: string, id: string): { id: string; role: 'tabpanel'; 'aria-labelledby': string; tabIndex: 0 } {
  return { id: `${idPrefix}-panel-${id}`, role: 'tabpanel', 'aria-labelledby': `${idPrefix}-tab-${id}`, tabIndex: 0 }
}

/**
 * A row of text tabs (ADR-0019), the kit's: Radix, so arrow keys, Home and End move and select. The panels are the
 * caller's (`tabPanelProps`), so each tab names the panel it controls. The `tabs` class is a hook for layout rules.
 */
export function Tabs<Id extends string>({ label, tabs, value, onChange, idPrefix }: TabsProps<Id>) {
  return (
    <KitTabs variant="underline" value={value} onValueChange={(id) => onChange(id as Id)}>
      <TabsList aria-label={label} className="tabs">
        {tabs.map((tab) => (
          <TabsTrigger
            key={tab.id}
            value={tab.id}
            id={`${idPrefix}-tab-${tab.id}`}
            aria-controls={`${idPrefix}-panel-${tab.id}`}
            aria-description={tab.done ? 'Done' : tab.badge ? tab.badgeLabel : undefined}
          >
            {tab.icon ? <Icon name={tab.icon} /> : null}
            {tab.label}
            {tab.badge ? <span className={`tabs__badge${tab.attention ? ' tabs__badge--attention' : ''}`}>{tab.badge}</span> : null}
            {tab.done ? <span className="tabs__done" title="Done" aria-hidden="true"><Icon name="check" size={12} /></span> : null}
          </TabsTrigger>
        ))}
      </TabsList>
    </KitTabs>
  )
}
