import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AgentPlan, ChatComposer } from 'aifactory-ui'
import type { SetupProposal } from '@shared/api'
import type { RunStatus } from '@shared/domain'
import { newId } from '@shared/domain-helpers'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { PageHeader } from '@/components/PageHeader'
import { Row, Rows, RowsHeading } from '@/components/Rows'
import { SkeletonBlock } from '@/components/Skeleton'
import { SplitView } from '@/components/SplitView'
import { ThinkingIndicator } from '@/components/ThinkingIndicator'
import { pendingDecisions } from '@/lib/decisions'
import { overlayLive } from '@/lib/board'
import { errorMessage } from '@/lib/errors'
import { formatRelative, pluralize } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { composeBrief, factoryFromProposal, latestProposal, proposalName, userRequests, type ChatTurn } from '@/lib/homeChat'
import { RUN_STATUS_LABEL } from '@/lib/runs'
import { createStep, KIND_META } from '@/lib/steps'
import { applyPlanEdits, toPlanSteps } from '@/kit/plan'
import { OnboardingCard } from '@/features/factories/list/OnboardingCard'
import { addProjectFromFolder } from '@/features/projects/projectActions'
import { gateLabel } from '@/features/runs/GatePanel'
import { openFactory } from '@/features/factories/newFactory'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { hasProviderFailure, useDoctor } from '@/state/doctor'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { toast } from '@/state/toasts'
import { rememberProject, rememberedProject, useComposerSeed } from './homeProject'
import './home.css'

const EXAMPLES = [
  'Review every pull request for security issues and leave the findings as a comment',
  'Fix the failing tests one at a time, with a review after each fix',
  'Write release notes from the pull requests merged since the last tag'
]

const THINKING = ['Reading what you asked', 'Choosing the steps', 'Picking a model for each step', 'Checking which skills fit']

/**
 * The conversation on Home (ADR-0087, amending ADR-0082): it drafts one factory. The first message says what the factory should do; each later
 * message changes the draft, and the planner answers with the whole factory again. Nothing is saved until "Create factory";
 * the conversation lives as long as the page. Beside it stands `activity` before the first message, and the draft after it.
 */
function DraftChat({ activity }: { activity: ReactNode }) {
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
  const logRef = useRef<HTMLDivElement>(null)

  // A follow-up the agent proposed arrives as a seed (ADR-0084): it fills the composer once and picks its project.
  const seed = useComposerSeed((s) => s.seed)
  useEffect(() => {
    if (!seed) return
    if (seed.task) setDraft(seed.task)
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
    // Only what holds the conversation scrolls (both panes together where they are stacked): `scrollIntoView` would move the whole window with it.
    const log = logRef.current
    if (!log) return
    const stacked = log.closest('.split--stack > div')
    if (log.scrollHeight > log.clientHeight || !stacked) log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' })
    else stacked.scrollTo({ top: stacked.scrollTop + log.getBoundingClientRect().bottom - stacked.getBoundingClientRect().bottom + stacked.clientHeight / 2, behavior: 'smooth' })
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
    return <div className="page"><h1 className="sr-only">Home</h1><div className="page__body"><SkeletonBlock rows={4} label="Loading projects" /></div></div>
  }

  if (!project) {
    return (
      <div className="page">
        <h1 className="sr-only">Home</h1>
        <EmptyState icon="folder" title="Add a project to start" description="A factory works in a project folder: the steps read and change its files.">
          <Button variant="primary" icon="plus" onClick={() => void addProjectFromFolder()}>Add project…</Button>
        </EmptyState>
      </div>
    )
  }

  const current = latestProposal(turns)
  const started = turns.length > 0
  const nameOf = (proposal: SetupProposal): string => proposalName(proposal, userRequests(turns)[0] ?? '', factories, project.id)
  // The kit names the text field by `labels.message`; keep the name the visible hint has always given it.
  const composerHint = turns.length === 0 ? 'Describe what the factory should do…' : 'Ask for a change…'
  const composer = (
    <ChatComposer
      className="home-composer"
      value={draft}
      onValueChange={setDraft}
      onSubmit={send}
      sending={busy}
      disabled={creating}
      size={turns.length === 0 ? 'default' : 'compact'}
      placeholder={composerHint}
      labels={{ message: composerHint }}
      // The draft was made for one project's files and skills, so the project is chosen before the first message only.
      {...(turns.length === 0
        ? { modes: openProjects.map((p) => ({ value: p.id, label: p.name, description: p.path })), mode: project.id, onModeChange: setProjectId }
        : {})}
    />
  )

  return (
    <div className="page">
      {/* A finished draft has its own Start over beside Create. */}
      {started ? <PageHeader title={`Drafting in ${project.name}`} actions={current ? undefined : <Button icon="refresh" onClick={startOver}>Start over</Button>} /> : null}
      <SplitView
        name="home"
        detailLabel={started ? 'Draft' : 'Activity'}
        initial={42}
        detail={
          !started ? (
            activity
          ) : current ? (
            <DraftPlan key={turns.findLast((t) => t.role === 'assistant' && t.kind === 'proposal')?.id} proposal={current} name={nameOf(current)} creating={creating} onCreate={(edited) => void create(edited)} onCancel={startOver} />
          ) : (
            <p className="home-draft-empty">The draft of the steps shows up here.</p>
          )
        }
      >
        <div className={`home${started ? ' home--started' : ''}`}>
          {started ? (
            <div key="log" ref={logRef} className="home__log" role="log" aria-label="Conversation" aria-live="polite">
              {turns.map((turn) =>
                turn.role === 'user' ? (
                  <p key={turn.id} className="home-msg">{turn.text}</p>
                ) : turn.kind === 'error' ? (
                  <ErrorState key={turn.id} compact title="Could not draft the factory" message={turn.message} onRetry={turn === turns.at(-1) ? retry : undefined} />
                ) : (
                  <Drafted key={turn.id} proposal={turn.proposal} name={nameOf(turn.proposal)} latest={turn.proposal === current} />
                )
              )}
              {busy ? <ThinkingIndicator phases={THINKING} label="Drafting the factory" /> : null}
            </div>
          ) : (
            <header key="hello" className="home__hello">
              <h1 className="home__title">What should a factory do?</h1>
              <p className="home__lead">Describe the work and get a draft of the steps. Nothing is saved until you create it.</p>
            </header>
          )}
          <div key="compose" className="home__compose">{composer}</div>
          {started ? null : (
            <ul className="home__examples" aria-label="Examples">
              {EXAMPLES.map((example) => (
                <li key={example}>
                  <Button variant="secondary" size="sm" onClick={() => setDraft(example)}>{example}</Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </SplitView>
    </div>
  )
}

const strategyLabel = (proposal: SetupProposal): string => (proposal.modelStrategy === 'by-kind' ? 'A model per difficulty' : 'One model')

/** The answer in the conversation. The latest draft's steps are beside it; an earlier one keeps its own here, to read. */
function Drafted({ proposal, name, latest }: { proposal: SetupProposal; name: string; latest: boolean }) {
  return (
    <section className={`home-drafted${latest ? '' : ' home-drafted--older'}`} aria-label={`${latest ? 'Draft' : 'Earlier draft'}: ${name}`}>
      <h2>{name}</h2>
      {proposal.description ? <p>{proposal.description}</p> : null}
      <p className="faint">{latest ? '' : 'Earlier draft · '}{pluralize(proposal.steps.length, 'step')} · {strategyLabel(proposal)}</p>
      {latest ? null : (
        <ol>
          {proposal.steps.map((step) => <li key={step.id}>{step.title} <span className="faint">· {KIND_META[step.kind].label}</span></li>)}
        </ol>
      )}
    </section>
  )
}

/** The draft itself, in the right pane: the kit's plan, where the steps are renamed, moved, removed and added before the factory is made. */
function DraftPlan({ proposal, name, creating, onCreate, onCancel }: { proposal: SetupProposal; name: string; creating: boolean; onCreate(proposal: SetupProposal): void; onCancel(): void }) {
  const planSteps = useMemo(() => toPlanSteps(proposal.steps, (kind) => KIND_META[kind].label), [proposal])
  return (
    <div className="pane__scroll home-draft">
      <AgentPlan
        className="home-plan"
        title={name}
        steps={planSteps}
        phase="edit"
        hint="Rename or reorder the steps here."
        onCancel={onCancel}
        onRun={(steps) => onCreate({ ...proposal, steps: applyPlanEdits(proposal.steps, steps, (title) => ({ ...createStep('generate'), title })) })}
        labels={{ run: creating ? 'Creating…' : 'Create factory', cancel: 'Start over' }}
      />
      <dl className="facts home-draft__facts">
        <dt>Models</dt>
        <dd>{strategyLabel(proposal)}</dd>
        {proposal.skills.length > 0 ? <><dt>Skills</dt><dd>{proposal.skills.join(', ')}</dd></> : null}
      </dl>
    </div>
  )
}

const NEEDS_SHOWN = 5
const RUNS_SHOWN = 12

/** Only what asks for attention is coloured. */
const STATUS_TONE: Partial<Record<RunStatus, string>> = { failed: ' home-status--error', running: ' home-status--info' }

/** What waits for a person, when something does, then the last runs. Null with neither: the pane is then not there at all. */
function useActivity(): ReactNode {
  const live = useRuns((s) => s.live)
  const decisions = useMemo(() => pendingDecisions(live), [live])
  const started = useRuns((s) => s.startedTick)
  const finished = useRuns((s) => s.finishedTick)
  const summaries = useLiveSummaries()
  const { data, error, reload } = useAsync(() => api.runs.list({ limit: 20 }), [finished, started])
  const runs = useMemo(() => {
    // A run that waits is already in "Needs you".
    return overlayLive(data ?? [], summaries).filter((r) => r.status !== 'awaiting-approval').sort((a, b) => b.startedAt - a.startedAt).slice(0, RUNS_SHOWN)
  }, [data, summaries])
  if (decisions.length === 0 && data !== undefined && !error && runs.length === 0) return null
  return (
    <div className="pane__scroll">
      {decisions.length > 0 ? (
        <section aria-label="Needs you">
          <RowsHeading count={decisions.length} end={<Link to={{ page: 'needs-you' }}>{decisions.length > NEEDS_SHOWN ? 'See all' : 'Answer'}</Link>}>Needs you</RowsHeading>
          <Rows label="Waiting for your answer">
            {decisions.slice(0, NEEDS_SHOWN).map((d) => (
              <Row key={d.key} to={{ page: 'needs-you' }} icon={<span className="home-waiting"><Icon name="bell" size={16} /></span>} title={gateLabel(d.step, d.gate)} sub={d.factoryName} end={formatRelative(d.since)} />
            ))}
          </Rows>
        </section>
      ) : null}
      {error ? (
        <ErrorState compact title="Could not load runs" message={error} onRetry={reload} />
      ) : data === undefined ? (
        <div className="pane__body"><SkeletonBlock rows={5} label="Loading runs" /></div>
      ) : runs.length > 0 ? (
        <section aria-label="Recent runs">
          <RowsHeading end={<Link to={{ page: 'history' }}>All runs</Link>}>Recent runs</RowsHeading>
          <Rows label="Recent runs">
            {runs.map((r) => (
              <Row key={r.id} to={{ page: 'history', runId: r.id }} title={r.factoryName} sub={r.input} end={<><span className={`home-status${STATUS_TONE[r.status] ?? ''}`}>{RUN_STATUS_LABEL[r.status]}</span><span>{formatRelative(r.startedAt)}</span></>} />
            ))}
          </Rows>
        </section>
      ) : null}
    </div>
  )
}

/**
 * Home: the conversation that drafts a factory (ADR-0087), with what needs you and the last runs in the pane beside it
 * (ADR-0082, ADR-0177). With no usable provider the setup card takes the conversation's place: nothing could draft yet.
 */
export function HomePage() {
  useDocumentTitle('Home · Forgeloop')
  const activity = useActivity()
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

  if (needsProvider) {
    return (
      <div className="page">
        <h1 className="sr-only">Home</h1>
        <SplitView name="home" detailLabel="Activity" initial={42} detail={activity}>
          <div className="home"><OnboardingCard /></div>
        </SplitView>
      </div>
    )
  }
  return <DraftChat activity={activity} />
}
