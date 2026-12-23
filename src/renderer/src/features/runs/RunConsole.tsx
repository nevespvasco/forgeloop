import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Run, StepRun } from '@shared/domain'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { useNow } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { isActiveStatus, type ApprovalGate } from '@/lib/runReducer'
import { canResume } from '@/lib/runs'
import { buildStages } from '@/lib/stages'
import { buildTimeline, flattenTimeline } from '@/lib/timeline'
import { useCatalog } from '@/state/catalog'
import { openRun, useLiveRun } from '@/state/runs'
import { ArtifactsPanel } from './ArtifactsPanel'
import { FailureCard } from './FailureCard'
import { FollowUpsPanel } from './FollowUpsPanel'
import { GatePanel } from './GatePanel'
import { PublishScopeProvider } from './publish'
import { PushFixPanel } from './PushFixPanel'
import { RunDetails } from './RunDetails'
import { RunHeader } from './RunHeader'
import { RunSteps } from './RunSteps'
import { gateCanStop, waitingSteps } from './runView'
import { SaveMemoryDialog } from './SaveMemoryDialog'
import './runs.css'

interface Props {
  runId: string
  /** Where another run opens from here: the factory's Task tab or History. */
  origin: 'factory' | 'history'
  /** A step path (or `input`) to open and scroll to, e.g. from a search hit. */
  focusPath?: string
}

function RunBody({ run, gates, origin, focusPath }: { run: Run; gates: Record<string, ApprovalGate>; origin: Props['origin']; focusPath?: string }) {
  const active = isActiveStatus(run.status)
  const now = useNow(active)
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const [memoryStep, setMemoryStep] = useState<StepRun | null>(null)
  const [showTask, setShowTask] = useState(false)
  const nowRef = useRef<HTMLDivElement>(null)
  const currentFactory = useCatalog((s) => s.factories.data.find((f) => f.id === run.factoryId))

  const timeline = useMemo(() => buildTimeline(run), [run])
  const flat = useMemo(() => flattenTimeline(timeline), [timeline])
  const providers = useCatalog((s) => s.providers.data)
  const defaultProviderId = useCatalog((s) => s.settings.data?.defaultProviderId)
  const stages = useMemo(
    () => buildStages(run, timeline, now, { providers, ...(defaultProviderId ? { defaultProviderId } : {}) }),
    [run, timeline, now, providers, defaultProviderId]
  )
  const waiting = active ? waitingSteps(flat, gates) : []
  const lastSucceeded = run.status === 'succeeded' ? [...flat].reverse().find((s) => s.status === 'succeeded')?.path : undefined
  const pullRequest = active ? undefined : flat.find((s) => s.pullRequest?.result)?.pullRequest?.result
  // A run keeps the factory as it was when it started. Say so when it has been edited since.
  const designChanged = !!currentFactory && JSON.stringify([currentFactory.steps, currentFactory.budget]) !== JSON.stringify([run.factory.steps, run.factory.budget])
  const openAt = (runId: string): void => {
    if (origin === 'history') navigate({ page: 'history', runId })
    else openRun(run.factoryId, runId)
  }

  // Open a step in the list and bring it into view once (from a search hit).
  const reveal = useCallback((path: string): (() => void) => {
    setToggled((t) => ({ ...t, [path]: true }))
    const id = window.requestAnimationFrame(() => {
      const el = [...document.querySelectorAll<HTMLElement>('[data-step-id]')].find((e) => e.dataset.stepId === path)
      el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      el?.classList.add('is-flash')
      window.setTimeout(() => el?.classList.remove('is-flash'), 1800)
    })
    return () => window.cancelAnimationFrame(id)
  }, [])
  useEffect(() => {
    if (!focusPath) return
    if (focusPath === 'input') {
      setShowTask(true)
      return
    }
    return reveal(focusPath)
  }, [focusPath, reveal])

  const goToWaiting = useCallback(() => {
    nowRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    nowRef.current?.focus({ preventScroll: true })
  }, [])
  const isOpen = (step: StepRun): boolean => toggled[step.path] ?? (step.status === 'running' || step.status === 'failed' || step.path === lastSucceeded)

  return (
    <PublishScopeProvider runId={run.id} origin={run.origin} ready={!active && run.stepRuns.some((s) => s.status === 'succeeded' && s.output.trim() !== '')}>
      <div className="run" data-run-busy={active ? 'true' : undefined}>
        <RunHeader
          run={run}
          origin={origin}
          active={active}
          now={now}
          designChanged={designChanged}
          canStop={waiting.length === 0 || waiting.some((w) => !gateCanStop(w.gate))}
          showTask={showTask}
          onShowTask={setShowTask}
          onOpenRun={openAt}
        />

        {waiting.length > 0 ? (
          <Card as="section" className="run-card run-card--waiting" aria-label="Waiting for you" ref={nowRef} tabIndex={-1}>
            {waiting.length > 1 ? <p className="run-card__count">{waiting.length} steps wait for your answer</p> : null}
            {waiting.map(({ step, gate }) => (
              <div key={step.path} className="run-card__gate">
                <p className="run-card__step">Step: {step.title}</p>
                <GatePanel runId={run.id} step={step} gate={gate} projectPath={run.factory.context.projectPath} />
              </div>
            ))}
          </Card>
        ) : null}
        {canResume(run) ? <FailureCard run={run} designChanged={designChanged} onOpenRun={openAt} /> : null}
        {pullRequest ? (
          <Card as="section" className="run-card run-card--line" aria-label="Pull request">
            <Icon name="branch" size={18} />
            <strong>Pull request #{pullRequest.number} {pullRequest.existing ? 'has the new commits' : 'is open'}</strong>
            <span className="spacer" />
            <Button icon="external" onClick={() => void window.open(pullRequest.url, '_blank', 'noopener,noreferrer')}>Open on GitHub</Button>
          </Card>
        ) : null}
        {/* One place in the tree whatever the run's state: what was applied is remembered here. */}
        <ArtifactsPanel run={run} active={active} folded={active || canResume(run) || !!pullRequest} primary={origin === 'history' && run.status === 'succeeded' && !pullRequest} />
        <PushFixPanel run={run} />

        <RunSteps
          timeline={timeline}
          stages={stages}
          runId={run.id}
          now={now}
          isOpen={isOpen}
          onToggle={(step, open) => setToggled((t) => ({ ...t, [step.path]: open }))}
          onSaveToMemory={setMemoryStep}
          onGoToWaiting={goToWaiting}
        />

        <FollowUpsPanel run={run} />
        <RunDetails key={run.id} run={run} active={active} onOpenRun={openAt} />
        <SaveMemoryDialog run={run} step={memoryStep} onClose={() => setMemoryStep(null)} />
      </div>
    </PublishScopeProvider>
  )
}

/** One run, live or from history: what needs an answer or an action first, then its steps, then everything else (ADR-0177). */
export function RunConsole({ runId, origin, focusPath }: Props) {
  const { live, load, retry } = useLiveRun(runId)
  if (live) return <RunBody run={live.run} gates={live.gates} origin={origin} focusPath={focusPath} />
  if (load?.status === 'error') return <ErrorState title="Could not load this run" message={load.message} onRetry={retry} />
  if (load?.status === 'missing') {
    return (
      <EmptyState icon="history" title="Run not found" description="It may have been deleted, or removed to make room for newer runs.">
        <Button onClick={() => navigate({ page: 'history' })}>See all runs</Button>
      </EmptyState>
    )
  }
  return <SkeletonBlock rows={8} label="Loading run" />
}
