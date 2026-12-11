import { useState } from 'react'
import type { SkillScannerSettings } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Card, CardHeader } from '@/components/Card'
import { ErrorState } from '@/components/EmptyState'
import { Field, Switch } from '@/components/Fields'
import { MetaRow } from '@/components/MetaRow'
import { SecretInput } from '@/components/SecretInput'
import { SkeletonBlock } from '@/components/Skeleton'
import { StatusLabel } from '@/components/StatusLabel'
import { CommitField } from '@/features/settings/integrationFields'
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
  const refresh = status.reload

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
      toast.success('Scanner key saved', 'It is stored in your keychain and never shown again.')
      refresh()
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
      refresh()
    } catch (e) {
      toast.error('Could not remove the key', errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <Card aria-labelledby="skill-scanner-heading">
      <CardHeader
        id="skill-scanner-heading"
        title="Deep scan with an installed scanner"
        topic="the skill scanner"
        tip="It runs only when you press Deep scan in a skill’s review, on a private copy of that skill’s text, with no shell. Its findings are hints; they never change trust. Forgeloop’s own offline scan always runs without it."
      />
      <p className="muted">
        A second opinion on a skill, from Cisco’s open-source <span className="mono">skill-scanner</span> if you have installed it (<span className="mono">pip install cisco-ai-skill-scanner</span>).
      </p>
      <Switch checked={settings.enabled} onChange={(enabled) => patch({ enabled })} label="Use the skill scanner" description="Off by default. Adds a Deep scan button to a skill’s review." />
      {settings.enabled ? (
        <>
          <Field label="Scanner command" hint="A program name on your PATH, or its full path. It is started directly, never through a shell.">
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
          <Switch
            checked={settings.cloud}
            onChange={(on) => void setCloud(on)}
            label="Also use the Cisco AI Defense cloud analyzer"
            description="Sends the skill’s text to Cisco when you press Deep scan. Needs an API key."
            showDescription
          />
          {settings.cloud ? (
            <Field label="AI Defense API key" hint={status.data?.hasToken ? 'A key is stored in your keychain. Paste a new one to replace it.' : 'Paste your key. It is encrypted with your keychain and never shown again.'}>
              {(id) => (
                <div className="token-row">
                  <SecretInput
                    id={id}
                    placeholder={status.data?.hasToken ? '•••••••••••• (stored)' : 'Paste API key'}
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && token.trim() && !busy) {
                        e.preventDefault()
                        void saveToken()
                      }
                    }}
                  />
                  {status.data?.hasToken ? <Button variant="danger" icon="trash" loading={busy === 'remove'} disabled={busy === 'save'} onClick={() => void removeToken()}>Remove</Button> : null}
                  <Button variant="primary" loading={busy === 'save'} disabled={token.trim() === '' || busy === 'remove'} onClick={() => void saveToken()}>Save</Button>
                </div>
              )}
            </Field>
          ) : null}
          {status.error ? (
            <ErrorState compact title="Could not check the scanner" message={status.error} onRetry={status.reload} />
          ) : status.data ? (
            <div role="status">
              <MetaRow
                tone="muted"
                items={[
                  <StatusLabel key="state" tone={status.data.ready ? 'success' : 'warning'} icon={status.data.ready ? 'checkCircle' : 'alert'}>{status.data.ready ? 'Ready' : 'Needs a key'}</StatusLabel>,
                  status.data.detail
                ]}
              />
            </div>
          ) : (
            <SkeletonBlock rows={1} label="Checking the scanner" />
          )}
        </>
      ) : null}
    </Card>
  )
}
