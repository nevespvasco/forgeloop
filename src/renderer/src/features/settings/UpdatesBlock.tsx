import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { ErrorState } from '@/components/EmptyState'
import { Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { SettingsBlock } from '@/components/SettingsList'
import { SkeletonBlock } from '@/components/Skeleton'
import { formatRelative } from '@/lib/format'
import { describeUpdate } from '@/lib/updates'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { checkForUpdates, installUpdate, loadUpdateStatus, useUpdates } from '@/state/updates'

export function UpdatesBlock() {
  const info = useCatalog((s) => s.appInfo)
  return (
    <SettingsBlock title="Updates" description={info ? `Version ${info.version} · ${info.platform}` : undefined}>
      <Updates />
    </SettingsBlock>
  )
}

function Updates() {
  const status = useUpdates((s) => s.status)
  const statusError = useUpdates((s) => s.statusError)
  const settings = useCatalog((s) => s.settings.data)
  if (!status) {
    return statusError ? <ErrorState compact title="Could not read the update status" message={statusError} onRetry={loadUpdateStatus} /> : <SkeletonBlock rows={2} label="Loading update status" />
  }
  const view = describeUpdate(status)
  const inPlace = status.mode === 'in-place'
  const loud = view.tone === 'warning' || view.tone === 'error'
  return (
    <>
      {loud ? (
        <Callout tone={view.tone === 'error' ? 'danger' : 'warning'} role="status" aria-live="polite" icon={<Icon name="alert" size={16} />}>{view.text}</Callout>
      ) : (
        <p role="status" aria-live="polite">
          {view.text}
          {status.checkedAt && inPlace ? <span className="faint"> Last checked {formatRelative(Date.parse(status.checkedAt))}.</span> : null}
        </p>
      )}
      <div className="settings-line">
        {inPlace && view.action !== 'install' ? <Button icon="refresh" loading={view.busy} disabled={view.busy} onClick={() => void checkForUpdates()}>Check now</Button> : null}
        {view.action === 'install' ? <Button variant="primary" icon="refresh" onClick={() => void installUpdate()}>Restart to update</Button> : null}
        {view.action === 'download' ? <Button icon="external" onClick={() => void window.open(status.releaseUrl, '_blank', 'noopener,noreferrer')}>Open the release page</Button> : null}
      </div>
      {settings && inPlace ? (
        <Switch
          checked={settings.checkForUpdates}
          onChange={(on) => void saveSettings({ checkForUpdates: on })}
          label="Check for updates automatically"
          description="At launch and once a day. New versions download in the background."
          info="Forgeloop asks GitHub for the project's latest release, downloads it and checks its sha512 before installing. GitHub sees the request as it would a browser visit; nothing from your work, settings or accounts is sent."
        />
      ) : null}
    </>
  )
}
