import { useEffect, type ReactNode } from 'react'
import type { IntegrationKind, Settings } from '@shared/domain'
import { Callout } from '@/components/Callout'
import { ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { SettingsBlock } from '@/components/SettingsList'
import { SkeletonBlock } from '@/components/Skeleton'
import { INTEGRATIONS, cardState } from '@/lib/integrations'
import { useIntegrations } from '@/state/integrations'
import { saveSettings } from '@/state/theme'
import { GithubPanel, LinearPanel, NotionPanel, ObsidianPanel, SlackPanel, TypesafePanel } from './integrationPanels'
import { IntegrationRow } from './IntegrationRow'
import { useKeyStorage } from './keyStorage'
import { QualityRow } from './QualityRow'
import { SettingsGate } from './SettingsGate'

export function IntegrationsSection() {
  return <SettingsGate>{(settings) => <Integrations settings={settings} />}</SettingsGate>
}

/** One list; each integration is switched on and set up in its own row. */
function Integrations({ settings }: { settings: Settings }) {
  const { statuses, state, error, load } = useIntegrations()
  const storage = useKeyStorage()
  useEffect(() => {
    void load()
  }, [load])

  const { integrations } = settings
  const setter = <K extends IntegrationKind>(kind: K) => async (patch: Partial<Settings['integrations'][K]>): Promise<void> => {
    if (await saveSettings({ integrations: { ...integrations, [kind]: { ...integrations[kind], ...patch } } })) void load()
  }
  const statusOf = (kind: IntegrationKind) => statuses.find((s) => s.kind === kind)
  const panels: Record<IntegrationKind, () => ReactNode> = {
    github: () => <GithubPanel value={integrations.github} status={statusOf('github')} set={setter('github')} />,
    notion: () => <NotionPanel value={integrations.notion} status={statusOf('notion')} set={setter('notion')} />,
    linear: () => <LinearPanel value={integrations.linear} status={statusOf('linear')} set={setter('linear')} />,
    obsidian: () => <ObsidianPanel value={integrations.obsidian} status={statusOf('obsidian')} set={setter('obsidian')} />,
    slack: () => <SlackPanel status={statusOf('slack')} />,
    typesafe: () => <TypesafePanel value={integrations.typesafe} status={statusOf('typesafe')} set={setter('typesafe')} />
  }
  const planned = INTEGRATIONS.filter((entry) => !entry.kind).map((entry) => entry.name)
  // Until the first answer nothing is known about any of them: a placeholder instead of a state that may not be true.
  const pending = statuses.length === 0 && (state === 'idle' || state === 'loading')

  return (
    <SettingsBlock title="Integrations" description="Off until you turn them on. Nothing is posted until you confirm it." className="integrations">
      {storage.weak || storage.unavailable ? (
        <Callout tone={storage.unavailable ? 'danger' : 'warning'} role="note" icon={<Icon name="alert" size={16} />}>
          {storage.unavailable ? 'Secure storage is not available on this computer, so tokens cannot be saved.' : 'This computer has no OS keychain, so saved tokens are only lightly protected.'}
        </Callout>
      ) : null}
      {state === 'error' ? <ErrorState compact title="Could not check your integrations" message={error ?? 'Unknown error'} onRetry={() => void load()} /> : null}
      {pending ? (
        <SkeletonBlock rows={5} label="Checking your integrations" />
      ) : (
        <ul className="integration-list">
          {INTEGRATIONS.map((entry) => {
            const { kind } = entry
            if (!kind) return null
            const status = statusOf(kind)
            const on = integrations[kind].enabled
            const ready = cardState(entry, status) === 'connected'
            return (
              <IntegrationRow
                key={entry.id}
                icon={entry.icon}
                name={entry.name}
                description={entry.description}
                badge={!on || !status ? undefined : ready ? { tone: 'success', label: status.account ? `Connected as ${status.account}` : 'Set up' } : { tone: 'warning', label: 'Setup needed' }}
                toggle={{ on, set: (enabled) => void setter(kind)({ enabled }) }}
              >
                {panels[kind]()}
              </IntegrationRow>
            )
          })}
          <QualityRow />
        </ul>
      )}
      {planned.length > 0 ? <p className="field__hint">Planned: {planned.join(', ')}.</p> : null}
    </SettingsBlock>
  )
}
