import { useState, type ReactNode } from 'react'
import { AppDirectory, Button, Dialog, DialogContent, IntegrationSettings, SecretField, Switch, type AppCategory, type AppEntry, type IntegrationField } from '@nevespvasco/dark-ui-kit'
import { Check, GitPullRequest, KeyRound, LayoutGrid, ListChecks, NotebookText, PlugZap, ShieldCheck } from 'lucide-react'
import type { IntegrationKind, IntegrationsSettings, IntegrationStatus } from '@shared/domain'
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
  { kind: 'typesafe', label: 'TypeSafe', by: 'Sizing and review', category: 'judgement', why: 'Sizes tasks and reads review comments. Without it every task counts as large.', icon: <ShieldCheck /> }
]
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
      <Dialog open={!!entry} onOpenChange={(o) => { if (!o) setOpen(undefined) }}>
        {entry ? (
          <DialogContent title="Integration settings" description={`Switch ${entry.label} on or off, and give it what it needs.`} size="lg">
            <Setup entry={entry} current={current} status={status.data?.find((x) => x.kind === entry.kind)} save={save} guard={guard} />
          </DialogContent>
        ) : null}
      </Dialog>
    </section>
  )
}

/** The kit's settings card for one integration, with its key, a connection test and what only that integration needs. */
function Setup({ entry, current, status, save, guard }: {
  entry: Entry
  current: IntegrationsSettings
  status: IntegrationStatus | undefined
  save: (next: IntegrationsSettings) => Promise<void>
  guard: (action: () => Promise<unknown>) => Promise<void>
}) {
  const { kind, label, why, icon } = entry
  const [secret, setSecret] = useState('')
  const [note, setNote] = useState<string | undefined>()
  const savedBoardId = current.notion.databaseId ?? ''
  const [boardId, setBoardId] = useState(savedBoardId)

  const fields: IntegrationField[] = [
    { id: 'test', kind: 'action', label: 'Connection', text: 'Test connection', hint: note ?? status?.detail ?? '', icon: <PlugZap /> },
    ...(kind === 'notion'
      ? ([
          { id: 'database', kind: 'text', label: 'Board database id', placeholder: 'The id of the database that holds your tasks', hint: 'Only tasks assigned to you on this board are picked up.' },
          ...(boardId.trim() !== savedBoardId ? [{ id: 'save-database', kind: 'action', label: 'Board', text: 'Save the board id', icon: <Check /> } as IntegrationField] : [])
        ] as IntegrationField[])
      : []),
    ...(status?.hasSecret ? ([{ id: 'forget', kind: 'action', label: 'Key', text: 'Forget the key', hint: 'Removes it from this machine’s secret store.', icon: <KeyRound /> }] as IntegrationField[]) : [])
  ]
  const onAction = (id: string): void => {
    if (id === 'test') void guard(async () => { const r = await api.integrations.test(kind); setNote(r.account ? `Connected as ${r.account}.` : r.detail) })
    if (id === 'forget') void guard(() => api.integrations.clearSecret(kind))
    if (id === 'save-database') void save({ ...current, notion: { ...current.notion, databaseId: boardId.trim() || undefined } })
  }

  return (
    <div className="ap-integration" aria-label={`Set up ${label}`}>
      <IntegrationSettings
        icon={icon}
        name={label}
        badge={status ? (status.enabled ? (status.configured ? 'ON' : 'NO KEY') : 'OFF') : undefined}
        description={<span title={why}>{why}</span>}
        enabled={current[kind].enabled}
        onEnabledChange={(on) => void save({ ...current, [kind]: { ...current[kind], enabled: on } })}
        fields={fields}
        {...(kind === 'notion' ? { values: { database: boardId }, onFieldChange: (_id: string, value: string) => setBoardId(value) } : {})}
        onAction={onAction}
      />
      <div className="ap-integration__key">
        <label htmlFor={`secret-${kind}`}>{kind === 'github' ? 'Token' : 'API key'}</label>
        <div className="ap-row">
          <SecretField
            id={`secret-${kind}`} mono autoComplete="off" wrapperClassName="ap-integration__input"
            placeholder={status?.hasSecret ? 'Saved. Type a new one to replace it' : ''}
            value={secret} onChange={(e) => setSecret(e.target.value)}
          />
          <Button size="sm" disabled={!secret} onClick={() => void guard(async () => { await api.integrations.setSecret(kind, secret); setSecret('') })}>Save</Button>
        </div>
      </div>
      {kind === 'github' ? (
        <div className="ap-row">
          <Switch checked={(current.github.ci?.watch ?? false) && (current.github.ci?.autoFix ?? false)} aria-label="Follow and fix pull request checks" onCheckedChange={(on) => void save({ ...current, github: { ...current.github, ci: { ...current.github.ci, watch: on, autoFix: on } } })} />
          <span>Follow and fix the checks of the pull requests it opens (needed before a project can be switched on)</span>
        </div>
      ) : null}
    </div>
  )
}
