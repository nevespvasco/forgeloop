import { useEffect, useState, type ReactNode } from 'react'
import type { IntegrationKind, Settings } from '@shared/domain'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { ErrorState } from '@/components/EmptyState'
import { ToggleSwitch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Row, Rows, RowsHeading } from '@/components/Rows'
import { SkeletonBlock } from '@/components/Skeleton'
import { INTEGRATIONS, cardState } from '@/lib/integrations'
import { useIntegrations } from '@/state/integrations'
import { saveSettings } from '@/state/theme'
import { GithubPanel, LinearPanel, NotionPanel, ObsidianPanel, SlackPanel, TypesafePanel } from './integrationPanels'
import { useKeyStorage } from './keyStorage'
import { QUALITY_TEXT, QualityPane } from './QualityPane'
import { SettingsPane, SettingsSplit } from './SettingsFrame'
import { SettingsGate } from './SettingsGate'
import { QUALITY_STATE, useQuality } from './useQuality'

/** What the right pane shows: an integration, or the code quality server. */
type Selected = IntegrationKind | 'quality'

export function IntegrationsSection() {
  return <SettingsGate>{(settings) => <Integrations settings={settings} />}</SettingsGate>
}

/** A list with a switch each, and the settings of the selected one beside it. */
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
  const quality = useQuality()
  const planned = INTEGRATIONS.filter((entry) => !entry.kind).map((entry) => entry.name)
  // Until the first answer nothing is known about any of them: a placeholder instead of a state that may not be true.
  const pending = statuses.length === 0 && (state === 'idle' || state === 'loading')

  const entries = INTEGRATIONS.flatMap((entry) => (entry.kind ? [{ ...entry, kind: entry.kind }] : []))
  const isOn = (kind: IntegrationKind): boolean => integrations[kind].enabled
  const on = entries.filter((e) => isOn(e.kind))
  const off = entries.filter((e) => !isOn(e.kind))
  const [chosen, setChosen] = useState<Selected>()
  const selected = chosen ?? on[0]?.kind ?? 'github'
  const [showing, setShowing] = useState<'list' | 'detail'>('list')
  // Panels already opened stay in the page while they are hidden, so a half-typed token is not lost by looking at another one.
  const [visited, setVisited] = useState<ReadonlySet<Selected>>(new Set())
  const choose = (next: Selected): void => {
    setVisited((v) => new Set([...v, selected, next]))
    setChosen(next)
    setShowing('detail')
  }

  if (pending) return <div className="page__body"><SkeletonBlock rows={5} label="Checking your integrations" /></div>

  const storageWarning = storage.weak || storage.unavailable ? (
    <Callout tone={storage.unavailable ? 'danger' : 'warning'} role="note" icon={<Icon name="alert" size={16} />}>
      {storage.unavailable ? 'Secure storage is not available on this computer, so tokens cannot be saved.' : 'This computer has no OS keychain, so saved tokens are only lightly protected.'}
    </Callout>
  ) : null

  const stateOf = (entry: (typeof entries)[number]): { label: string; warn: boolean } | undefined => {
    const status = statusOf(entry.kind)
    if (!isOn(entry.kind) || !status) return undefined
    if (cardState(entry, status) !== 'connected') return { label: 'Setup needed', warn: true }
    return { label: status.account ? `Connected as ${status.account}` : 'Set up', warn: false }
  }

  const row = (entry: (typeof entries)[number]): ReactNode => {
    const now = stateOf(entry)
    return (
      <Row
        key={entry.id}
        icon={<Icon name={entry.icon} size={16} />}
        title={entry.name}
        sub={now ? <span className={now.warn ? 'is-warn' : undefined}>{now.label}</span> : isOn(entry.kind) ? undefined : entry.description}
        selected={selected === entry.kind}
        onSelect={() => choose(entry.kind)}
        actions={
          <ToggleSwitch
            checked={isOn(entry.kind)}
            aria-label={`Use ${entry.name}`}
            onChange={(enabled) => {
              void setter(entry.kind)({ enabled })
              // Something just switched on almost always needs a key next.
              if (enabled) choose(entry.kind)
              else setChosen(selected)
            }}
          />
        }
      />
    )
  }
  const qualityState = quality.state ? QUALITY_STATE[quality.state] : undefined

  return (
    <SettingsSplit
      name="integrations"
      detailLabel="Integration settings"
      showing={showing}
      onBack={() => setShowing('list')}
      detail={
        <>
          {entries.filter((e) => e.kind === selected || visited.has(e.kind)).map((entry) => (
            <SettingsPane key={entry.id} hidden={entry.kind !== selected} title={entry.name} sub={entry.description}>
              <div className="pane__scroll">
                <div className="pane__body settings-form">
                  {isOn(entry.kind) ? (
                    <>
                      {storageWarning}
                      {panels[entry.kind]()}
                    </>
                  ) : (
                    <>
                      <p className="muted">Off. Nothing is read or sent until you turn it on.</p>
                      <div><Button variant="primary" onClick={() => void setter(entry.kind)({ enabled: true })}>Turn on {entry.name}</Button></div>
                    </>
                  )}
                </div>
              </div>
            </SettingsPane>
          ))}
          {selected === 'quality' ? (
            <SettingsPane title="Code quality" sub={QUALITY_TEXT}>
              <div className="pane__scroll"><div className="pane__body settings-form"><QualityPane quality={quality} /></div></div>
            </SettingsPane>
          ) : null}
        </>
      }
    >
      <div className="pane__scroll">
        <p className="settings-note">Off until you turn them on. Nothing is posted until you confirm it.</p>
        {state === 'error' ? <ErrorState compact title="Could not check your integrations" message={error ?? 'Unknown error'} onRetry={() => void load()} /> : null}
        {([['On', on, 'Integrations that are on'], ['Available', off, 'Integrations that are off']] as const).map(([title, group, label]) =>
          group.length > 0 ? (
            <section key={title} aria-label={label}>
              <RowsHeading count={group.length}>{title}</RowsHeading>
              <Rows label={label}>{group.map(row)}</Rows>
            </section>
          ) : null
        )}
        <section aria-label="On this computer">
          <RowsHeading>On this computer</RowsHeading>
          <Rows label="On this computer">
            <Row icon={<Icon name="shield" size={16} />} title="Code quality" sub={qualityState ? <span className={qualityState.warn ? 'is-warn' : undefined}>{qualityState.label}</span> : quality.status.error ? <span className="is-warn">Could not check</span> : undefined} selected={selected === 'quality'} onSelect={() => choose('quality')} />
          </Rows>
        </section>
        {planned.length > 0 ? <p className="settings-note">Planned: {planned.join(', ')}.</p> : null}
      </div>
    </SettingsSplit>
  )
}
