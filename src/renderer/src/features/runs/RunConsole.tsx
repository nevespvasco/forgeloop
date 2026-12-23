import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Run, StepRun } from '@shared/domain'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Segmented } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonBlock } from '@/components/Skeleton'
import { SplitView } from '@/components/SplitView'
import { useNow } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { isActiveStatus, type ApprovalGate } from '@/lib/runReducer'
import { canResume } from '@/lib/runs'
import { buildStages } from '@/lib/stages'
import { buildTimeline, flattenTimeline } from '@/lib/timeline'
import { useCatalog } from '@/state/catalog'
import { openRun, useLiveRun } from '@/state/runs'
import { AuditTrail } from '../history/AuditTrail'
import { ArtifactsPanel } from './ArtifactsPanel'
import { FailureCard } from './FailureCard'
import { FollowUpsPanel } from './FollowUpsPanel'
import { GatePanel } from './GatePanel'
import { PublishScopeProvider } from './publish'
import { PushFixPanel } from './PushFixPanel'
import { RunDetails } from './RunDetails'
import { HISTORY, RunFacts, RunHeader } from './RunHeader'
import { modelOfLine, RunSteps } from './RunSteps'
import { followedStep, gateCanStop, stepLines, waitingSteps } from './runView'
import { SaveMemoryDialog } from './SaveMemoryDialog'
import { StepPane } from './StepPane'
import { WaterfallPanel } from './WaterfallPanel'
import './runs.css'

interface Props {
  runId: string
  /** Where another run opens from here: the factory's Task tab or History. */
  origin: 'factory' | 'history'
  /** A step path (or `input`) to show, e.g. from a search hit. */
  focusPath?: string
}

type View = 'steps' | 'timeline' | 'details' | 'log'
const VIEWS: readonly { value: View; label: string }[] = [
  { value: 'steps', label: 'Steps' },
  { value: 'timeline', label: 'Timeline' },
  { value: 'details', label: 'Details' },
  { value: 'log', label: 'Full log' }
]

function RunBody({ run, gates, origin, focusPath }: { run: Run; gates: Record<string, ApprovalGate>; origin: Props['origin']; focusPath?: string }) {
  const active = isActiveStatus(run.status)
  const now = useNow(active)
  // The step the person chose. Until then the pane follows the run.
  const [picked, setPicked] = useState<string>()
  // A comparison run was started to be compared, so its table is there at once.
  const [view, setView] = useState<View>(run.comparedWith ? 'details' : 'steps')
  const [memoryStep, setMemoryStep] = useState<StepRun | null>(null)
  const [showTask, setShowTask] = useState(false)
  const nowRef = useRef<HTMLElement>(null)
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
  const pullRequest = active ? undefined : flat.find((s) => s.pullRequest?.result)?.pullRequest?.result
  // A run keeps the factory as it was when it started. Say so when it has been edited since.
  const designChanged = !!currentFactory && JSON.stringify([currentFactory.steps, currentFactory.budget]) !== JSON.stringify([run.factory.steps, run.factory.budget])
  const openAt = (runId: string): void => {
    if (origin === 'history') navigate({ page: 'history', runId })
    else openRun(run.factoryId, runId)
  }

  const followed = followedStep(flat, run.status)
  const lines = useMemo(() => stepLines(timeline), [timeline])
  const chosen = lines.find((l) => l.node.stepRun.path === picked)
  const line = chosen ?? lines.find((l) => l.node.stepRun.path === followed)
  const shown = line?.node.stepRun.path

  // A search hit: choose its step and bring its row into view once.
  useEffect(() => {
    if (!focusPath) return
    if (focusPath === 'input') {
      setShowTask(true)
      return
    }
    setView('steps')
    setPicked(focusPath)
    const id = window.requestAnimationFrame(() => {
      const row = [...document.querySelectorAll<HTMLElement>('[data-step-id]')].find((e) => e.dataset.stepId === focusPath)
      row?.scrollIntoView({ block: 'nearest' })
    })
    return () => window.cancelAnimationFrame(id)
  }, [focusPath])

  const goToWaiting = useCallback(() => {
    // Where one pane fits, the question is behind the step: let go of the step first.
    setPicked(undefined)
    window.requestAnimationFrame(() => {
      nowRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      nowRef.current?.focus({ preventScroll: true })
    })
  }, [])

  return (
    <PublishScopeProvider runId={run.id} origin={run.origin} ready={!active && run.stepRuns.some((s) => s.status === 'succeeded' && s.output.trim() !== '')}>
      <div className="run" data-run-busy={active ? 'true' : undefined}>
        <RunHeader run={run} origin={origin} active={active} designChanged={designChanged} canStop={waiting.length === 0 || waiting.some((w) => !gateCanStop(w.gate))} onOpenRun={openAt} />
        <SplitView
          name="run"
          detailLabel="Step"
          initial={44}
          // Only a step the person chose takes the place of the list where one pane fits; the followed one goes under it.
          {...(chosen ? { onBack: () => setPicked(undefined) } : {})}
          detail={
            line ? (
              <StepPane
                key={shown}
                node={line.node}
                runId={run.id}
                now={now}
                expectedModel={modelOfLine(line, stages.find((s) => s.path === line.topPath))}
                onFollow={chosen && active && followed !== picked && flat.some((s) => s.path === followed && s.status === 'running') ? () => setPicked(undefined) : undefined}
                onSaveToMemory={setMemoryStep}
                onGoToWaiting={goToWaiting}
              />
            ) : null
          }
        >
          <div className="pane__scroll">
            <RunFacts run={run} origin={origin} now={now} showTask={showTask} onShowTask={setShowTask} />

            {waiting.length > 0 ? (
              <section className="run-card run-card--waiting" aria-label="Waiting for you" ref={nowRef} tabIndex={-1}>
                {waiting.length > 1 ? <p className="run-card__count">{waiting.length} steps wait for your answer</p> : null}
                {waiting.map(({ step, gate }) => (
                  <div key={step.path} className="run-card__gate">
                    <p className="run-card__step">Step: {step.title}</p>
                    <GatePanel runId={run.id} step={step} gate={gate} projectPath={run.factory.context.projectPath} />
                  </div>
                ))}
              </section>
            ) : null}
            {canResume(run) ? <FailureCard run={run} designChanged={designChanged} onOpenRun={openAt} /> : null}
            {pullRequest ? (
              <section className="run-card run-card--line" aria-label="Pull request">
                <Icon name="branch" size={16} />
                <strong>Pull request #{pullRequest.number} {pullRequest.existing ? 'has the new commits' : 'is open'}</strong>
                <span className="spacer" />
                <Button icon="external" onClick={() => void window.open(pullRequest.url, '_blank', 'noopener,noreferrer')}>Open on GitHub</Button>
              </section>
            ) : null}
            {/* One place in the tree whatever the run's state: what was applied is remembered here. */}
            <ArtifactsPanel run={run} active={active} folded={active || canResume(run) || !!pullRequest} primary={origin === 'history' && run.status === 'succeeded' && !pullRequest} />
            <PushFixPanel run={run} />

            <div className="run-views">
              <Segmented<View> size="sm" label="Show" value={view} options={VIEWS} onChange={setView} />
            </div>
            {view === 'steps' ? <RunSteps timeline={timeline} stages={stages} now={now} selected={shown} onSelect={setPicked} /> : null}
            {view === 'timeline' ? <WaterfallPanel run={run} active={active} onSelect={setPicked} /> : null}
            {view === 'details' ? <RunDetails run={run} onOpenRun={openAt} /> : null}
            {view === 'log' ? <div className="run-view"><AuditTrail runId={run.id} refreshKey={`${run.status}:${run.stepRuns.length}`} /></div> : null}

            <FollowUpsPanel run={run} />
          </div>
        </SplitView>
        <SaveMemoryDialog run={run} step={memoryStep} onClose={() => setMemoryStep(null)} />
      </div>
    </PublishScopeProvider>
  )
}

/** One run, live or from history: what needs an answer or an action first, then its steps, and the chosen step beside them (ADR-0177). */
export function RunConsole({ runId, origin, focusPath }: Props) {
  const { live, load, retry } = useLiveRun(runId)
  if (live) return <RunBody run={live.run} gates={live.gates} origin={origin} focusPath={focusPath} />
  return (
    <div className="run">
      {origin === 'history' ? <PageHeader title="Run" parent={HISTORY} /> : null}
      {load?.status === 'error' ? (
        <ErrorState title="Could not load this run" message={load.message} onRetry={retry} />
      ) : load?.status === 'missing' ? (
        <EmptyState icon="history" title="Run not found" description="It may have been deleted, or removed to make room for newer runs.">
          <Button onClick={() => navigate({ page: 'history' })}>See all runs</Button>
        </EmptyState>
      ) : (
        <div className="page__body"><SkeletonBlock rows={8} label="Loading run" /></div>
      )}
    </div>
  )
}
