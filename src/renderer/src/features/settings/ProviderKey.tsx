import { useState } from 'react'
import { SecretField } from 'aifactory-ui'
import type { ProviderView } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { Icon } from '@/components/Icon'
import { errorMessage } from '@/lib/errors'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { useDoctor } from '@/state/doctor'
import { useProviderTests } from '@/state/providerTests'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'
import { useKeyStorage } from './keyStorage'

interface Props {
  provider: ProviderView
  requiresKey: boolean
  /** What is typed lives in the editor, so moving between its tabs does not lose it. */
  secret: string
  onSecretChange(secret: string): void
}

/** The key of a saved provider: write-only, stored by the app and tested right away. */
export function ProviderKey({ provider, requiresKey, secret, onSecretChange }: Props) {
  const upsert = useCatalog((s) => s.upsertProvider)
  const defaultId = useCatalog((s) => s.settings.data?.defaultProviderId)
  const recheck = useDoctor((s) => s.load)
  const storage = useKeyStorage()
  const [busy, setBusy] = useState(false)
  const [check, setCheck] = useState<{ ok: boolean; message: string }>()
  const [addAnyway, setAddAnyway] = useState(false)

  const run = async (task: () => Promise<ProviderView>, done: string): Promise<boolean> => {
    setBusy(true)
    try {
      upsert(await task())
      onSecretChange('')
      toast.success(done)
      void recheck()
      return true
    } catch (error) {
      toast.error('Could not update the key', errorMessage(error))
      return false
    } finally {
      setBusy(false)
    }
  }

  /** Store the key, make this provider the default if there is none yet, and prove the key works right away. */
  const saveKey = async (): Promise<void> => {
    setCheck(undefined)
    if (!(await run(() => api.providers.setSecret(provider.id, secret.trim()), 'Key stored'))) return
    if (!defaultId) await saveSettings({ defaultProviderId: provider.id })
    setBusy(true)
    try {
      const result = await api.providers.test(provider.id, undefined)
      useProviderTests.getState().record(provider.id, result)
      setCheck({ ok: result.ok, message: result.ok ? 'The key works. Next: create a factory from a template.' : result.message })
    } catch (error) {
      setCheck({ ok: false, message: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const removeKey = async (): Promise<void> => {
    const ok = await confirm({
      title: `Remove the key for “${provider.name}”?`,
      message: 'The key is deleted from this computer and cannot be shown again. Runs that use this provider fail until you add a key again. Revoke the key with the provider if you no longer need it.',
      confirmLabel: 'Remove key',
      danger: true
    })
    if (!ok) return
    setCheck(undefined)
    await run(() => api.providers.clearSecret(provider.id), 'Key removed')
  }

  if (!requiresKey && !provider.hasSecret && !addAnyway) {
    return (
      <div className="settings-line">
        <span className="muted">This provider needs no API key.</span>
        <Button size="sm" onClick={() => setAddAnyway(true)}>Add a key anyway</Button>
      </div>
    )
  }

  return (
    <section className="settings-part" aria-labelledby="secret-heading">
      <div className="settings-line">
        <h3 id="secret-heading">API key</h3>
        {provider.hasSecret ? (
          storage.weak ? <Badge tone="warning" icon="lock">Key stored (weak protection)</Badge> : <span className="settings-state"><Icon name="lock" size={12} /> Key stored</span>
        ) : requiresKey ? (
          <Badge tone="warning" icon="key">No key stored</Badge>
        ) : null}
      </div>
      {storage.view && storage.view.tone !== 'success' ? (
        <Callout tone={storage.unavailable ? 'danger' : 'warning'} role="alert" icon={<Icon name="alert" size={16} />}>{storage.view.text}</Callout>
      ) : null}
      <div className="token-row">
        <SecretField
          labels={{ show: 'Show key', hide: 'Hide key' }}
          aria-label={provider.hasSecret ? 'Replace API key' : 'API key'}
          placeholder={provider.hasSecret ? 'Paste a new key to replace the stored one' : 'Paste your API key'}
          disabled={storage.unavailable}
          value={secret}
          onChange={(e) => onSecretChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && secret.trim() && !storage.unavailable && !busy) void saveKey()
            else if (e.key === 'Escape' && secret) {
              e.stopPropagation()
              onSecretChange('')
            }
          }}
        />
        {provider.hasSecret ? <Button variant="danger" disabled={busy} onClick={() => void removeKey()}>Remove</Button> : null}
        <Button icon="lock" loading={busy} disabled={secret.trim() === '' || storage.unavailable} onClick={() => void saveKey()}>Save and test key</Button>
      </div>
      {storage.view?.tone === 'success' ? <p className="field__hint">{storage.where}</p> : null}
      {check ? (
        <Callout tone={check.ok ? 'success' : 'danger'} role={check.ok ? 'status' : 'alert'} icon={<Icon name={check.ok ? 'checkCircle' : 'errorCircle'} size={16} />} title={check.ok ? 'Key works' : 'The key did not work'}>
          {check.message}
        </Callout>
      ) : null}
    </section>
  )
}
