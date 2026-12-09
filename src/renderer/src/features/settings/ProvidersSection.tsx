import { useCallback, useEffect, useRef, useState } from 'react'
import { isCommandProvider, isProviderAdded, listedProviders, newId } from '@shared/domain-helpers'
import type { ProviderConfig, ProviderView } from '@shared/domain'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Badge } from '@/components/Badge'
import { Icon } from '@/components/Icon'
import { Menu, type MenuItem } from '@/components/Menu'
import { SkeletonBlock } from '@/components/Skeleton'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { useFlipList } from '@/lib/flip'
import { useBusy } from '@/lib/useBusy'
import { orderProviders } from '@/lib/providerOrder'
import { providerStatus } from '@/lib/providerStatus'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { useDoctor } from '@/state/doctor'
import { useProviderTests } from '@/state/providerTests'
import { toast } from '@/state/toasts'
import { ProvidersOverview } from './ProvidersOverview'
import { ProviderEditor } from './ProviderEditor'

const CUSTOM_DESCRIPTION: Record<ProviderConfig['kind'], string> = {
  'anthropic-api': 'A service that speaks the Anthropic API. Needs a key.',
  'openai-compatible': 'Any service that speaks the OpenAI API (hosted or local). Needs the base URL.',
  cli: 'Any command-line tool that reads a prompt and prints an answer.',
  acp: 'Any agent that speaks the Agent Client Protocol over stdio, such as claude-agent-acp or codex-acp.'
}

const CUSTOM_LABEL: Record<ProviderConfig['kind'], string> = {
  'anthropic-api': 'Custom Anthropic-compatible API',
  'openai-compatible': 'Custom OpenAI-compatible API',
  cli: 'Custom CLI tool',
  acp: 'Custom ACP agent'
}

function blankProvider(kind: ProviderConfig['kind']): ProviderConfig {
  const base = {
    id: newId('provider'),
    name: kind === 'cli' ? 'My CLI' : kind === 'acp' ? 'My ACP agent' : kind === 'anthropic-api' ? 'Anthropic (custom)' : 'OpenAI-compatible',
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
  const defaultId = useCatalog((s) => s.settings.data?.defaultProviderId)
  const [selectedId, setSelectedId] = useState<string>()
  const [created, setCreated] = useState<ProviderConfig | null>(null)
  const [dirty, setDirty] = useState(false)
  // Bumped when the user agrees to drop edits, so the editor starts over from what is saved.
  const [resetCount, setResetCount] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const checks = useDoctor((s) => s.checks)
  const loadChecks = useDoctor((s) => s.load)
  const tests = useProviderTests((s) => s.records)
  useEffect(() => {
    void loadChecks()
  }, [loadChecks])
  const onDirtyChange = useCallback((value: boolean) => setDirty(value), [])

  /** Runs `action` at once, or after the user agrees to drop edits that are not saved yet. */
  const guard = async (action: () => void): Promise<void> => {
    if (dirty) {
      const ok = await confirm({
        title: 'Discard unsaved changes?',
        message: 'This provider has edits that are not saved. Switching away loses them.',
        confirmLabel: 'Discard changes',
        danger: true
      })
      if (!ok) return
      setDirty(false)
      setResetCount((n) => n + 1)
    }
    action()
  }

  const upsertProvider = useCatalog((s) => s.upsertProvider)

  const listed = orderProviders(listedProviders(providers))
  const enabledProviders = listed.filter((p) => p.enabled)
  const availableProviders = listed.filter((p) => !p.enabled)
  // Rows glide to their new place when one is switched on or off (or the first of the list changes).
  useFlipList(listRef, [created ? 'new' : '', ...enabledProviders.map((p) => p.id), '|', ...availableProviders.map((p) => p.id)].join(','))

  /** Shipped presets not in the list yet come first, then the blank custom kinds: nothing here repeats a listed provider. */
  const addItems: MenuItem[] = [
    ...providers.filter((p) => !isProviderAdded(p)).map((preset): MenuItem => ({
      id: preset.id,
      label: preset.name,
      description: preset.description,
      icon: isCommandProvider(preset) ? 'terminal' : 'cloud',
      onSelect: () => void guard(() => void addPreset(preset))
    })),
    ...(['anthropic-api', 'openai-compatible', 'cli', 'acp'] as const).map((kind, index): MenuItem => ({
      id: kind,
      label: CUSTOM_LABEL[kind],
      description: CUSTOM_DESCRIPTION[kind],
      icon: kind === 'cli' || kind === 'acp' ? 'terminal' : 'cloud',
      separated: index === 0 && providers.some((p) => !isProviderAdded(p)),
      onSelect: () => void guard(() => setCreated(blankProvider(kind)))
    }))
  ]

  const addPreset = async (preset: ProviderView): Promise<void> => {
    const { hasSecret: _hasSecret, ...config } = preset
    try {
      const saved = await api.providers.save({ ...config, added: true, enabled: true })
      upsertProvider(saved)
      setCreated(null)
      setSelectedId(saved.id)
    } catch (error) {
      toast.error('Could not add the provider', errorMessage(error))
    }
  }

  const toggling = useBusy()
  const setEnabled = async (provider: ProviderView): Promise<void> => {
    const { hasSecret: _hasSecret, ...config } = provider
    try {
      upsertProvider(await api.providers.save({ ...config, enabled: !provider.enabled }))
    } catch (error) {
      toast.error('Could not update the provider', errorMessage(error))
    }
  }

  if (state === 'error' && providers.length === 0) {
    return <ErrorState title="Could not load providers" message={error ?? 'Unknown error'} onRetry={() => void loadProviders()} />
  }
  if (state !== 'ready' && providers.length === 0) return <SkeletonBlock rows={6} label="Loading providers" />

  const selected: (ProviderView | ProviderConfig) | undefined =
    created ?? listed.find((p) => p.id === selectedId) ?? listed[0]

  return (
    <div className="stack">
    <ProvidersOverview />
    <div className="providers">
      <aside className="providers__list" aria-label="Providers">
        <div className="providers__list-head">
          <h2 className="design__heading">Providers</h2>
          <Menu
            label="Add provider"
            icon="plus"
            size="sm"
            align="end"
            items={addItems}
          />
        </div>
        <div ref={listRef} className="providers__groups">
          {created ? (
            <ul>
              <li className="provider-row is-active" data-flip-key="new">
                <span className="provider-row__select">
                  <Icon name={isCommandProvider(created) ? 'terminal' : 'cloud'} size={16} />
                  <span className="provider-row__text">
                    <span className="provider-row__name truncate">{created.name}</span>
                    <span className="provider-row__status">New, not saved yet</span>
                  </span>
                </span>
              </li>
            </ul>
          ) : null}
          {([['Enabled', enabledProviders], ['Available', availableProviders]] as const).map(([title, group]) =>
            group.length > 0 ? (
              <section key={title} className="providers__group" aria-label={`${title} providers`}>
                <h3 className="providers__group-title">{title} <span className="faint">{group.length}</span></h3>
                <ul>
                  {group.map((provider) => {
                    const { ready: usable, label: status } = providerStatus(provider, checks, tests)
                    const active = !created && provider.id === selected?.id
                    const tone = !provider.enabled ? 'off' : usable ? 'ready' : 'warn'
                    return (
                      <li key={provider.id} data-flip-key={provider.id} className={`provider-row${active ? ' is-active' : ''}`}>
                        <button
                          type="button"
                          className="provider-row__select"
                          aria-current={active ? 'true' : undefined}
                          onClick={() => {
                            if (provider.id === selected?.id && !created) return
                            void guard(() => {
                              setCreated(null)
                              setSelectedId(provider.id)
                            })
                          }}
                        >
                          <span className={`provider-row__dot is-${tone}`} aria-hidden="true" />
                          <Icon name={isCommandProvider(provider) ? 'terminal' : 'cloud'} size={16} />
                          <span className="provider-row__text">
                            <span className="provider-row__name truncate">{provider.name}</span>
                            <span className={`provider-row__status${usable ? ' is-ready' : ''}`}>
                              {status}{!isCommandProvider(provider) && provider.models.length > 0 ? ` · ${provider.models.length} model${provider.models.length === 1 ? '' : 's'}` : ''}
                            </span>
                          </span>
                          {defaultId === provider.id ? <Badge>Default</Badge> : null}
                        </button>
                        <button
                          type="button"
                          role="switch"
                          className="switch"
                          aria-checked={provider.enabled}
                          aria-label={`Enable ${provider.name}`}
                          aria-busy={toggling.busy === provider.id || undefined}
                          disabled={toggling.busy === provider.id}
                          onClick={() => void (provider.id === selected?.id ? guard(() => void toggling.run(provider.id, () => setEnabled(provider))) : toggling.run(provider.id, () => setEnabled(provider)))}
                        >
                          <span className="switch__thumb" />
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            ) : null
          )}
        </div>
      </aside>

      <section className="providers__editor" aria-label="Provider settings">
        {selected ? (
          <ProviderEditor
            key={`${selected.id}:${resetCount}`}
            provider={selected}
            isNew={created !== null}
            onDirtyChange={onDirtyChange}
            onSaved={(saved) => {
              setCreated(null)
              setSelectedId(saved.id)
            }}
            onCancelNew={() => setCreated(null)}
            onDeleted={() => {
              setCreated(null)
              setSelectedId(undefined)
            }}
          />
        ) : (
          <EmptyState icon="sparkles" title="No providers" description="Add an API or CLI backend to run factories.">
            <Menu label="Add provider" icon="plus" variant="primary" items={addItems} />
          </EmptyState>
        )}
      </section>
    </div>
    </div>
  )
}
