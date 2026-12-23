import { useState } from 'react'
import { SecretField } from 'aifactory-ui'
import type { SkillScannerSettings } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { ErrorState } from '@/components/EmptyState'
import { Field, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { CommitField } from '@/features/settings/integrationFields'
import { useKeyStorage } from '@/features/settings/keyStorage'
import { useWarnUnsaved } from '@/features/settings/unsaved'
import { errorMessage } from '@/lib/errors'
import { useAsync } from '@/lib/hooks'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'

/**
 * The optional second opinion from an installed skill scanner (ADR-0077). Off by default. It runs on the user's computer on a
 * copy of one skill's text, only when they press "Deep scan" in a review; its cloud analyzer, if switched on, sends that text away.
 */
export function ScannerSettings({ settings }: { settings: SkillScannerSettings }) {
  const status = useAsync(() => api.skills.scannerStatus(), [settings.enabled, settings.command, settings.cloud])
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState<'save' | 'remove'>()
  const storage = useKeyStorage()
  const hasToken = status.data?.hasToken === true
  useWarnUnsaved(token, 'The scanner key')

  const patch = (next: Partial<SkillScannerSettings>): void => void saveSettings({ skillScanner: { ...settings, ...next } })

  const setCloud = async (on: boolean): Promise<void> => {
    if (on) {
      const ok = await confirm({
        title: 'Send skill text to the cloud analyzer?',
        message: 'With this on, “Deep scan” also sends the skill’s text to Cisco AI Defense’s cloud analyzer using your key. Nothing is sent unless you press Deep scan on a skill. Leave it off to scan only on this computer.',
        confirmLabel: 'Turn on'
      })
      if (!ok) return
    }
    patch({ cloud: on })
  }

  const saveToken = async (): Promise<void> => {
    setBusy('save')
    try {
      await api.skills.setScannerToken(token)
      setToken('')
      toast.success('Scanner key saved')
      status.reload()
    } catch (e) {
      toast.error('Could not save the key', errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }
  const removeToken = async (): Promise<void> => {
    const ok = await confirm({
      title: 'Remove the scanner key?',
      message: 'Deep scan stops using the cloud until you add a key again. The key itself stays valid with the scanner’s provider.',
      confirmLabel: 'Remove key',
      danger: true
    })
    if (!ok) return
    setBusy('remove')
    try {
      await api.skills.clearScannerToken()
      toast.success('Scanner key removed')
      status.reload()
    } catch (e) {
      toast.error('Could not remove the key', errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <>
      <p className="field__hint">
        Uses Cisco’s open-source <code>skill-scanner</code>, which you install yourself (<code>pip install cisco-ai-skill-scanner</code>). It runs only when you press Deep scan in a review. Its findings are hints and never change trust.
      </p>
      <Switch checked={settings.enabled} onChange={(enabled) => patch({ enabled })} label="Use the skill scanner" description="Adds a Deep scan button to a skill’s review." />
      {settings.enabled ? (
        <>
          <Field label="Scanner command" hint="A program on your PATH, or its full path.">
            {(id) => (
              <CommitField
                id={id}
                mono
                value={settings.command}
                placeholder="skill-scanner"
                validate={(text) => (!text.trim() ? 'Enter the command.' : text.length > 300 || /[\0\r\n]/.test(text) ? 'That is not a valid command.' : undefined)}
                onCommit={(text) => patch({ command: text.trim() })}
              />
            )}
          </Field>
          <Switch checked={settings.cloud} onChange={(on) => void setCloud(on)} label="Also use the Cisco AI Defense cloud analyzer" description="Sends the skill’s text to Cisco when you press Deep scan. Needs an API key." />
          {settings.cloud ? (
            <>
              {storage.view && storage.view.tone !== 'success' ? (
                <Callout tone={storage.unavailable ? 'danger' : 'warning'} role="note" icon={<Icon name="alert" size={16} />}>{storage.view.text}</Callout>
              ) : null}
              <Field label="AI Defense API key" hint={hasToken ? `Stored. ${storage.where}` : storage.where}>
                {(id) => (
                  <div className="token-row">
                    <SecretField
                      labels={{ show: 'Show key', hide: 'Hide key' }}
                      id={id}
                      disabled={storage.unavailable}
                      placeholder={hasToken ? 'Paste a new one to replace it' : 'Paste your API key'}
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && token.trim() && !busy) {
                          e.preventDefault()
                          void saveToken()
                        }
                      }}
                    />
                    {hasToken ? <Button variant="danger" icon="trash" loading={busy === 'remove'} disabled={busy === 'save'} onClick={() => void removeToken()}>Remove</Button> : null}
                    <Button loading={busy === 'save'} disabled={token.trim() === '' || busy === 'remove' || storage.unavailable} onClick={() => void saveToken()}>Save</Button>
                  </div>
                )}
              </Field>
            </>
          ) : null}
          {status.data ? (
            <p className="muted" role="status">
              <Badge tone={status.data.ready ? 'success' : 'warning'} icon={status.data.ready ? 'checkCircle' : 'alert'}>{status.data.ready ? 'Ready' : 'Not ready'}</Badge> {status.data.detail}
            </p>
          ) : status.error ? (
            <ErrorState compact title="Could not check the scanner" message={status.error} onRetry={status.reload} />
          ) : null}
        </>
      ) : null}
    </>
  )
}
