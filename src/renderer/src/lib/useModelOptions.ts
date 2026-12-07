import { isCommandProvider } from '@shared/domain-helpers'
import { useCallback, useEffect } from 'react'
import { useProviderModels } from '@/state/providerModels'
import { mergeModels, modelListKey } from './providerModels'

interface Source {
  id: string
  kind: string
  baseUrl?: string
  requiresKey: boolean
  hasSecret?: boolean
  models: readonly string[]
}

export interface ModelOptions {
  /** Detected models plus the provider's saved suggestions, without duplicates. */
  options: string[]
  /** Only what the endpoint reported. */
  detected: string[]
  loading: boolean
  /** Why detection did not happen (no key yet, unreachable...), when it did not. */
  message?: string
  refresh(): void
}

/**
 * The models to offer for a saved provider: what its own endpoint reports, merged with the suggestions saved on it.
 * Pass `undefined` (or a provider that is not saved yet) and only the saved suggestions come back.
 */
export function useModelOptions(provider: Source | undefined, saved = true): ModelOptions {
  const key = provider ? modelListKey(provider) : ''
  const entry = useProviderModels((s) => (key ? s.entries[key] : undefined))
  const load = useProviderModels((s) => s.load)
  const providerId = provider?.id
  const asks = !!provider && saved && !isCommandProvider(provider)

  useEffect(() => {
    if (asks && providerId) void load(key, providerId)
  }, [asks, key, providerId, load])

  const refresh = useCallback(() => {
    if (asks && providerId) void load(key, providerId, true)
  }, [asks, key, providerId, load])

  const detected = entry?.result?.source === 'remote' ? entry.result.models : []
  const message = entry?.state === 'ready' && entry.result && !entry.result.ok ? entry.result.message : undefined
  return {
    options: mergeModels(detected, provider?.models ?? []),
    detected,
    loading: asks && (!entry || entry.state === 'loading'),
    ...(message ? { message } : {}),
    refresh
  }
}
