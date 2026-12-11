import { useEffect, useMemo, useRef, useState } from 'react'
import { AgentPlan } from '@nevespvasco/dark-ui-kit'
import { ChatComposer } from '@nevespvasco/dark-ui-kit'
import type { SetupProposal } from '@shared/api'
import { newId } from '@shared/domain-helpers'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { KindGlyph } from '@/components/KindGlyph'
import { ThinkingIndicator } from '@/components/ThinkingIndicator'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { composeBrief, factoryFromProposal, latestProposal, proposalName, userRequests, type ChatTurn } from '@/lib/homeChat'
import { createStep, KIND_META } from '@/lib/steps'
import { applyPlanEdits, toPlanSteps, type KitPlanStep } from '@/kit/plan'
import { openFactory } from '@/features/factories/newFactory'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { useUi } from '@/state/ui'
import './home.css'

const EXAMPLES = [
  'Review every pull request for security issues and leave the findings as a comment',
  'Fix the failing tests one at a time, with a review after each fix',
  'Write release notes from the pull requests merged since the last tag',
  'Add an API endpoint with input validation and tests'
]

const THINKING = ['Reading what you asked', 'Choosing the steps', 'Picking a model for each step', 'Checking which skills fit']

/**
 * Home (ADR-0085): a conversation that drafts one factory. The first message says what the factory should do; each later
 * message changes the draft, and the planner answers with the whole factory again. Nothing is saved until "Create factory";
 * the conversation lives as long as the page.
 */
export function HomePage() {
  const projects = useCatalog((s) => s.projects.data)
  const projectsState = useCatalog((s) => s.projects.state)
  const factories = useCatalog((s) => s.factories.data)
  const settings = useCatalog((s) => s.settings.data)
  const openProjects = useMemo(() => projects.filter((p) => p.archivedAt === undefined), [projects])
  const [projectId, setProjectId] = useState<string>()
  const project = openProjects.find((p) => p.id === projectId) ?? openProjects[0]
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const requestId = useRef(0)
  const endRef = useRef<HTMLDivElement>(null)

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
      </div>
    </div>
  )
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
