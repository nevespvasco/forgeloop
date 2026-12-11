import { useState } from 'react'
import { Modal } from '@/components/Modal'
import { Segmented } from '@/components/Fields'
import { navigate } from '@/lib/router'
import { SafetyPanel, type SettingsPart } from './SafetyPanel'
import { SchedulePanel } from './SchedulePanel'
import type { FactoryDraft } from '../useFactoryDraft'

export type DrawerSection = 'safety' | 'schedule'

type Page = SettingsPart | 'schedule'

/** The factory's settings that are not part of setting it up, one part at a time: budget, safety, agents and the schedule (ADR-0092). */
export function SettingsDrawer({ draft, section, onClose }: { draft: FactoryDraft; section: DrawerSection | null; onClose(): void }) {
  const id = draft.factory?.id
  const [part, setPart] = useState<SettingsPart>('budget')
  if (!id) return null
  const page: Page = section === 'schedule' ? 'schedule' : part
  return (
    <Modal open={section !== null} onClose={onClose} title="Factory settings" description="Limits, trust, agents and scheduling for this factory." size="lg" variant="drawer">
      <div className="stack">
        <Segmented<Page>
          label="Settings"
          value={page}
          options={[
            { value: 'budget', label: 'Budget' },
            { value: 'safety', label: 'Safety' },
            { value: 'agents', label: 'Agents' },
            { value: 'schedule', label: 'Schedule' }
          ]}
          onChange={(next) => {
            if (next === 'schedule') return navigate({ page: 'factory', id, tab: 'schedule' })
            setPart(next)
            navigate({ page: 'factory', id, tab: 'safety' })
          }}
        />
        {page === 'schedule' ? <SchedulePanel draft={draft} /> : section ? <SafetyPanel draft={draft} part={page} /> : null}
      </div>
    </Modal>
  )
}
