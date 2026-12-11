import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AgentPlan } from '@nevespvasco/dark-ui-kit'
import { ChatComposer } from '@nevespvasco/dark-ui-kit'
import type { SetupProposal } from '@shared/api'
import { newId } from '@shared/domain-helpers'
import { api } from '@/api'
import { Badge, StatusPill } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { KindGlyph } from '@/components/KindGlyph'
import { ThinkingIndicator } from '@/components/ThinkingIndicator'
import { AUTOPILOT_STATE, autopilotNeedsYou } from '@/lib/autopilot'
import { pendingDecisions } from '@/lib/decisions'
import { errorMessage } from '@/lib/errors'
import { factoryState } from '@/lib/factoryBoard'
import { formatRelative, pluralize } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { composeBrief, factoryFromProposal, latestProposal, proposalName, userRequests, type ChatTurn } from '@/lib/homeChat'
import { createStep, KIND_META } from '@/lib/steps'
import { applyPlanEdits, toPlanSteps, type KitPlanStep } from '@/kit/plan'
import { FactoryCard, useLastRuns, useSchedules } from '@/features/factories/list/FactoryCard'
import { OnboardingCard } from '@/features/factories/list/OnboardingCard'
import { openFactory } from '@/features/factories/newFactory'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { hasProviderFailure, useDoctor } from '@/state/doctor'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { toast } from '@/state/toasts'
import { useUi } from '@/state/ui'
import { rememberProject, rememberedProject, useComposerSeed } from './homeProject'
import './home.css'
import '@/features/factories/list/list.css'

const EXAMPLES = [
  'Review every pull request for security issues and leave the findings as a comment',
  'Fix the failing tests one at a time, with a review after each fix',
  'Write release notes from the pull requests merged since the last tag',
  'Add an API endpoint with input validation and tests'
]

const THINKING = ['Reading what you asked', 'Choosing the steps', 'Picking a model for each step', 'Checking which skills fit']

/**
 * The conversation on Home (ADR-0087, amending ADR-0082): it drafts one factory. The first message says what the factory should do; each later
 * message changes the draft, and the planner answers with the whole factory again. Nothing is saved until "Create factory";
 * the conversation lives as long as the page.
 */
function DraftChat({ below }: { below: ReactNode }) {
  const projects = useCatalog((s) => s.projects.data)
  const projectsState = useCatalog((s) => s.projects.state)
  const factories = useCatalog((s) => s.factories.data)
  const settings = useCatalog((s) => s.settings.data)
  const openProjects = useMemo(() => projects.filter((p) => p.archivedAt === undefined), [projects])
  const [projectId, setProjectIdState] = useState<string | undefined>(rememberedProject)
  const setProjectId = (id: string): void => {
    setProjectIdState(id)
    rememberProject(id)
  }
  const project = openProjects.find((p) => p.id === projectId) ?? openProjects[0]
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const requestId = useRef(0)
  const endRef = useRef<HTMLDivElement>(null)

  // A follow-up the agent proposed arrives as a seed (ADR-0084): it fills the composer once and picks its project.
  const seed = useComposerSeed((s) => s.seed)
  useEffect(() => {
    if (!seed) return
    setDraft(seed.task)
    if (seed.projectId) setProjectIdState(seed.projectId)
    useComposerSeed.getState().set(undefined)
  }, [seed])

  // A newer message, or leaving the page, owns the answer: a late reply to an older one is dropped.
  useEffect(
    () => () => {
      requestId.current++
    },
    []
  )
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })
  }, [turns.length, busy])

  const ask = async (conversation: readonly ChatTurn[]): Promise<void> => {
    if (!project) return
    const mine = ++requestId.current
    setBusy(true)
    try {
      const proposal = await api.planner.proposeSetup({
        task: composeBrief(userRequests(conversation)),
        ...(settings?.defaultProviderId ? { providerId: settings.defaultProviderId } : {}),
        projectPath: project.path
      })
      if (mine !== requestId.current) return
      setTurns((now) => [...now, { id: newId('turn'), role: 'assistant', kind: 'proposal', proposal }])
    } catch (error) {
      if (mine !== requestId.current) return
      setTurns((now) => [...now, { id: newId('turn'), role: 'assistant', kind: 'error', message: errorMessage(error) }])
    } finally {
      if (mine === requestId.current) setBusy(false)
    }
  }

  const send = (text: string): void => {
    const trimmed = text.trim()
    if (!trimmed || busy || !project) return
    const next: ChatTurn[] = [...turns, { id: newId('turn'), role: 'user', text: trimmed }]
    setTurns(next)
    setDraft('')
    void ask(next)
  }

  const retry = (): void => {
    // Drop the failed answer and ask again with the same messages.
    const next = turns.filter((t, i) => !(i === turns.length - 1 && t.role === 'assistant' && t.kind === 'error'))
    setTurns(next)
    void ask(next)
  }

  const startOver = (): void => {
    requestId.current++
    setTurns([])
    setBusy(false)
    setDraft('')
  }

  const create = async (proposal: SetupProposal): Promise<void> => {
    if (!project || creating) return
    setCreating(true)
    try {
      const first = userRequests(turns)[0] ?? ''
      const name = proposalName(proposal, first, factories, project.id)
      const saved = await api.factories.save(factoryFromProposal(proposal, { projectId: project.id, task: first, name, settings }))
      toast.success('Factory created', `${saved.name} · ${pluralize(saved.steps.length, 'step')}`)
      openFactory(saved, 'steps')
    } catch (error) {
      toast.error('Could not create factory', errorMessage(error))
      setCreating(false)
    }
  }

  if (projectsState !== 'ready' && openProjects.length === 0) {
    return (
      <div className="page home">
        <div className="home__inner" aria-busy="true" />
      </div>
    )
  }

  if (!project) {
    return (
      <div className="page home">
        <div className="home__inner home__inner--center">
          <EmptyState icon="folder" title="Add a project to start" description="A factory works in a project folder: its files are what the steps read and change.">
            <Button variant="primary" icon="plus" onClick={() => useUi.getState().setNewFactoryOpen(true)}>Add a project folder…</Button>
          </EmptyState>
        </div>
      </div>
    )
  }

  const current = latestProposal(turns)
  const composer = (
    <ChatComposer
      className="home-composer"
      value={draft}
      onValueChange={setDraft}
      onSubmit={send}
      sending={busy}
      disabled={creating}
      size={turns.length === 0 ? 'default' : 'compact'}
      placeholder={turns.length === 0 ? 'Describe what the factory should do…' : 'Ask for a change: add a step, drop one, use a cheaper model…'}
      modes={openProjects.map((p) => ({ value: p.id, label: p.name, description: p.path }))}
      mode={project.id}
      onModeChange={setProjectId}
    />
  )

  return (
    <div className="page home">
      <div className={`home__inner${turns.length === 0 ? ' home__inner--center' : ''}`}>
        {turns.length === 0 ? (
          <header className="home__hello">
            <span className="home__mark" aria-hidden="true"><Icon name="sparkles" size={20} /></span>
            <h1 className="home__title">What should a factory do?</h1>
            <p className="home__lead">
              Describe the work. Forgeloop drafts the steps, you change them by replying, and nothing is saved until you create it.
            </p>
          </header>
        ) : (
          <div className="home__bar">
            <span className="home__bar-title">Drafting in <strong>{project.name}</strong></span>
            <Button variant="ghost" size="sm" icon="refresh" onClick={startOver}>Start over</Button>
          </div>
        )}

        {turns.length > 0 ? (
          <div className="home__log" role="log" aria-label="Conversation" aria-live="polite">
            {turns.map((turn) =>
              turn.role === 'user' ? (
                <div key={turn.id} className="home-msg home-msg--user">
                  <p>{turn.text}</p>
                </div>
              ) : turn.kind === 'error' ? (
                <div key={turn.id} className="home-msg home-msg--assistant">
                  <Card>
                    <ErrorState compact title="Could not draft the factory" message={turn.message} onRetry={turn === turns.at(-1) ? retry : undefined} />
                  </Card>
                </div>
              ) : (
                <div key={turn.id} className="home-msg home-msg--assistant">
                  <ProposalCard
                    proposal={turn.proposal}
                    name={proposalName(turn.proposal, userRequests(turns)[0] ?? '', factories, project.id)}
                    latest={turn.proposal === current}
                    creating={creating}
                    onCreate={(edited) => void create(edited)}
                    onCancel={startOver}
                  />
                </div>
              )
            )}
            {busy ? (
              <div className="home-msg home-msg--assistant">
                <ThinkingIndicator phases={THINKING} label="Drafting the factory" />
              </div>
            ) : null}
            <div ref={endRef} />
          </div>
        ) : null}

        <div className={turns.length === 0 ? 'home__compose' : 'home__compose home__compose--docked'}>{composer}</div>

        {turns.length === 0 ? (
          <ul className="home__examples" aria-label="Examples">
            {EXAMPLES.map((example) => (
              <li key={example}>
                <Button variant="secondary" size="sm" onClick={() => setDraft(example)}>{example}</Button>
              </li>
            ))}
          </ul>
        ) : null}

        {turns.length === 0 ? below : null}
      </div>
    </div>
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

/**
 * Home: the conversation that drafts a factory (ADR-0087) and, below it, what needs you, recent runs and recent factories
 * (ADR-0082). With no usable provider the setup card takes the conversation's place: nothing could draft yet.
 */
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

  const below = (
    <div className="home__below">
      <div className="home__panels">
        <NeedsYou />
        <RecentRuns />
      </div>
      <RecentFactories />
    </div>
  )

  if (needsProvider) {
    return (
      <div className="page home">
        <div className="home__inner">
          <OnboardingCard />
          {below}
        </div>
      </div>
    )
  }
  return <DraftChat below={below} />
}

function ProposalCard({ proposal, name, latest, creating, onCreate, onCancel }: { proposal: SetupProposal; name: string; latest: boolean; creating: boolean; onCreate(proposal: SetupProposal): void; onCancel(): void }) {
  const [edited, setEdited] = useState<KitPlanStep[] | null>(null)
  const planSteps = useMemo(() => toPlanSteps(proposal.steps, (kind) => KIND_META[kind].label), [proposal])
  if (latest) {
    return (
      <Card className="home-proposal" aria-label={`Draft: ${name}`}>
        <div className="home-proposal__facts">
          <Badge icon="layers">{pluralize(proposal.steps.length, 'step')}</Badge>
          <Badge>{proposal.modelStrategy === 'by-kind' ? 'A model per difficulty' : 'One model'}</Badge>
          {proposal.skills.map((skill) => (
            <Badge key={skill} tone="info" icon="bookmark">{skill}</Badge>
          ))}
        </div>
        <AgentPlan
          className="home-plan"
          title={name}
          steps={planSteps}
          phase="edit"
          hint="Rename or reorder the steps, or reply below to change the draft."
          onStepsChange={setEdited}
          onCancel={onCancel}
          onRun={(steps) => onCreate({ ...proposal, steps: applyPlanEdits(proposal.steps, steps, (title) => ({ ...createStep('generate'), title })) })}
          labels={{ run: creating ? 'Creating…' : 'Create factory', cancel: 'Start over' }}
        />
        {edited ? null : proposal.description ? <p className="home-proposal__description">{proposal.description}</p> : null}
      </Card>
    )
  }
  return (
    <Card className={`home-proposal${latest ? '' : ' home-proposal--older'}`} aria-label={`Draft: ${name}`}>
      <div className="home-proposal__head">
        <div className="home-proposal__titles">
          <h2 className="home-proposal__name">{name}</h2>
          {proposal.description ? <p className="home-proposal__description">{proposal.description}</p> : null}
        </div>
        <Badge>Earlier draft</Badge>
      </div>
      <div className="home-proposal__facts">
        <Badge icon="layers">{pluralize(proposal.steps.length, 'step')}</Badge>
        <Badge>{proposal.modelStrategy === 'by-kind' ? 'A model per difficulty' : 'One model'}</Badge>
        {proposal.skills.map((skill) => (
          <Badge key={skill} tone="info" icon="bookmark">{skill}</Badge>
        ))}
      </div>
      <ol className="home-proposal__steps">
        {proposal.steps.map((step, i) => (
          <li key={step.id} className="home-proposal__step">
            <span className="home-proposal__index">{i + 1}</span>
            <KindGlyph kind={step.kind} />
            <span className="home-proposal__step-title truncate">{step.title}</span>
            <span className="home-proposal__step-kind">{KIND_META[step.kind].label}</span>
          </li>
        ))}
      </ol>
    </Card>
  )
}
