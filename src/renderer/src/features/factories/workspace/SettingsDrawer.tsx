import { Modal } from '@/components/Modal'
import { Segmented } from '@/components/Fields'
import { navigate } from '@/lib/router'
import { FactorySettings } from '../FactorySettings'
import { ScheduleTab } from '../ScheduleTab'
import type { FactoryDraft } from '../useFactoryDraft'

export type DrawerSection = 'safety' | 'schedule'

/** Safety and budget, and the schedule: settings of the factory that are not part of setting it up. */
export function SettingsDrawer({ draft, section, onClose }: { draft: FactoryDraft; section: DrawerSection | null; onClose(): void }) {
  const id = draft.factory?.id
  if (!id) return null
  return (
    <Modal open={section !== null} onClose={onClose} title="Factory settings" description="Limits, trust and scheduling for this factory." size="lg" variant="drawer">
      <div className="stack">
        <Segmented<DrawerSection>
          label="Settings"
          value={section ?? 'safety'}
          options={[
            { value: 'safety', label: 'Safety and budget' },
            { value: 'schedule', label: 'Schedule' }
          ]}
          onChange={(next) => navigate({ page: 'factory', id, tab: next })}
        />
        {section === 'safety' ? <FactorySettings draft={draft} /> : null}
        {section === 'schedule' ? <ScheduleTab draft={draft} /> : null}
      </div>
    </Modal>
  )
}
