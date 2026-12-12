import { useState } from 'react'
import { Button, Switch } from '@nevespvasco/dark-ui-kit'
import type { IntegrationKind, IntegrationsSettings, ProviderConfig, ProviderKind } from '@shared/domain'
import { api } from '../api'
import { errorText, useLoad } from '../hooks'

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
      {section === 'providers' ? <Providers /> : null}
      {section === 'integrations' ? <Integrations /> : null}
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

function Providers() {
  const list = useLoad(() => api.providers.list())
  const [name, setName] = useState('')
  const [kind, setKind] = useState<ProviderKind>('cli')
  const [model, setModel] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [command, setCommand] = useState('')
  const [secrets, setSecrets] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState<string | undefined>()

  const guard = async (action: () => Promise<unknown>): Promise<void> => {
    try {
      await action()
      setProblem(undefined)
      await list.reload()
    } catch (error) {
      setProblem(errorText(error))
    }
  }
  const add = (): Promise<void> =>
    guard(async () => {
      const provider: ProviderConfig = {
        id: `prov-${crypto.randomUUID().slice(0, 8)}`,
        name: name.trim(),
        kind,
        enabled: true,
        description: '',
        defaultModel: model.trim(),
        models: model.trim() ? [model.trim()] : [],
        ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
        ...(command.trim() ? { command: command.trim() } : {})
      } as ProviderConfig
      await api.providers.save(provider)
      setName('')
      setModel('')
      setBaseUrl('')
      setCommand('')
    })

  return (
    <section className="ap-card" aria-label="Providers">
      <h2>Providers</h2>
      <p className="ap-muted">Where the models come from: an API key, a CLI you are signed in to, or an ACP agent.</p>
      {problem ? <p role="alert">{problem}</p> : null}
      {list.loading ? <p className="ap-muted" role="status">Loading…</p> : null}
      {list.error ? <p role="alert">Could not read the providers: {list.error}</p> : null}
      {list.data && list.data.length === 0 ? <p className="ap-muted">No provider yet. Add one below: nothing can run without it.</p> : null}
      <ul className="ap-list">
        {list.data?.map((p) => (
          <li key={p.id} className="ap-card">
            <div className="ap-row">
              <strong>{p.name}</strong>
              <span className="ap-faint">{p.kind}{p.defaultModel ? ` · ${p.defaultModel}` : ''}{p.kind === 'cli' || p.kind === 'acp' ? '' : p.hasSecret ? ' · key saved' : ' · no key'}</span>
              <Switch checked={p.enabled} aria-label={`${p.name} enabled`} onCheckedChange={(on) => void guard(() => api.providers.save({ ...p, enabled: on }))} />
            </div>
            <div className="ap-row">
              {p.kind === 'anthropic-api' || p.kind === 'openai-compatible' ? (
                <>
                  <Field label="API key"><input type="password" autoComplete="off" value={secrets[p.id] ?? ''} onChange={(e) => setSecrets({ ...secrets, [p.id]: e.target.value })} /></Field>
                  <Button size="sm" disabled={!secrets[p.id]} onClick={() => void guard(async () => { await api.providers.setSecret(p.id, secrets[p.id] ?? ''); setSecrets({ ...secrets, [p.id]: '' }) })}>Save key</Button>
                </>
              ) : null}
              <Button size="sm" onClick={() => void guard(async () => { const r = await api.providers.test(p.id); setNotes({ ...notes, [p.id]: `${r.ok ? 'Works' : 'Failed'}: ${r.message}` }) })}>Test</Button>
              <Button size="sm" variant="danger" onClick={() => { if (window.confirm(`Delete ${p.name}?`)) void guard(() => api.providers.delete(p.id)) }}>Delete</Button>
            </div>
            {notes[p.id] ? <p className="ap-muted" role="status">{notes[p.id]}</p> : null}
          </li>
        ))}
      </ul>
      <h3>Add a provider</h3>
      <div className="ap-row">
        <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Kind">
          <select value={kind} onChange={(e) => setKind(e.target.value as ProviderKind)}>
            <option value="cli">CLI (signed in)</option>
            <option value="anthropic-api">Anthropic API</option>
            <option value="openai-compatible">OpenAI-compatible API</option>
            <option value="acp">ACP agent</option>
          </select>
        </Field>
        <Field label="Default model"><input value={model} onChange={(e) => setModel(e.target.value)} /></Field>
        {kind === 'openai-compatible' ? <Field label="Base URL"><input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} /></Field> : null}
        {kind === 'cli' || kind === 'acp' ? <Field label="Command"><input value={command} onChange={(e) => setCommand(e.target.value)} /></Field> : null}
        <Button size="sm" variant="primary" disabled={!name.trim()} onClick={() => void add()}>Add</Button>
      </div>
    </section>
  )
}

const INTEGRATIONS: { kind: Exclude<IntegrationKind, 'slack'>; label: string; why: string }[] = [
  { kind: 'github', label: 'GitHub', why: 'Pull requests, checks, reviews and the merge.' },
  { kind: 'linear', label: 'Linear', why: 'Tasks assigned to you, and their states.' },
  { kind: 'notion', label: 'Notion', why: 'Tasks assigned to you on one board.' },
  { kind: 'typesafe', label: 'TypeSafe', why: 'Sizes tasks, reads review comments, picks the models. Without it every task counts as large.' }
]

function Integrations() {
  const settings = useLoad(() => api.settings.get())
  const status = useLoad(() => api.integrations.status())
  const [secrets, setSecrets] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState<string | undefined>()

  const reload = (): void => void Promise.all([settings.reload(), status.reload()])
  const guard = async (action: () => Promise<unknown>): Promise<void> => {
    try {
      await action()
      setProblem(undefined)
      reload()
    } catch (error) {
      setProblem(errorText(error))
    }
  }
  if (settings.loading) return <p className="ap-muted" role="status">Loading…</p>
  if (!settings.data) return <p role="alert">Could not read the settings: {settings.error}</p>
  const current: IntegrationsSettings = settings.data.integrations
  const save = (next: IntegrationsSettings): Promise<void> => guard(() => api.settings.set({ integrations: next }))

  return (
    <section className="ap-card" aria-label="Integrations">
      <h2>Integrations</h2>
      {problem ? <p role="alert">{problem}</p> : null}
      <ul className="ap-list">
        {INTEGRATIONS.map(({ kind, label, why }) => {
          const s = status.data?.find((x) => x.kind === kind)
          return (
            <li key={kind} className="ap-card">
              <div className="ap-row">
                <strong>{label}</strong>
                <span className="ap-faint">{why}</span>
                <Switch checked={current[kind].enabled} aria-label={`${label} enabled`} onCheckedChange={(on) => void save({ ...current, [kind]: { ...current[kind], enabled: on } })} />
              </div>
              <p className="ap-faint">{s?.detail ?? ''}</p>
              <div className="ap-row">
                <Field label={kind === 'github' ? 'Token' : 'API key'}>
                  <input type="password" autoComplete="off" value={secrets[kind] ?? ''} onChange={(e) => setSecrets({ ...secrets, [kind]: e.target.value })} />
                </Field>
                <Button size="sm" disabled={!secrets[kind]} onClick={() => void guard(async () => { await api.integrations.setSecret(kind, secrets[kind] ?? ''); setSecrets({ ...secrets, [kind]: '' }) })}>Save</Button>
                <Button size="sm" onClick={() => void guard(async () => { const r = await api.integrations.test(kind); setNotes({ ...notes, [kind]: r.account ? `Connected as ${r.account}.` : r.detail }) })}>Test connection</Button>
                {s?.hasSecret ? <Button size="sm" variant="danger" onClick={() => void guard(() => api.integrations.clearSecret(kind))}>Forget the key</Button> : null}
              </div>
              {notes[kind] ? <p className="ap-muted" role="status">{notes[kind]}</p> : null}
              {kind === 'github' ? (
                <div className="ap-row">
                  <Switch checked={(current.github.ci?.watch ?? false) && (current.github.ci?.autoFix ?? false)} aria-label="Follow and fix pull request checks" onCheckedChange={(on) => void save({ ...current, github: { ...current.github, ci: { ...current.github.ci, watch: on, autoFix: on } } })} />
                  <span>Follow and fix the checks of the pull requests it opens (needed before a project can be switched on)</span>
                </div>
              ) : null}
              {kind === 'notion' ? (
                <Field label="Board database id">
                  <input value={current.notion.databaseId ?? ''} onChange={(e) => void save({ ...current, notion: { ...current.notion, databaseId: e.target.value.trim() || undefined } })} />
                </Field>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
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
  const [confirm, setConfirm] = useState('')
  const [problem, setProblem] = useState<string | undefined>()
  return (
    <section className="ap-card" aria-label="Erase everything">
      <h2>Erase everything</h2>
      <p className="ap-muted">Deletes the projects, tasks, runs, providers, keys and settings of this app, then restarts it empty. Your project folders and your tracker are not touched. This cannot be undone.</p>
      {problem ? <p role="alert">{problem}</p> : null}
      <Field label='Type "erase" to confirm'><input value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
      <div className="ap-actions">
        <Button variant="danger" size="sm" disabled={confirm !== 'erase'} onClick={() => void api.app.resetAll().catch((e) => setProblem(errorText(e)))}>Erase everything</Button>
      </div>
    </section>
  )
}
