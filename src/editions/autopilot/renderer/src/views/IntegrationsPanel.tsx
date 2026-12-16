import { useState, type ReactNode } from 'react'
import { trimChars } from '@shared/paths'
import { AppDirectory, Button, Callout, Dialog, DialogContent, IntegrationSettings, SecretField, SegmentedControl, Switch, type AppCategory, type AppEntry, type IntegrationField } from '@nevespvasco/dark-ui-kit'
import { Check, ExternalLink, GitPullRequest, KeyRound, LayoutGrid, ListChecks, NotebookText, PlugZap, ShieldCheck, Terminal } from 'lucide-react'
import type { IntegrationKind, IntegrationsSettings, IntegrationStatus } from '@shared/domain'
import { QualityCard } from './QualityCard'
import { api } from '../api'
import { errorText, useLoad } from '../hooks'

type Kind = Exclude<IntegrationKind, 'slack'>
interface Entry { kind: Kind; label: string; by: string; why: string; icon: ReactNode; category: string }

/**
 * The integrations Autopilot works with, in the kit's App Directory (category list, search, a card per app with its connect
 * button). Pressing a card's button opens the kit's Integration Settings for it in a dialog: connecting also switches it on,
 * while an integration that is already connected is only opened, because switching one off is the card's own switch.
 */
const ENTRIES: Entry[] = [
  { kind: 'github', label: 'GitHub', by: 'Code host', category: 'code', why: 'Pull requests, checks, reviews and the merge.', icon: <GitPullRequest /> },
  { kind: 'linear', label: 'Linear', by: 'Task source', category: 'tasks', why: 'Tasks assigned to you, and their states.', icon: <ListChecks /> },
  { kind: 'notion', label: 'Notion', by: 'Task source', category: 'tasks', why: 'Tasks assigned to you on one board.', icon: <NotebookText /> },
  { kind: 'obsidian', label: 'Obsidian', by: 'Task source', category: 'tasks', why: 'Notes in a vault on this computer. Only a note’s status line is ever rewritten.', icon: <NotebookText /> },
  { kind: 'typesafe', label: 'TypeSafe', by: 'Sizing and review', category: 'judgement', why: 'Sizes tasks and reads review comments. Without it every task counts as large.', icon: <ShieldCheck /> }
]
type GithubAuth = IntegrationsSettings['github']['auth']

/** GitHub's "new fine-grained token" page with the name and what Autopilot needs filled in (it opens, checks, reads logs and merges). */
const GITHUB_TOKEN_URL = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
  name: 'Forgeloop Autopilot', description: 'Forgeloop Autopilot: pull requests, checks and the merge',
  pull_requests: 'write', contents: 'write', issues: 'write', checks: 'read', actions: 'read'
}).toString()}`
const CATEGORIES: { id: string; label: string; icon: ReactNode }[] = [
  { id: 'all', label: 'All', icon: <LayoutGrid /> },
  { id: 'code', label: 'Code host', icon: <GitPullRequest /> },
  { id: 'tasks', label: 'Task sources', icon: <ListChecks /> },
  { id: 'judgement', label: 'Sizing and review', icon: <ShieldCheck /> }
]

export function IntegrationsPanel() {
  const settings = useLoad(() => api.settings.get())
  const status = useLoad(() => api.integrations.status())
  const [open, setOpen] = useState<Kind | undefined>()
  const [onlyConnected, setOnlyConnected] = useState(false)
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
  const connectedIds = ENTRIES.filter((e) => current[e.kind].enabled).map((e) => e.kind)

  const apps: AppEntry[] = ENTRIES.filter((e) => !onlyConnected || connectedIds.includes(e.kind)).map((e) => ({
    id: e.kind, name: e.label, by: e.by, description: e.why, icon: e.icon, categories: [e.category]
  }))
  const categories: AppCategory[] = CATEGORIES.map((c) => ({
    ...c, count: c.id === 'all' ? apps.length : apps.filter((a) => a.categories.includes(c.id)).length
  }))
  const entry = ENTRIES.find((e) => e.kind === open)

  return (
    <section className="ap-integrations" aria-label="Integrations">
      {problem ? <p role="alert">{problem}</p> : null}
      <AppDirectory
        scale={0.9}
        title="Integrations"
        description="The tools Autopilot works with. Connect one to switch it on and set it up."
        status={`${connectedIds.length} connected`}
        categories={categories}
        apps={apps}
        connectedIds={connectedIds}
        searchPlaceholder="Search integrations"
        labels={{ filter: onlyConnected ? 'Showing connected' : 'Connected only', noResults: (q) => (q ? `No integration matches “${q}”.` : 'No integration is connected yet.') }}
        onFilter={() => setOnlyConnected((v) => !v)}
        onConnectedChange={(app, connecting) => {
          if (connecting) void save({ ...current, [app.id as Kind]: { ...current[app.id as Kind], enabled: true } })
          setOpen(app.id as Kind)
        }}
      />
      <QualityCard />
      <Dialog open={!!entry} onOpenChange={(o) => { if (!o) setOpen(undefined) }}>
        {entry ? (
          <DialogContent title={`Set up ${entry.label}`} description="Choose how Autopilot signs in, then press Test connection. Nothing is sent until the integration is switched on." size="lg">
            {entry.kind === 'obsidian' ? (
              <ObsidianSetup current={current} status={status.data?.find((x) => x.kind === 'obsidian')} save={save} />
            ) : (
              <Setup entry={entry} current={current} status={status.data?.find((x) => x.kind === entry.kind)} save={save} guard={guard} />
            )}
          </DialogContent>
        ) : null}
      </Dialog>
    </section>
  )
}

/** The vaults the edition may open: a folder each. A vault has no key, only a folder that is never left (ADR-0109). */
function ObsidianSetup({ current, status, save }: { current: IntegrationsSettings; status: IntegrationStatus | undefined; save: (next: IntegrationsSettings) => Promise<void> }) {
  const [problem, setProblem] = useState<string | undefined>()
  const obsidian = current.obsidian
  const set = (patch: Partial<IntegrationsSettings['obsidian']>): Promise<void> => save({ ...current, obsidian: { ...obsidian, ...patch } })
  const add = async (): Promise<void> => {
    try {
      const path = await api.project.pickDirectory()
      if (!path) return
      const name = path.split('/').filter(Boolean).pop() ?? 'Vault'
      const taken = new Set(obsidian.vaults.map((v) => v.id))
      const base = trimChars(name.toLowerCase().replace(/[^\w-]+/g, '-'), '-').slice(0, 40) || 'vault'
      let id = base
      for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
      await set({ enabled: true, vaults: [...obsidian.vaults, { id, name, path }] })
      setProblem(undefined)
    } catch (error) {
      setProblem(errorText(error))
    }
  }
  return (
    <div className="ap-integration" aria-label="Set up Obsidian">
      <div className="ap-row">
        <Switch checked={obsidian.enabled} aria-label="Use Obsidian" onCheckedChange={(on) => void set({ enabled: on })} />
        <span>{obsidian.enabled ? 'Obsidian is on' : 'Obsidian is off'}</span>
        {status ? <span className="ap-faint">{status.detail}</span> : null}
      </div>
      <Callout tone="info" icon={<NotebookText size={16} />} title="What Autopilot does in a vault">
        It reads the notes of a folder you choose in a project’s setup. When a task moves, it rewrites that note’s status line and nothing else; it never edits the text of a note, and a follow-up is a new note with no status.
      </Callout>
      {problem ? <p role="alert">{problem}</p> : null}
      {obsidian.vaults.length === 0 ? <p className="ap-muted">No vault yet. Add the folder you open in Obsidian.</p> : null}
      <ul className="ap-list" aria-label="Vaults">
        {obsidian.vaults.map((vault) => (
          <li key={vault.id} className="ap-row">
            <strong>{vault.name}</strong>
            <span className="ap-code">{vault.path}</span>
            <Button size="sm" variant="ghost" onClick={() => void set({ vaults: obsidian.vaults.filter((v) => v.id !== vault.id) })} aria-label={`Remove ${vault.name}`}>Remove</Button>
          </li>
        ))}
      </ul>
      <Button size="sm" variant="secondary" onClick={() => void add()}>Add a vault</Button>
    </div>
  )
}

/** The kit's settings card for one integration, with how it signs in, a connection test and what only that integration needs. */
function Setup({ entry, current, status, save, guard }: {
  entry: Entry
  current: IntegrationsSettings
  status: IntegrationStatus | undefined
  save: (next: IntegrationsSettings) => Promise<void>
  guard: (action: () => Promise<unknown>) => Promise<void>
}) {
  const { kind, label, why, icon } = entry
  const [secret, setSecret] = useState('')
  const [result, setResult] = useState<{ ok: boolean; message: string; warnings: string[] } | undefined>()
  const savedBoardId = current.notion.databaseId ?? ''
  const [boardId, setBoardId] = useState(savedBoardId)
  const usesCli = kind === 'github' && current.github.auth === 'gh'
  const showKey = !usesCli

  // The kit card keeps only what is part of the integration itself (Notion's board); signing in and the test follow below it, in the order you do them.
  const fields: IntegrationField[] = kind === 'notion'
    ? ([
        { id: 'database', kind: 'text', label: 'Board database id', placeholder: 'The id of the database that holds your tasks', hint: 'Only tasks assigned to you on this board are picked up.' },
        ...(boardId.trim() !== savedBoardId ? [{ id: 'save-database', kind: 'action', label: 'Board', text: 'Save the board id', icon: <Check /> } as IntegrationField] : [])
      ] as IntegrationField[])
    : []
  const saveKey = (): void => void guard(async () => { await api.integrations.setSecret(kind, secret); setSecret(''); setResult(undefined) })
  const forgetKey = (): void => void guard(async () => { await api.integrations.clearSecret(kind); setResult(undefined) })
  const runTest = async (): Promise<void> => {
    try {
      const r = await api.integrations.test(kind)
      setResult({ ok: r.configured, message: r.account ? `Connected as ${r.account}.` : r.detail, warnings: r.warnings })
    } catch (error) {
      setResult({ ok: false, message: errorText(error), warnings: [] })
    }
  }
  const onAction = (id: string): void => {
    if (id === 'save-database') void save({ ...current, notion: { ...current.notion, databaseId: boardId.trim() || undefined } })
  }
  const chooseAuth = (auth: GithubAuth): void => {
    setResult(undefined)
    void save({ ...current, github: { ...current.github, auth } })
  }
  const badge = !status ? undefined : !status.enabled ? 'OFF' : status.configured ? 'ON' : usesCli ? 'NO LOGIN' : 'NO KEY'

  return (
    <div className="ap-integration" aria-label={`Set up ${label}`}>
      <IntegrationSettings
        icon={icon}
        name={label}
        badge={badge}
        description={<span title={why}>{why}</span>}
        enabled={current[kind].enabled}
        onEnabledChange={(on) => void save({ ...current, [kind]: { ...current[kind], enabled: on } })}
        fields={fields}
        {...(kind === 'notion' ? { values: { database: boardId }, onFieldChange: (_id: string, value: string) => setBoardId(value) } : {})}
        onAction={onAction}
      />
      {kind === 'github' ? (
        <div className="ap-integration__block">
          <span className="ap-integration__label" id="github-auth-label">Sign in with</span>
          <SegmentedControl
            variant="track"
            aria-label="How Autopilot signs in to GitHub"
            value={current.github.auth}
            onValueChange={(v) => chooseAuth(v as GithubAuth)}
            options={[
              { value: 'token', label: 'A token', icon: <KeyRound size={14} /> },
              { value: 'gh', label: 'GitHub CLI login', icon: <Terminal size={14} /> }
            ]}
          />
          {usesCli ? (
            <Callout tone="info" icon={<Terminal size={16} />} title="Uses the login you already did with gh">
              Autopilot asks the <code>gh</code> command for its token each time, so nothing is stored here. If the login expires, run <code>gh auth login</code> again.
              That login can reach every repository you can; a token limited to chosen repositories is safer.
            </Callout>
          ) : null}
        </div>
      ) : null}
      {showKey ? (
        <div className="ap-integration__key">
          <label htmlFor={`secret-${kind}`}>{kind === 'github' ? 'Token' : 'API key'}</label>
          <div className="ap-row">
            <SecretField
              id={`secret-${kind}`} mono autoComplete="off" wrapperClassName="ap-integration__input"
              placeholder={status?.hasSecret ? 'Saved. Type a new one to replace it' : kind === 'github' ? 'github_pat_…' : ''}
              value={secret} onChange={(e) => setSecret(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && secret) saveKey() }}
            />
            <Button size="sm" disabled={!secret} onClick={saveKey}>Save</Button>
            {status?.hasSecret ? <Button size="sm" variant="ghost" onClick={forgetKey} title="Removes it from this machine’s secret store.">Forget</Button> : null}
          </div>
          {kind === 'github' ? (
            <p className="ap-integration__help">
              No token yet?{' '}
              <a href={GITHUB_TOKEN_URL} target="_blank" rel="noreferrer noopener">Create one on GitHub <ExternalLink size={12} aria-hidden="true" /></a>
              . Limit it to your repositories; it needs Pull requests, Contents and Issues (write), and Checks and Actions (read).
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="ap-integration__block">
        <div className="ap-row">
          <Button size="sm" variant="secondary" onClick={() => void runTest()}><PlugZap size={14} aria-hidden="true" /> Test connection</Button>
          {!result ? <span className="ap-integration__help">{status?.detail}</span> : null}
        </div>
      </div>
      {result ? (
        <div className="ap-integration__block" role="status">
          <Callout tone={result.ok ? 'success' : 'danger'}>{result.message}</Callout>
          {result.warnings.map((w) => <Callout key={w} tone="warning">{w}</Callout>)}
        </div>
      ) : null}
      {kind === 'github' ? (
        <div className="ap-integration__option">
          <Switch id="github-ci" checked={(current.github.ci?.watch ?? false) && (current.github.ci?.autoFix ?? false)} aria-labelledby="github-ci-label" onCheckedChange={(on) => void save({ ...current, github: { ...current.github, ci: { ...current.github.ci, watch: on, autoFix: on } } })} />
          <div>
            <span id="github-ci-label" className="ap-integration__label">Follow and fix failing checks</span>
            <p className="ap-integration__help">Watches the pull requests Autopilot opens and fixes their failing checks. Required before a project can be switched on.</p>
          </div>
        </div>
      ) : null}
    </div>
  )
}
