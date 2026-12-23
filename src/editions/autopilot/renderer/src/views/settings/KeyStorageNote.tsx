import { Callout } from 'aifactory-ui'
import { api } from '../../api'
import { useLoad } from '../../hooks'

/** Shown where a key is typed when this computer cannot keep it safely (AGENTS.md: the warning stays in view). */
export function KeyStorageNote() {
  const info = useLoad(() => api.app.info())
  if (info.data?.secretBackend === 'basic-text')
    return (
      <Callout tone="warning" title="Keys are not well protected on this computer">
        No system keyring was found, so other programs could read a key saved here. Install and unlock a keyring (GNOME Keyring or KWallet), restart the app and enter your keys again.
      </Callout>
    )
  if (info.data?.secretBackend === 'unavailable')
    return <Callout tone="danger" title="Keys cannot be saved on this computer">Install a system keyring (libsecret with GNOME Keyring or KWallet), or use a command line tool you are signed in to, which needs no key.</Callout>
  return null
}
