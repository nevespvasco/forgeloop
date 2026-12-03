import { useState } from 'react'
import { isProviderAdded, listedProviders, newId } from '@shared/domain-helpers'
import type { ProviderConfig, ProviderView } from '@shared/domain'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Badge } from '@/components/Badge'
import { Icon } from '@/components/Icon'
import { Menu, type MenuItem } from '@/components/Menu'
import { SkeletonBlock } from '@/components/Skeleton'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { ProviderEditor } from './ProviderEditor'

const CUSTOM_LABEL: Record<ProviderConfig['kind'], string> = {
  'anthropic-api': 'Custom Anthropic-compatible API',
  'openai-compatible': 'Custom OpenAI-compatible API',
  cli: 'Custom CLI tool'
}

function blankProvider(kind: ProviderConfig['kind']): ProviderConfig {
  const base = {
    id: newId('provider'),
    name: kind === 'cli' ? 'My CLI' : kind === 'anthropic-api' ? 'Anthropic (custom)' : 'OpenAI-compatible',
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
  if (kind === 'openai-compatible') return { ...base, baseUrl: 'http://localhost:11434/v1', requiresKey: false }
  return { ...base, command: '', requiresKey: false }
}

export function ProvidersSection() {
  const { data: providers, state, error } = useCatalog((s) => s.providers)
  const loadProviders = useCatalog((s) => s.loadProviders)
  const defaultId = useCatalog((s) => s.settings.data?.defaultProviderId)
  const [selectedId, setSelectedId] = useState<string>()
  const [created, setCreated] = useState<ProviderConfig | null>(null)

  const upsertProvider = useCatalog((s) => s.upsertProvider)

  const listed = listedProviders(providers)

  /** Shipped presets not in the list yet come first, then the blank custom kinds: nothing here repeats a listed provider. */
  const addItems: MenuItem[] = [
    ...providers.filter((p) => !isProviderAdded(p)).map((preset): MenuItem => ({
      id: preset.id,
      label: preset.name,
      icon: preset.kind === 'cli' ? 'terminal' : 'cloud',
      onSelect: () => void addPreset(preset)
    })),
    ...(['anthropic-api', 'openai-compatible', 'cli'] as const).map((kind, index): MenuItem => ({
      id: kind,
      label: CUSTOM_LABEL[kind],
      icon: kind === 'cli' ? 'terminal' : 'cloud',
      separated: index === 0 && providers.some((p) => !isProviderAdded(p)),
      onSelect: () => setCreated(blankProvider(kind))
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
        <ul>
          {created ? (
            <li className="provider-row is-active">
              <span className="provider-row__select">
                <Icon name={created.kind === 'cli' ? 'terminal' : 'cloud'} size={16} />
                <span className="provider-row__text">
                  <span className="provider-row__name truncate">{created.name}</span>
                  <span className="provider-row__status">New, not saved yet</span>
                </span>
              </span>
            </li>
          ) : null}
          {listed.map((provider) => {
            const usable = isProviderUsable(provider)
            const active = !created && provider.id === selected?.id
            const status = usable
              ? 'Ready'
              : !provider.enabled
                ? 'Disabled'
                : provider.kind === 'cli'
                  ? 'No command set'
                  : 'No API key'
            return (
              <li key={provider.id} className={`provider-row${active ? ' is-active' : ''}`}>
                <button
                  type="button"
                  className="provider-row__select"
                  aria-current={active ? 'true' : undefined}
                  onClick={() => {
                    setCreated(null)
                    setSelectedId(provider.id)
                  }}
                >
                  <Icon name={provider.kind === 'cli' ? 'terminal' : 'cloud'} size={16} />
                  <span className="provider-row__text">
                    <span className="provider-row__name truncate">{provider.name}</span>
                    <span className={`provider-row__status${usable ? ' is-ready' : ''}`}>{status}</span>
                  </span>
                  {defaultId === provider.id ? <Badge>Default</Badge> : null}
                </button>
                <button
                  type="button"
                  role="switch"
                  className="switch"
                  aria-checked={provider.enabled}
                  aria-label={`Enable ${provider.name}`}
                  onClick={() => void setEnabled(provider)}
                >
                  <span className="switch__thumb" />
                </button>
              </li>
            )
          })}
        </ul>
      </aside>

      <section className="providers__editor" aria-label="Provider settings">
        {selected ? (
          <ProviderEditor
            key={`${selected.id}:${selected.enabled}`}
            provider={selected}
            isNew={created !== null}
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
  )
}
