import { useState } from 'react'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { SettingsBlock } from '@/components/SettingsList'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { describeSecretBackend } from '@/lib/secretStorage'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'

export const DATA_BLOCK_ID = 'data-and-keys'

/** Where the app keeps its files and how it stores keys. */
export function DataBlock() {
  const info = useCatalog((s) => s.appInfo)
  const infoError = useCatalog((s) => s.appInfoError)
  const loadAppInfo = useCatalog((s) => s.loadAppInfo)
  const backend = info ? describeSecretBackend(info.secretBackend) : undefined
  return (
    <SettingsBlock title="Data and keys" id={DATA_BLOCK_ID}>
      {info && backend ? (
        <>
          <dl className="facts">
            <dt>Data folder</dt>
            <dd className="settings-line">
              <code>{info.dataDir}</code>
              <Button size="sm" icon="external" onClick={() => void api.project.openInFileManager(info.dataDir).catch((e: unknown) => toast.error('Could not open the folder', errorMessage(e)))}>Open folder</Button>
            </dd>
            <dt>Key storage</dt>
            <dd>{backend.tone === 'success' ? <span className="settings-state"><Icon name="lock" size={12} /> {backend.label}</span> : <Badge tone={backend.tone} icon="alert">{backend.label}</Badge>}</dd>
          </dl>
          {backend.tone === 'success' ? (
            <p className="field__hint">{backend.text}</p>
          ) : (
            <Callout tone={backend.tone === 'error' ? 'danger' : 'warning'} role="alert" icon={<Icon name="alert" size={16} />}>{backend.text}</Callout>
          )}
        </>
      ) : infoError ? (
        <ErrorState compact title="Could not read the app details" message={infoError} onRetry={() => void loadAppInfo()} />
      ) : (
        <SkeletonBlock rows={2} label="Loading app details" />
      )}
    </SettingsBlock>
  )
}

/** "Start over" (ADR-0062): erases the data folder and restarts the app. Never touches a project folder. */
export function StartOverBlock() {
  const [busy, setBusy] = useState(false)
  const startOver = async (): Promise<void> => {
    const ok = await confirm({
      title: 'Erase everything and start over?',
      message:
        'This deletes all factories, runs and their history, projects, templates, memory, providers and their saved keys, skills and settings, then restarts Forgeloop as if it were new. Your project folders and files are not touched. This cannot be undone.',
      confirmLabel: 'Erase everything',
      danger: true
    })
    if (!ok) return
    setBusy(true)
    try {
      await api.app.resetAll()
    } catch (e) {
      setBusy(false)
      toast.error('Could not start over', errorMessage(e))
    }
  }
  return (
    <SettingsBlock title="Start over" description="Erases everything Forgeloop stored on this computer. Your project folders are not touched.">
      <div className="settings-line">
        <Button variant="danger" icon="trash" loading={busy} disabled={busy} onClick={() => void startOver()}>Erase everything…</Button>
      </div>
    </SettingsBlock>
  )
}
