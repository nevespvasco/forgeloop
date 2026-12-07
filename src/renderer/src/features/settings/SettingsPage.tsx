import { PageHeader } from '@/components/PageHeader'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { useDocumentTitle } from '@/lib/hooks'
import { navigate, type SettingsSection } from '@/lib/router'
import { summarizeChecks, useDoctor } from '@/state/doctor'
import { AboutSection } from './AboutSection'
import { NewFactoriesSection } from './NewFactoriesSection'
import { ContextSection } from './ContextSection'
import { GeneralSection } from './GeneralSection'
import { IntegrationsSection } from './IntegrationsSection'
import { ModelsSection } from './ModelsSection'
import { ProvidersSection } from './ProvidersSection'
import { SetupSection } from './SetupSection'
import { SkillsSection } from './SkillsSection'
import './settings.css'

export function SettingsPage({ section = 'providers' }: { section?: SettingsSection }) {
  useDocumentTitle('Settings · Forgeloop')
  const checks = useDoctor((s) => s.checks)
  const problems = summarizeChecks(checks).fail
  const sections: readonly TabItem<SettingsSection>[] = [
    // Ordered as a first run goes: connect, choose what runs, set the defaults, then app preferences and upkeep.
    { id: 'providers', label: 'Providers' },
    { id: 'models', label: 'Models' },
    { id: 'integrations', label: 'Integrations' },
    { id: 'skills', label: 'Skills' },
    { id: 'context', label: 'Context' },
    { id: 'new-factories', label: 'New factories' },
    { id: 'general', label: 'General' },
    { id: 'setup', label: 'Setup', badge: problems || undefined },
    { id: 'about', label: 'About' }
  ]
  return (
    <div className="page">
      <PageHeader title="Settings" subtitle="AI backends, which model each step uses, GitHub and Notion, skills, what files reach the model, defaults for new factories, appearance and autonomy, setup and storage.">
        <div className="settings__tabs">
          <Tabs<SettingsSection>
            label="Settings sections"
            idPrefix="settings"
            tabs={sections}
            value={section}
            onChange={(next) => navigate({ page: 'settings', section: next }, { replace: true })}
          />
        </div>
      </PageHeader>
      <div className="page__inner settings-page" {...tabPanelProps('settings', section)}>
        {section === 'providers' ? <ProvidersSection /> : null}
        {section === 'models' ? <ModelsSection /> : null}
        {section === 'integrations' ? <IntegrationsSection /> : null}
        {section === 'skills' ? <SkillsSection /> : null}
        {section === 'context' ? <ContextSection /> : null}
        {section === 'new-factories' ? <NewFactoriesSection /> : null}
        {section === 'general' ? <GeneralSection /> : null}
        {section === 'setup' ? <SetupSection /> : null}
        {section === 'about' ? <AboutSection /> : null}
      </div>
    </div>
  )
}
