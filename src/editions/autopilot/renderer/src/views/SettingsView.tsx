import { useState } from 'react'
import { Button } from '@nevespvasco/dark-ui-kit'
import { api } from '../api'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { errorText, useLoad } from '../hooks'
import { IntegrationsPanel } from './IntegrationsPanel'
import { ProvidersPanel } from './ProvidersPanel'

type Section = 'providers' | 'integrations' | 'general' | 'setup' | 'about' | 'erase'
const SECTIONS: { id: Section; label: string }[] = [
  { id: 'providers', label: 'Providers' },
  { id: 'integrations', label: 'Integrations' },
  { id: 'general', label: 'General' },
  { id: 'setup', label: 'Setup' },
  { id: 'about', label: 'About' },
  { id: 'erase', label: 'Erase everything' }
]

export function SettingsView() {
  const [section, setSection] = useState<Section>('providers')
  return (
    <>
      <header className="ap-head"><h1>Settings</h1></header>
      <div className="ap-row" role="tablist" aria-label="Settings sections">
        {SECTIONS.map((s) => (
          <Button key={s.id} size="sm" variant={section === s.id ? 'primary' : 'secondary'} role="tab" aria-selected={section === s.id} onClick={() => setSection(s.id)}>{s.label}</Button>
        ))}
      </div>
      {section === 'providers' ? <ProvidersPanel /> : null}
      {section === 'integrations' ? <IntegrationsPanel /> : null}
      {section === 'general' ? <General /> : null}
      {section === 'setup' ? <SetupChecks /> : null}
      {section === 'about' ? <About /> : null}
      {section === 'erase' ? <Erase /> : null}
    </>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="ap-field"><span>{label}</span>{children}</label>
}

function General() {
  const settings = useLoad(() => api.settings.get())
  if (!settings.data) return <p className="ap-muted" role="status">{settings.error ?? 'Loading…'}</p>
  const scale = settings.data.uiScale
  return (
    <section className="ap-card" aria-label="General">
      <h2>General</h2>
      <Field label={`Interface size: ${Math.round(scale * 100)}%`}>
        <input
          type="range" min={0.8} max={1.5} step={0.05} value={scale} aria-label="Interface size"
          onChange={(e) => {
            const next = Number(e.target.value)
            document.documentElement.style.setProperty('--ui-scale', String(next))
            void api.settings.set({ uiScale: next }).then(() => settings.reload())
          }}
        />
      </Field>
      <p className="ap-faint">This app has one dark theme.</p>
    </section>
  )
}

function SetupChecks() {
  const checks = useLoad(() => api.app.doctor())
  return (
    <section className="ap-card" aria-label="Setup checks">
      <h2>Setup</h2>
      {checks.loading ? <p className="ap-muted" role="status">Checking…</p> : null}
      {checks.error ? <p role="alert">{checks.error}</p> : null}
      <ul className="ap-list">
        {checks.data?.map((c) => (
          <li key={c.id} className="ap-check" data-ok={c.status === 'ok'}>
            <span className="ap-check__mark" aria-hidden="true">{c.status === 'ok' ? '✓' : '!'}</span>
            <span><strong>{c.label}</strong> <span className="ap-muted">{c.detail}</span>{c.fix && c.status !== 'ok' ? <span className="ap-faint"> — {c.fix}</span> : null}<span className="sr-only"> ({c.status})</span></span>
          </li>
        ))}
      </ul>
      <Button size="sm" onClick={() => void checks.reload()}>Check again</Button>
    </section>
  )
}

function About() {
  const info = useLoad(() => api.app.info())
  const updates = useLoad(() => api.updates.status())
  const [problem, setProblem] = useState<string | undefined>()
  const state = updates.data?.state
  const guard = async (action: () => Promise<unknown>): Promise<void> => {
    try {
      await action()
      setProblem(undefined)
      await updates.reload()
    } catch (error) {
      setProblem(errorText(error))
    }
  }
  return (
    <section className="ap-card" aria-label="About">
      <h2>About</h2>
      <p>Forgeloop Autopilot {info.data?.version ?? ''}</p>
      <p className="ap-faint">Data folder: <span className="ap-code">{info.data?.dataDir ?? ''}</span></p>
      <p className="ap-muted" role="status">
        {!state ? 'Reading the update status…' : state.kind === 'up-to-date' ? 'You have the latest version.' : state.kind === 'checking' ? 'Checking…' : state.kind === 'downloading' ? `Downloading ${state.version}${state.percent !== undefined ? ` (${Math.round(state.percent)}%)` : ''}…` : state.kind === 'ready' ? `${state.version} is ready to install.` : state.kind === 'manual' ? `${state.version} is available: ${state.reason}` : state.kind === 'error' ? `Could not check: ${state.message}` : 'Not checked yet.'}
      </p>
      {problem ? <p role="alert">{problem}</p> : null}
      <div className="ap-actions">
        <Button size="sm" onClick={() => void guard(() => api.updates.check())}>Check for updates</Button>
        {state?.kind === 'ready' ? <Button size="sm" variant="primary" onClick={() => void guard(() => api.updates.install())}>Restart to update</Button> : null}
        {updates.data ? <a href={updates.data.releaseUrl} target="_blank" rel="noreferrer">Releases</a> : null}
      </div>
    </section>
  )
}

function Erase() {
  const [open, setOpen] = useState(false)
  return (
    <section className="ap-card" aria-label="Erase everything">
      <h2>Erase everything</h2>
      <p className="ap-muted">Deletes the projects, tasks, runs, providers, keys and settings of this app, then restarts it empty. Your project folders and your tracker are not touched. This cannot be undone.</p>
      <div className="ap-actions">
        <Button variant="danger" size="sm" onClick={() => setOpen(true)}>Erase everything…</Button>
      </div>
      <ConfirmDialog
        open={open}
        title="Erase everything?"
        description="The projects, tasks, runs, providers, keys and settings of this app are deleted and it restarts empty. Your project folders and your tracker are not touched. This cannot be undone."
        confirmLabel="Erase everything"
        danger
        requireText="erase"
        onConfirm={() => api.app.resetAll()}
        onClose={() => setOpen(false)}
      />
    </section>
  )
}
