import { api } from '@/api'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { Badge } from '@/components/Badge'
import { errorMessage } from '@/lib/errors'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'

const BACKEND = {
  'os-keychain': { tone: 'success', label: 'OS keychain', text: 'API keys are encrypted by your operating system keychain.' },
  'basic-text': {
    tone: 'warning',
    label: 'Weak protection',
    text: 'No OS keychain was found, so API keys are stored with only basic obfuscation. Anyone with access to your user files could read them. Prefer CLI providers, or install a keyring service (for example gnome-keyring or KWallet) and restart.'
  },
  unavailable: {
    tone: 'error',
    label: 'Unavailable',
    text: 'Secure storage is not available, so API keys cannot be saved. CLI providers still work. Install a keyring service and restart the app to store keys.'
  }
} as const

export function AboutSection() {
  const info = useCatalog((s) => s.appInfo)
  if (!info) {
    return <p className="muted">App details are not available.</p>
  }
  const backend = BACKEND[info.secretBackend]
  return (
    <div className="stack settings-general">
      <section className="card" aria-labelledby="about-heading">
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
      </section>
    </div>
  )
}
