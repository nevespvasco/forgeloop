import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { isCommandProvider, isProviderAdded, listedProviders, newId } from '@shared/domain-helpers'
import type { ProviderConfig, ProviderView } from '@shared/domain'
import { api } from '@/api'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { ToggleSwitch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Menu, type MenuItem } from '@/components/Menu'
import { Row, Rows, RowsHeading } from '@/components/Rows'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { tightestSummary } from '@/lib/allowance'
import { useMinuteNow } from '@/features/usage/useMinuteNow'
import { useAsync } from '@/lib/hooks'
import { orderProviders } from '@/lib/providerOrder'
import { providerStatus } from '@/lib/providerStatus'
import { useBusy } from '@/lib/useBusy'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { useDoctor } from '@/state/doctor'
import { useProviderTests } from '@/state/providerTests'
import { useRuns } from '@/state/runs'
import { toast } from '@/state/toasts'
import { DailyLimits, dailyLimitsSummary } from './DailyLimits'
import { useProviderDraft } from './providerDraft'
import { ProviderEditor } from './ProviderEditor'
import { SettingsActions, SettingsPane, SettingsSplit } from './SettingsFrame'
import { useSettingsTarget } from './settingsTarget'
import { useFlushOnLeave } from './unsaved'

/** The kinds someone can add by hand, after the shipped ones. */
const CUSTOM: readonly { kind: ProviderConfig['kind']; label: string; description: string }[] = [
  { kind: 'anthropic-api', label: 'Other Anthropic-style API', description: 'A service that speaks the Anthropic API. Needs a key.' },
  { kind: 'openai-compatible', label: 'Other OpenAI-style API', description: 'Hosted or local. Needs its address.' },
  { kind: 'cli', label: 'Command-line tool', description: 'Any tool that reads a prompt and prints an answer.' },
  { kind: 'acp', label: 'Agent (ACP)', description: 'Any agent that speaks the Agent Client Protocol.' }
]

const NEW_NAME: Record<ProviderConfig['kind'], string> = { cli: 'My CLI', acp: 'My ACP agent', 'anthropic-api': 'Anthropic (custom)', 'openai-compatible': 'OpenAI-compatible' }

function blankProvider(kind: ProviderConfig['kind']): ProviderConfig {
  const base = {
    id: newId('provider'),
    name: NEW_NAME[kind],
    kind,
    enabled: true,
    description: '',
    defaultModel: '',
    models: [],
    requiresKey: true,
    args: [],
    promptVia: 'stdin' as const,
    timeoutSec: 900,
    builtin: false
  }
  if (kind === 'anthropic-api') return { ...base, baseUrl: 'https://api.anthropic.com' }
  if (kind === 'openai-compatible') return { ...base, baseUrl: '' }
  return { ...base, command: '', requiresKey: false }
}

export function ProvidersSection() {
  const { data: providers, state, error } = useCatalog((s) => s.providers)
  const loadProviders = useCatalog((s) => s.loadProviders)
  if (state === 'error' && providers.length === 0) {
    return <ErrorState title="Could not load providers" message={error ?? 'Unknown error'} onRetry={() => void loadProviders()} />
  }
  if (state !== 'ready' && providers.length === 0) return <div className="page__body"><SkeletonBlock rows={6} label="Loading providers" /></div>
  return <ProviderList providers={providers} />
}

/** The tightest window of each provider that has one, for its row. The rest is on its Limits tab and on Usage. */
function useTightest(providers: ProviderView[]): ReadonlyMap<string, { text: string; level: string }> {
  const finished = useRuns((s) => s.finishedTick)
  const { data } = useAsync(() => api.spend.allowance(), [finished, providers])
  const now = useMinuteNow()
  return new Map((data ?? []).flatMap((a) => {
    const summary = tightestSummary(a, now)
    return summary ? [[a.providerId, summary] as const] : []
  }))
}

function ProviderList({ providers }: { providers: ProviderView[] }) {
  const settings = useCatalog((s) => s.settings.data)
  const defaultId = settings?.defaultProviderId
  const upsertProvider = useCatalog((s) => s.upsertProvider)
  // Edits left behind on an earlier visit open first.
  const [created, setCreated] = useState<ProviderConfig | null>(() => {
    const kept = useProviderDraft.getState().draft
    return kept?.isNew ? kept.config : null
  })
  const [selectedId, setSelectedId] = useState<string | undefined>(() => useProviderDraft.getState().draft?.config.id)
  const unsaved = useRef({ edits: false, key: false })
  // Bumped when the person agrees to drop edits, so the editor starts over from what is saved.
  const [resetCount, setResetCount] = useState(0)
  const [toLimits] = useState(() => useSettingsTarget.getState().limits)
  useEffect(() => useSettingsTarget.getState().clear(), [])
  const [open, setOpen] = useState<'provider' | 'limits'>(toLimits ? 'limits' : 'provider')
  const [showing, setShowing] = useState<'list' | 'detail'>(toLimits ? 'detail' : 'list')
  const show = (next: 'provider' | 'limits'): void => {
    setOpen(next)
    setShowing('detail')
  }
  const tightest = useTightest(providers)
  const checks = useDoctor((s) => s.checks)
  const loadChecks = useDoctor((s) => s.load)
  const tests = useProviderTests((s) => s.records)
  useEffect(() => {
    void loadChecks()
  }, [loadChecks])
  const onUnsavedChange = useCallback((next: { edits: boolean; key: boolean }): void => {
    unsaved.current = next
  }, [])
  useFlushOnLeave(() => {
    if (unsaved.current.key) toast.warning('The API key was not saved', 'You left Providers before pressing “Save and test key”.')
  })

  /** Runs `action` at once, or after the person agrees to drop what is not saved yet. */
  const guard = async (action: () => void): Promise<void> => {
    const { edits, key } = unsaved.current
    if (edits || key) {
      const ok = await confirm({
        title: 'Discard unsaved changes?',
        message: edits ? 'This provider has edits that are not saved. Switching away loses them.' : 'You typed an API key that is not saved. Switching away loses it.',
        confirmLabel: 'Discard changes',
        danger: true
      })
      if (!ok) return
      useProviderDraft.getState().clear()
      unsaved.current = { edits: false, key: false }
      setResetCount((n) => n + 1)
    }
    action()
  }

  const listed = orderProviders(listedProviders(providers))
  const on = listed.filter((p) => p.enabled)
  const off = listed.filter((p) => !p.enabled)

  const addShipped = async (shipped: ProviderView): Promise<void> => {
    const { hasSecret: _hasSecret, ...config } = shipped
    try {
      const saved = await api.providers.save({ ...config, added: true, enabled: true })
      upsertProvider(saved)
      setCreated(null)
      setSelectedId(saved.id)
      show('provider')
    } catch (error) {
      toast.error('Could not add the provider', errorMessage(error))
    }
  }

  /** Shipped providers not in the list yet come first, then the blank kinds: nothing here repeats a listed provider. */
  const notAdded = providers.filter((p) => !isProviderAdded(p))
  const addItems: MenuItem[] = [
    ...notAdded.map((shipped): MenuItem => ({
      id: shipped.id,
      label: shipped.name,
      description: shipped.description,
      icon: isCommandProvider(shipped) ? 'terminal' : 'cloud',
      onSelect: () => void guard(() => void addShipped(shipped))
    })),
    ...CUSTOM.map(({ kind, label, description }, index): MenuItem => ({
      id: kind,
      label,
      description,
      icon: kind === 'cli' || kind === 'acp' ? 'terminal' : 'cloud',
      separated: index === 0 && notAdded.length > 0,
      onSelect: () => void guard(() => {
        setCreated(blankProvider(kind))
        show('provider')
      })
    }))
  ]

  const toggling = useBusy()
  const setEnabled = async (provider: ProviderView): Promise<void> => {
    const { hasSecret: _hasSecret, ...config } = provider
    try {
      upsertProvider(await api.providers.save({ ...config, enabled: !provider.enabled }))
    } catch (error) {
      toast.error('Could not update the provider', errorMessage(error))
    }
  }

  const current = listed.find((p) => p.id === selectedId) ?? listed[0]
  const selected: ProviderView | ProviderConfig | undefined = created ?? current

  const row = (provider: ProviderView): ReactNode => {
    const { ready, label } = providerStatus(provider, checks, tests)
    const active = open === 'provider' && !created && provider.id === selected?.id
    const limit = tightest.get(provider.id)
    return (
      <Row
        key={provider.id}
        icon={<Icon name={isCommandProvider(provider) ? 'terminal' : 'cloud'} size={16} />}
        title={provider.name}
        selected={active}
        sub={
          provider.enabled ? (
            <>
              {ready && limit ? null : <span className={ready ? undefined : 'is-warn'}>{label}{limit ? ' · ' : ''}</span>}
              {limit ? <span className={limit.level === 'ok' ? undefined : `is-${limit.level}`}>{limit.text}</span> : null}
            </>
          ) : undefined
        }
        end={defaultId === provider.id ? 'Default' : undefined}
        actions={<ToggleSwitch checked={provider.enabled} aria-label={`Use ${provider.name}`} aria-busy={toggling.busy === provider.id || undefined} disabled={toggling.busy === provider.id} onChange={() => {
              // The order follows the switches: keep the open editor on its provider, with what is typed in it.
              if (current) setSelectedId(current.id)
              void toggling.run(provider.id, () => setEnabled(provider))
            }} />}
        onSelect={() => {
          // The editor of the selected one is still there behind the limits.
          if (!created && provider.id === selected?.id) return show('provider')
          void guard(() => {
            setCreated(null)
            setSelectedId(provider.id)
            show('provider')
          })
        }}
      />
    )
  }

  return (
    <>
      <SettingsActions><Menu label="Add provider" icon="plus" align="end" items={addItems} /></SettingsActions>
      <SettingsSplit
        name="providers"
        detailLabel="Provider settings"
        showing={showing}
        onBack={() => setShowing('list')}
        detail={
          <>
            {selected ? (
              <ProviderEditor
                key={`${selected.id}:${resetCount}`}
                hidden={open !== 'provider'}
                provider={selected}
                status={created || !current ? undefined : providerStatus(current, checks, tests)}
                isNew={created !== null}
                onUnsavedChange={onUnsavedChange}
                onSaved={(saved) => {
                  setCreated(null)
                  setSelectedId(saved.id)
                }}
                onCancelNew={() => {
                  useProviderDraft.getState().clear()
                  setCreated(null)
                  setShowing('list')
                }}
                onDeleted={() => {
                  useProviderDraft.getState().clear()
                  setCreated(null)
                  setSelectedId(undefined)
                  setShowing('list')
                }}
              />
            ) : open === 'provider' ? (
              <EmptyState icon="sparkles" title="No providers" description="Factories need a provider to run: an API with a key, or a tool installed on this computer." />
            ) : null}
            {open === 'limits' ? (
              <SettingsPane title="Daily limits" sub="For all providers together, counted from midnight. A run is refused once a limit is reached.">
                <DailyLimits />
              </SettingsPane>
            ) : null}
          </>
        }
      >
        <div className="pane__scroll">
          {created ? (
            <Rows label="New provider">
              <Row title={created.name} sub="New, not saved yet" icon={<Icon name="plus" size={16} />} selected={open === 'provider'} onSelect={() => show('provider')} />
            </Rows>
          ) : null}
          {([['On', on, 'Providers that are on'], ['Available', off, 'Providers that are off']] as const).map(([title, group, label]) =>
            group.length > 0 ? (
              <section key={title} aria-label={label}>
                <RowsHeading count={group.length}>{title}</RowsHeading>
                <Rows label={label}>{group.map(row)}</Rows>
              </section>
            ) : null
          )}
          {listed.length === 0 && !created ? <p className="settings-note">No providers. Factories need one to run: use Add provider.</p> : null}
          <section aria-label="All providers together">
            <RowsHeading>All providers together</RowsHeading>
            <Rows label="All providers together">
              <Row title="Daily limits" sub={dailyLimitsSummary(settings ?? undefined)} icon={<Icon name="barChart" size={16} />} selected={open === 'limits'} onSelect={() => show('limits')} />
            </Rows>
          </section>
        </div>
      </SettingsSplit>
    </>
  )
}
