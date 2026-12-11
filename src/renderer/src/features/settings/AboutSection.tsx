import { api } from '@/api'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { Badge } from '@/components/Badge'
import { Switch } from '@/components/Fields'
import { errorMessage } from '@/lib/errors'
import { formatRelative } from '@/lib/format'
import { describeSecretBackend } from '@/lib/secretStorage'
import { describeUpdate } from '@/lib/updates'
import { useState } from 'react'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'
import { checkForUpdates, installUpdate, loadUpdateStatus, useUpdates } from '@/state/updates'
import { ErrorState } from '@/components/EmptyState'
import { Skeleton, SkeletonBlock } from '@/components/Skeleton'
import { Card } from '@/components/Card'

function UpdatesCard() {
  const status = useUpdates((s) => s.status)
  const statusError = useUpdates((s) => s.statusError)
  const settings = useCatalog((s) => s.settings.data)
  if (!status) {
    return (
      <Card as="section"  aria-labelledby="updates-heading" aria-busy={statusError ? undefined : true}>
        <h2 id="updates-heading" className="design__heading">Updates</h2>
        {statusError ? (
          <ErrorState compact title="Could not read the update status" message={statusError} onRetry={loadUpdateStatus} />
        ) : (
          <div role="status" aria-label="Loading update status"><Skeleton width="70%" height={36} /></div>
        )}
      </Card>
    )
  }
  const view = describeUpdate(status)
  const openReleases = () => void window.open(status.releaseUrl, '_blank', 'noopener,noreferrer')
  return (
    <Card as="section"  aria-labelledby="updates-heading">
      <h2 id="updates-heading" className="design__heading">Updates</h2>
      <div className={`callout callout--${view.tone === 'neutral' ? 'info' : view.tone}`} role="status" aria-live="polite">
        <Icon name={view.tone === 'error' || view.tone === 'warning' ? 'alert' : view.tone === 'success' ? 'check' : 'download'} size={16} />
        <div className="callout__body">
          {view.text}
          {status.checkedAt && status.mode === 'in-place' ? (
            <div className="muted">Last checked {formatRelative(Date.parse(status.checkedAt))}.</div>
          ) : null}
        </div>
      </div>
      <div className="row updates__actions">
        {view.action === 'install' ? (
          <Button variant="primary" icon="refresh" onClick={() => void installUpdate()}>Restart to update</Button>
        ) : null}
        {view.action === 'download' ? (
          <Button icon="external" onClick={openReleases}>Open the release page</Button>
        ) : null}
        {status.mode === 'in-place' ? (
          <Button
            variant={view.action === 'check' ? 'secondary' : 'ghost'}
            icon="refresh"
            loading={view.busy}
            disabled={view.busy || view.action === 'install'}
            onClick={() => void checkForUpdates()}
          >
            Check now
          </Button>
        ) : null}
      </div>
      {settings && status.mode === 'in-place' ? (
        <Switch
          checked={settings.checkForUpdates}
          onChange={(checkForUpdates) => void saveSettings({ checkForUpdates })}
          label="Check for updates automatically"
          description="At launch and once a day while Forgeloop is open. New versions download in the background."
          info="Forgeloop asks GitHub for the project's latest release, downloads it and checks its sha512 before installing. GitHub sees the request as it would a browser visit; nothing from your work, settings or accounts is sent."
        />
      ) : null}
    </Card>
  )
}


/** "Start over" (ADR-0062): erases the data folder and restarts the app. Never touches a project folder. */
function StartOverCard() {
  const [busy, setBusy] = useState(false)
  const startOver = async () => {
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
    <Card as="section"  aria-labelledby="start-over-heading">
      <h2 id="start-over-heading" className="design__heading">Start over</h2>
      <p className="muted">Erase everything Forgeloop has stored on this computer and begin again from the first launch. Your project folders are left as they are.</p>
      <div className="row">
        <Button variant="danger" icon="trash" loading={busy} disabled={busy} onClick={() => void startOver()}>Erase everything…</Button>
      </div>
    </Card>
  )
}

export function AboutSection() {
  const info = useCatalog((s) => s.appInfo)
  const infoError = useCatalog((s) => s.appInfoError)
  const loadAppInfo = useCatalog((s) => s.loadAppInfo)
  if (!info) {
    return infoError ? (
      <ErrorState title="Could not read the app details" message={infoError} onRetry={() => void loadAppInfo()} />
    ) : (
      <SkeletonBlock rows={4} label="Loading app details" />
    )
  }
  const backend = describeSecretBackend(info.secretBackend)
  return (
    <div className="stack settings-general">
      <Card as="section"  aria-labelledby="about-heading">
        <h2 id="about-heading" className="design__heading">Forgeloop</h2>
        <dl className="about">
          <div><dt>Version</dt><dd className="mono">{info.version}</dd></div>
          <div><dt>Platform</dt><dd className="mono">{info.platform}</dd></div>
          <div>
            <dt>Data folder</dt>
            <dd className="about__path">
              <code className="truncate" title={info.dataDir}>{info.dataDir}</code>
              <Button size="sm" variant="ghost" icon="external" onClick={() => void api.project.openInFileManager(info.dataDir).catch((e: unknown) => toast.error('Could not open the folder', errorMessage(e)))}>
                Reveal
              </Button>
            </dd>
          </div>
          <div><dt>Secret storage</dt><dd><Badge tone={backend.tone} icon={info.secretBackend === 'os-keychain' ? 'lock' : 'alert'}>{backend.label}</Badge></dd></div>
        </dl>
        <div className={`callout callout--${backend.tone === 'success' ? 'info' : backend.tone}`} role={backend.tone === 'success' ? undefined : 'alert'}>
          <Icon name={backend.tone === 'success' ? 'shield' : 'alert'} size={16} />
          <div className="callout__body">{backend.text}</div>
        </div>
      </Card>
      <UpdatesCard />
      <StartOverCard />
    </div>
  )
}
