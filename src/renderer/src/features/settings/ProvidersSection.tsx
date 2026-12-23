import { useCallback, useEffect, useRef, useState } from 'react'
import { isCommandProvider, isProviderAdded, listedProviders, newId } from '@shared/domain-helpers'
import type { ProviderConfig, ProviderView } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { ToggleSwitch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Menu, type MenuItem } from '@/components/Menu'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { useFlipList } from '@/lib/flip'
import { orderProviders } from '@/lib/providerOrder'
import { providerStatus } from '@/lib/providerStatus'
import { useBusy } from '@/lib/useBusy'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { useDoctor } from '@/state/doctor'
import { useProviderTests } from '@/state/providerTests'
import { toast } from '@/state/toasts'
import { DailyLimitsBlock } from './DailyLimitsBlock'
import { useProviderDraft } from './providerDraft'
import { ProviderEditor } from './ProviderEditor'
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
  if (state !== 'ready' && providers.length === 0) return <SkeletonBlock rows={6} label="Loading providers" />
  return (
    <>
      <ProviderList providers={providers} />
      <DailyLimitsBlock />
    </>
  )
}

function ProviderList({ providers }: { providers: ProviderView[] }) {
  const defaultId = useCatalog((s) => s.settings.data?.defaultProviderId)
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
  const listRef = useRef<HTMLDivElement>(null)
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
  // Rows glide to their new place when one is switched on or off (or the first of the list changes).
  useFlipList(listRef, [created ? 'new' : '', ...on.map((p) => p.id), '|', ...off.map((p) => p.id)].join(','))

  const addShipped = async (shipped: ProviderView): Promise<void> => {
    const { hasSecret: _hasSecret, ...config } = shipped
    try {
      const saved = await api.providers.save({ ...config, added: true, enabled: true })
      upsertProvider(saved)
      setCreated(null)
      setSelectedId(saved.id)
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
      onSelect: () => void guard(() => setCreated(blankProvider(kind)))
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

  const selected: ProviderView | ProviderConfig | undefined = created ?? listed.find((p) => p.id === selectedId) ?? listed[0]

  if (!selected) {
    return (
      <section className="settings-block" aria-label="Providers">
        <EmptyState icon="sparkles" title="No providers" description="Factories need a provider to run: an API with a key, or a tool installed on this computer.">
          <Menu label="Add provider" icon="plus" variant="primary" items={addItems} />
        </EmptyState>
      </section>
    )
  }

  return (
    <section className="settings-block" aria-label="Providers">
      <header className="settings-block__head">
        <h2 className="settings-block__title">Providers</h2>
        <Menu label="Add provider" icon="plus" size="sm" align="end" items={addItems} />
      </header>
      <div className="providers">
        <div ref={listRef} className="providers__list">
          {created ? (
            <ul>
              <li className="provider-row is-active" data-flip-key="new">
                <span className="provider-row__select">
                  <span className="provider-row__text">
                    <span className="provider-row__name truncate">{created.name}</span>
                    <span className="provider-row__status">New, not saved yet</span>
                  </span>
                </span>
              </li>
            </ul>
          ) : null}
          {([['On', on], ['Off', off]] as const).map(([title, group]) =>
            group.length > 0 ? (
              <section key={title} className="providers__group" aria-label={`Providers that are ${title.toLowerCase()}`}>
                <h3 className="settings-group-title">{title}</h3>
                <ul>
                  {group.map((provider) => {
                    const { ready, label } = providerStatus(provider, checks, tests)
                    const active = !created && provider.id === selected.id
                    const toggle = (): void => void toggling.run(provider.id, () => setEnabled(provider))
                    return (
                      <li key={provider.id} data-flip-key={provider.id} className={`provider-row${active ? ' is-active' : ''}`}>
                        <button
                          type="button"
                          className="provider-row__select"
                          aria-current={active ? 'true' : undefined}
                          onClick={() => {
                            if (active) return
                            void guard(() => {
                              setCreated(null)
                              setSelectedId(provider.id)
                            })
                          }}
                        >
                          <span className="provider-row__text">
                            <span className="provider-row__name">
                              <span className="truncate">{provider.name}</span>
                              {defaultId === provider.id ? <Badge>Default</Badge> : null}
                            </span>
                            {provider.enabled ? (
                              <span className={`provider-row__status ${ready ? 'is-ready' : 'is-warn'}`}>
                                <Icon name={ready ? 'checkCircle' : 'alert'} size={12} />
                                {label}
                              </span>
                            ) : null}
                          </span>
                        </button>
                        <ToggleSwitch checked={provider.enabled} aria-label={`Use ${provider.name}`} aria-busy={toggling.busy === provider.id || undefined} disabled={toggling.busy === provider.id} onChange={toggle} />
                      </li>
                    )
                  })}
                </ul>
              </section>
            ) : null
          )}
        </div>

        <section className="providers__editor" aria-label="Provider settings">
          <ProviderEditor
            key={`${selected.id}:${resetCount}`}
            provider={selected}
            isNew={created !== null}
            onUnsavedChange={onUnsavedChange}
            onSaved={(saved) => {
              setCreated(null)
              setSelectedId(saved.id)
            }}
            onCancelNew={() => {
              useProviderDraft.getState().clear()
              setCreated(null)
            }}
            onDeleted={() => {
              useProviderDraft.getState().clear()
              setCreated(null)
              setSelectedId(undefined)
            }}
          />
        </section>
      </div>
    </section>
  )
}
