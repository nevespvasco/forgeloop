import { useEffect, useMemo, useState } from 'react'
import { applyFactoryDefaults } from '@shared/factory-defaults-helpers'
import type { Factory } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState } from '@/components/EmptyState'
import { Select } from '@/components/Fields'
import { Link } from '@/components/Link'
import { PageHeader } from '@/components/PageHeader'
import { StatusPill } from '@/components/Badge'
import { errorMessage } from '@/lib/errors'
import { AUTOPILOT_STATE, autopilotNeedsYou } from '@/lib/autopilot'
import { pendingDecisions } from '@/lib/decisions'
import { factoryState } from '@/lib/factoryBoard'
import { applySetupChange } from '@/lib/factoryFlow'
import { formatRelative } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { rankProjects } from '@/lib/projectPicker'
import { FactoryCard, useLastRuns, useSchedules } from '@/features/factories/FactoryCard'
import { OnboardingCard } from '@/features/factories/OnboardingCard'
import { ProposeSetupDialog } from '@/features/factories/ProposeSetupDialog'
import { blankFactory, openFactory } from '@/features/factories/newFactory'
import { pickProjectFolder } from '@/features/factories/factoryActions'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { hasProviderFailure, useDoctor } from '@/state/doctor'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { toast } from '@/state/toasts'
import { rememberProject, rememberedProject, useComposerSeed } from './homeProject'
import './home.css'

/**
 * Says what a factory should do. Sending asks the planner for a setup and shows it for review; nothing is saved until the
 * user names it and presses Create (ADR-0082). The project is chosen first because it owns the folder (ADR-0046).
 */
function Composer() {
  const projects = useCatalog((s) => s.projects.data)
  const recents = useCatalog((s) => s.settings.data?.recentProjects)
  const settings = useCatalog((s) => s.settings.data)
  const ranked = useMemo(() => rankProjects(projects, recents), [projects, recents])
  const [task, setTask] = useState('')
  const [chosen, setChosen] = useState<string | undefined>(rememberedProject)
  const [drafting, setDrafting] = useState<Factory | null>(null)
  const [adding, setAdding] = useState(false)
  const seed = useComposerSeed((s) => s.seed)
  useEffect(() => {
    if (!seed) return
    setTask(seed.task)
    if (seed.projectId) setChosen(seed.projectId)
    useComposerSeed.getState().set(undefined)
  }, [seed])

  const project = ranked.find((p) => p.id === chosen) ?? ranked[0]

  const addFolder = async (): Promise<void> => {
    setAdding(true)
    try {
      const folder = await pickProjectFolder()
      if (!folder) return
      const created = await api.projects.createFromFolder(folder)
      useCatalog.getState().upsertProject(created)
      setChosen(created.id)
      rememberProject(created.id)
    } catch (error) {
      toast.error('Could not add the project', errorMessage(error))
    } finally {
      setAdding(false)
    }
  }

  const send = (): void => {
    const text = task.trim()
    if (!text || !project) return
    rememberProject(project.id)
    // The factory only exists in this dialog: the project decides the folder and the files, so those defaults are left out.
    const defaults = settings?.factoryDefaults
    const base: Factory = {
      ...blankFactory(),
      task: text,
      projectId: project.id,
      context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true, projectPath: project.path }
    }
    setDrafting(applyFactoryDefaults(base, defaults ? { ...defaults, context: undefined, workspace: undefined } : undefined, settings?.savedPresets))
  }

  const create = async (change: Parameters<typeof applySetupChange>[1], identity: { name: string; description: string } | undefined): Promise<void> => {
    if (!drafting) return
    try {
      const made = applySetupChange({ ...drafting, ...(identity ?? {}), createdAt: Date.now(), updatedAt: Date.now() }, change)
      openFactory(await api.factories.save(made), 'steps')
      setTask('')
      setDrafting(null)
    } catch (error) {
      toast.error('Could not create factory', errorMessage(error))
    }
  }

  if (projects.length === 0 || !project) {
    return (
      <EmptyState icon="folder" title="Start with a project folder" description="A factory works inside one project. Add the folder it should work in, then describe what it should do.">
        <Button variant="primary" icon="plus" loading={adding} onClick={() => void addFolder()}>Add a project folder</Button>
      </EmptyState>
    )
  }

  return (
    <section className="composer" aria-label="Describe a factory">
      <label className="sr-only" htmlFor="home-task">What should a factory do?</label>
      <textarea
        id="home-task"
        className="composer__input"
        rows={4}
        value={task}
        placeholder="What should a factory do? e.g. Add input validation to the signup form, with tests"
        onChange={(e) => setTask(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && task.trim()) {
            e.preventDefault()
            send()
          }
        }}
      />
      <div className="composer__bar">
        <label className="composer__project">
          <span className="sr-only">Project</span>
          <Select
            value={project.id}
            onChange={(e) => (e.target.value === '__add' ? void addFolder() : setChosen(e.target.value))}
            disabled={adding}
          >
            {ranked.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            <option value="__add">Add a project folder…</option>
          </Select>
        </label>
        <span className="spacer" />
        <Button variant="primary" icon="sparkles" disabled={task.trim() === ''} onClick={send} shortcut="mod+enter">Draft a factory</Button>
      </div>
      {drafting ? (
        <ProposeSetupDialog
          open
          factory={drafting}
          start="draft"
          identity={{ projectId: project.id }}
          onClose={() => setDrafting(null)}
          onApply={(change, identity) => void create(change, identity)}
        />
      ) : null}
    </section>
  )
}

function Panel({ title, to, action, children }: { title: string; to?: Parameters<typeof Link>[0]['to']; action?: string; children: React.ReactNode }) {
  return (
    <section className="home-panel" aria-label={title}>
      <header className="home-panel__head">
        <h2 className="home-panel__title">{title}</h2>
        {to && action ? <Link to={to} className="home-panel__more">{action}</Link> : null}
      </header>
      {children}
    </section>
  )
}

function NeedsYou() {
  const live = useRuns((s) => s.live)
  const finished = useRuns((s) => s.finishedTick)
  const decisions = useMemo(() => pendingDecisions(live).slice(0, 4), [live])
  // Tasks autopilot stopped on (ADR-0085). A failed read just shows none: Home must not break over it.
  const { data: records } = useAsync(() => api.autopilot.records().catch(() => []), [finished])
  const stuck = useMemo(() => autopilotNeedsYou(records ?? []).slice(0, 4), [records])
  return (
    <Panel title="Needs you" to={{ page: 'work', tab: 'decisions' }} action="Open decisions">
      {decisions.length === 0 && stuck.length === 0 ? (
        <p className="muted home-panel__empty">Nothing is waiting for you.</p>
      ) : (
        <ul className="home-list">
          {decisions.map((d) => (
            <li key={d.key}>
              <Link to={{ page: 'work', tab: 'decisions' }} className="home-list__row">
                <span className="truncate"><strong>{d.factoryName}</strong> <span className="muted">· {d.step.title}</span></span>
                <time className="faint" dateTime={new Date(d.since).toISOString()}>{formatRelative(d.since)}</time>
              </Link>
            </li>
          ))}
          {stuck.map((r) => (
            <li key={`autopilot:${r.projectId}:${r.title}:${r.createdAt}`}>
              <Link to={{ page: 'projects', id: r.projectId, tab: 'workspace' }} className="home-list__row">
                <span className="truncate"><strong>{r.title}</strong> <span className="muted">· Autopilot: {AUTOPILOT_STATE[r.state].label.toLowerCase()}{r.reason ? ` · ${r.reason}` : ''}</span></span>
                <time className="faint" dateTime={new Date(r.updatedAt).toISOString()}>{formatRelative(r.updatedAt)}</time>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function RecentRuns() {
  const finished = useRuns((s) => s.finishedTick)
  const started = useRuns((s) => s.startedTick)
  const live = useLiveSummaries()
  const { data, error } = useAsync(() => api.runs.list({ limit: 8 }), [finished, started])
  const rows = useMemo(() => {
    const byId = new Map((data ?? []).map((r) => [r.id, r]))
    for (const run of Object.values(live)) byId.set(run.id, run)
    return [...byId.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, 6)
  }, [data, live])
  return (
    <Panel title="Recent runs" to={{ page: 'history' }} action="History">
      {error ? (
        <p className="muted home-panel__empty" role="alert">Could not load runs.</p>
      ) : data === undefined ? (
        <p className="muted home-panel__empty">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="muted home-panel__empty">No runs yet.</p>
      ) : (
        <ul className="home-list">
          {rows.map((r) => (
            <li key={r.id}>
              <Link to={{ page: 'history', runId: r.id }} className="home-list__row">
                <span className="truncate">{r.factoryName}</span>
                <span className="home-list__end">
                  <StatusPill status={r.status} />
                  <time className="faint" dateTime={new Date(r.startedAt).toISOString()}>{formatRelative(r.startedAt)}</time>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function RecentFactories() {
  const all = useCatalog((s) => s.factories.data)
  const lastRuns = useLastRuns()
  const schedules = useSchedules()
  const recent = useMemo(
    () => all.filter((f) => f.archivedAt === undefined).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6),
    [all]
  )
  if (recent.length === 0) return null
  return (
    <section className="home-section" aria-label="Recent factories">
      <header className="home-panel__head">
        <h2 className="home-panel__title">Recent factories</h2>
        <Link to={{ page: 'factories' }} className="home-panel__more">All factories</Link>
      </header>
      <ul className="card-grid factory-grid" aria-label="Recent factories">
        {recent.map((factory) => {
          const lastRun = lastRuns?.get(factory.id)
          return <FactoryCard key={factory.id} factory={factory} state={factoryState(factory, lastRun)} lastRun={lastRun} runsKnown={lastRuns !== undefined} schedule={schedules.get(factory.id)} />
        })}
      </ul>
    </section>
  )
}

export function HomePage() {
  useDocumentTitle('Home · Forgeloop')
  const providers = useCatalog((s) => s.providers)
  const checks = useDoctor((s) => s.checks)
  const doctorState = useDoctor((s) => s.state)
  useEffect(() => {
    void useDoctor.getState().load()
  }, [])
  const needsProvider =
    doctorState === 'ready' || checks.length > 0
      ? hasProviderFailure(checks)
      : providers.state === 'ready' && !providers.data.some(isProviderUsable)

  return (
    <div className="page">
      <PageHeader title="Home" subtitle="Describe what you want done. A model drafts the steps; you decide what to keep." />
      <div className="page__inner home">
        {needsProvider ? <OnboardingCard /> : <Composer />}
        <div className="home__panels">
          <NeedsYou />
          <RecentRuns />
        </div>
        <RecentFactories />
      </div>
    </div>
  )
}
