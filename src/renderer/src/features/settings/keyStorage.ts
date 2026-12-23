import { describeSecretBackend, type SecretBackendView } from '@/lib/secretStorage'
import { useCatalog } from '@/state/catalog'

export interface KeyStorage {
  /** Undefined until the app says where keys go: nothing is claimed about a keychain before that. */
  view: SecretBackendView | undefined
  /** Keys cannot be saved at all. */
  unavailable: boolean
  /** Keys can be saved, but not in a real keychain. */
  weak: boolean
  /** One sentence for a key field, true for this computer. */
  where: string
}

export function useKeyStorage(): KeyStorage {
  const backend = useCatalog((s) => s.appInfo?.secretBackend)
  const view = backend ? describeSecretBackend(backend) : undefined
  return { view, unavailable: backend === 'unavailable', weak: backend === 'basic-text', where: view?.where ?? 'It is never shown again.' }
}
