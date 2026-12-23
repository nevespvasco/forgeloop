import { useState } from 'react'
import { PageHeader } from '@/components/PageHeader'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { useDocumentTitle } from '@/lib/hooks'
import { navigate, type SettingsSection } from '@/lib/router'
import { summarizeChecks, useDoctor } from '@/state/doctor'
import { GeneralSection } from './GeneralSection'
import { IntegrationsSection } from './IntegrationsSection'
import { ModelsSection } from './ModelsSection'
import { ProvidersSection } from './ProvidersSection'
import { RunsSection } from './RunsSection'
import { SettingsActionsSlot } from './SettingsFrame'
import { SkillsSection } from './SkillsSection'
import './settings.css'

/** Six sections as tabs in the header (ADR-0177); the open one fills the window. */
export function SettingsPage({ section = 'providers' }: { section?: SettingsSection }) {
  useDocumentTitle('Settings · Forgeloop')
  const problems = summarizeChecks(useDoctor((s) => s.checks)).fail
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const tabs: readonly TabItem<SettingsSection>[] = [
    { id: 'providers', label: 'Providers' },
    { id: 'models', label: 'Models' },
    { id: 'integrations', label: 'Integrations' },
    { id: 'skills', label: 'Skills' },
    { id: 'runs', label: 'Runs' },
    // Setup problems are explained there.
    { id: 'general', label: 'General', badge: problems, badgeLabel: `${problems} to fix`, attention: true }
  ]
  return (
    <div className="page">
      <PageHeader title="Settings" actions={<span ref={setSlot} className="settings-actions" />}>
        <Tabs label="Settings sections" idPrefix="settings" tabs={tabs} value={section} onChange={(next) => navigate({ page: 'settings', section: next })} />
      </PageHeader>
      <SettingsActionsSlot value={slot}>
        <div className="settings-section" {...tabPanelProps('settings', section)}>
          {section === 'providers' ? <ProvidersSection /> : null}
          {section === 'models' ? <ModelsSection /> : null}
          {section === 'integrations' ? <IntegrationsSection /> : null}
          {section === 'skills' ? <SkillsSection /> : null}
          {section === 'runs' ? <RunsSection /> : null}
          {section === 'general' ? <GeneralSection /> : null}
        </div>
      </SettingsActionsSlot>
    </div>
  )
}
