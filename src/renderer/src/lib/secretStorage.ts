import type { AppInfo } from '@shared/domain'

export type SecretBackend = AppInfo['secretBackend']

export interface SecretBackendView {
  tone: 'success' | 'warning' | 'error'
  label: string
  /** Long explanation, shown on About and next to the key fields when storage is not a real keychain. */
  text: string
  /** One short sentence about where a stored key goes, honest for this backend. */
  where: string
}

export const SECRET_BACKENDS: Record<SecretBackend, SecretBackendView> = {
  'os-keychain': {
    tone: 'success',
    label: 'OS keychain',
    text: 'API keys are encrypted by your operating system keychain.',
    where: 'Keys go straight to your OS keychain and are never shown again.'
  },
  'basic-text': {
    tone: 'warning',
    label: 'Weak protection',
    text: 'No OS keychain was found, so API keys are stored with only basic obfuscation. Anyone with access to your user files could read them. Prefer CLI providers, or install a keyring service (for example gnome-keyring or KWallet) and restart.',
    where: 'No OS keychain was found: keys are stored with only basic obfuscation and are never shown again.'
  },
  unavailable: {
    tone: 'error',
    label: 'Unavailable',
    text: 'Secure storage is not available, so API keys cannot be saved. CLI providers still work. Install a keyring service and restart the app to store keys.',
    where: 'Secure storage is not available, so keys cannot be saved.'
  }
}

/** Describes the backend, defaulting to the keychain wording only while app info has not loaded yet. */
export function describeSecretBackend(backend: SecretBackend | undefined): SecretBackendView {
  return SECRET_BACKENDS[backend ?? 'os-keychain']
}

/** "Key stored securely" is only true with a real keychain; otherwise say what is true. */
export function keyStoredLabel(backend: SecretBackend | undefined): string {
  return backend === 'basic-text' ? 'Key stored (weak protection)' : 'Key stored securely'
}
