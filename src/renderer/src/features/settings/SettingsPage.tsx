import { PageHeader } from '@/components/PageHeader'
import { Icon, type IconName } from '@/components/Icon'
import { Link } from '@/components/Link'
import { useDocumentTitle } from '@/lib/hooks'
import type { SettingsSection } from '@/lib/router'
import { summarizeChecks, useDoctor } from '@/state/doctor'
import { GeneralSection } from './GeneralSection'
import { IntegrationsSection } from './IntegrationsSection'
import { ModelsSection } from './ModelsSection'
import { ProvidersSection } from './ProvidersSection'
import { RunsSection } from './RunsSection'
import { SkillsSection } from './SkillsSection'
import './settings.css'

const SECTIONS: readonly { id: SettingsSection; label: string; icon: IconName }[] = [
  { id: 'providers', label: 'Providers', icon: 'key' },
  { id: 'models', label: 'Models', icon: 'sparkles' },
  { id: 'integrations', label: 'Integrations', icon: 'branch' },
  { id: 'skills', label: 'Skills', icon: 'bookmark' },
  { id: 'runs', label: 'Runs', icon: 'play' },
  { id: 'general', label: 'General', icon: 'sliders' }
]

/** A list of six sections beside the one that is open (ADR-0177). In a narrow window the list becomes a row above it. */
export function SettingsPage({ section = 'providers' }: { section?: SettingsSection }) {
  useDocumentTitle('Settings · Forgeloop')
  const problems = summarizeChecks(useDoctor((s) => s.checks)).fail
  return (
    <div className="page">
      <PageHeader title="Settings" />
      <div className="page__inner settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map((item) => (
            <Link key={item.id} to={{ page: 'settings', section: item.id }} className={`settings-nav__link${item.id === section ? ' is-active' : ''}`} aria-current={item.id === section ? 'page' : undefined}>
              <Icon name={item.icon} size={16} />
              <span>{item.label}</span>
              {item.id === 'general' && problems > 0 ? <span className="settings-nav__count" aria-label={`${problems} to fix`}>{problems}</span> : null}
            </Link>
          ))}
        </nav>
        <div className="settings-page" role="region" aria-label={SECTIONS.find((item) => item.id === section)?.label}>
          {section === 'providers' ? <ProvidersSection /> : null}
          {section === 'models' ? <ModelsSection /> : null}
          {section === 'integrations' ? <IntegrationsSection /> : null}
          {section === 'skills' ? <SkillsSection /> : null}
          {section === 'runs' ? <RunsSection /> : null}
          {section === 'general' ? <GeneralSection /> : null}
        </div>
      </div>
    </div>
  )
}
