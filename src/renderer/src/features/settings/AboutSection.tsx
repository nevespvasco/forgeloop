import { useState } from 'react'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Card, CardHeader } from '@/components/Card'
import { ErrorState } from '@/components/EmptyState'
import { Switch } from '@/components/Fields'
import { type IconName } from '@/components/Icon'
import { KeyValue } from '@/components/KeyValue'
import { RelativeTime } from '@/components/RelativeTime'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { describeSecretBackend } from '@/lib/secretStorage'
import { describeUpdate } from '@/lib/updates'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'
import { checkForUpdates, installUpdate, loadUpdateStatus, useUpdates } from '@/state/updates'
import { Callout } from './Callout'
import { SettingsSection } from './SettingsGate'

function UpdatesCard() {
  const status = useUpdates((s) => s.status)
  const statusError = useUpdates((s) => s.statusError)
  const settings = useCatalog((s) => s.settings.data)
  if (!status) {
    return (
      <Card aria-labelledby="updates-heading" aria-busy={statusError ? undefined : true}>
        <CardHeader id="updates-heading" title="Updates" />
        {statusError ? (
          <ErrorState compact title="Could not read the update status" message={statusError} onRetry={loadUpdateStatus} />
        ) : (
          <SkeletonBlock rows={2} label="Loading update status" />
        )}
      </Card>
    )
  }
  const view = describeUpdate(status)
  const openReleases = () => void window.open(status.releaseUrl, '_blank', 'noopener,noreferrer')
  const icon: IconName = view.tone === 'error' || view.tone === 'warning' ? 'alert' : view.tone === 'success' ? 'check' : 'download'
  return (
    <Card aria-labelledby="updates-heading">
      <CardHeader id="updates-heading" title="Updates" />
      <Callout tone={view.tone === 'neutral' ? 'info' : view.tone} icon={icon} role="status" aria-live="polite">
        {view.text}
        {status.checkedAt && status.mode === 'in-place' ? (
          <div className="muted">Last checked <RelativeTime at={Date.parse(status.checkedAt)} live />.</div>
        ) : null}
      </Callout>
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
    <Card aria-labelledby="start-over-heading">
      <CardHeader id="start-over-heading" title="Start over" />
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
    <SettingsSection narrow>
      <Card aria-labelledby="about-heading">
        <CardHeader id="about-heading" title="Forgeloop" />
        <KeyValue
          aria-label="About this app"
          items={[
            { label: 'Version', value: info.version, mono: true },
            { label: 'Platform', value: info.platform, mono: true },
            {
              label: 'Data folder',
              value: (
                <span className="about__path">
                  <code className="truncate" title={info.dataDir}>{info.dataDir}</code>
                  <Button size="sm" variant="ghost" icon="external" onClick={() => void api.project.openInFileManager(info.dataDir).catch((e: unknown) => toast.error('Could not open the folder', errorMessage(e)))}>
                    Reveal
                  </Button>
                </span>
              )
            },
            { label: 'Secret storage', value: <Badge tone={backend.tone} icon={info.secretBackend === 'os-keychain' ? 'lock' : 'alert'}>{backend.label}</Badge> }
          ]}
        />
        <Callout tone={backend.tone === 'success' ? 'info' : backend.tone} icon={backend.tone === 'success' ? 'shield' : 'alert'} role={backend.tone === 'success' ? undefined : 'alert'}>
          {backend.text}
        </Callout>
      </Card>
      <UpdatesCard />
      <StartOverCard />
    </SettingsSection>
  )
}
