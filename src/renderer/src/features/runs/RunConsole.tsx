import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Run, StepRun } from '@shared/domain'
import { api } from '@/api'
import { Badge, StatusPill } from '@/components/Badge'
import { Button } from '@/components/Button'
import { CostLabel } from '@/components/CostLabel'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { workItemLabel } from '@shared/work'
import { SkeletonBlock } from '@/components/Skeleton'
import { budgetProgress } from '@/lib/budget'
import { errorMessage } from '@/lib/errors'
import { formatDateTime, formatDuration, formatUsage } from '@/lib/format'
import { useNow } from '@/lib/hooks'
import { isActiveStatus, totalUsage, type ApprovalGate } from '@/lib/runReducer'
import { canResume, isBudgetExceeded, modelLabelsUsed, runDurationMs, triggerBadge } from '@/lib/runs'
import { buildStages } from '@/lib/stages'
import { buildTimeline, flattenTimeline } from '@/lib/timeline'
import { useCatalog } from '@/state/catalog'
import { openRun, useLiveRun } from '@/state/runs'
import { toast } from '@/state/toasts'
import { navigate } from '@/lib/router'
import { BudgetMeter } from './BudgetMeter'
import { ArtifactsPanel } from './ArtifactsPanel'
import { PushFixPanel } from './PushFixPanel'
import { SaveMemoryDialog } from './SaveMemoryDialog'
import { PublishScopeProvider, SendToMenu } from './publish'
import { StageStrip } from './StageStrip'
import { StepItem } from './StepItem'
import './runs.css'

interface Props {
  runId: string
  /** Where a re-run should open: the factory's Run tab or History. */
  origin: 'factory' | 'history'
  /** A step path (or `input`) to open and scroll to, e.g. from a search hit. */
  focusPath?: string
}

function RunBody({ run, gates, origin, focusPath }: { run: Run; gates: Record<string, ApprovalGate>; origin: Props['origin']; focusPath?: string }) {
  const active = isActiveStatus(run.status)
  const now = useNow(active)
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const [memoryStep, setMemoryStep] = useState<StepRun | null>(null)
  const [busy, setBusy] = useState<'cancel' | 'rerun' | 'resume' | 'export'>()
  const [showInput, setShowInput] = useState(false)

  const timeline = useMemo(() => buildTimeline(run), [run])
  const flat = useMemo(() => flattenTimeline(timeline), [timeline])
  const providers = useCatalog((s) => s.providers.data)
  const defaultProviderId = useCatalog((s) => s.settings.data?.defaultProviderId)
  const stages = useMemo(
    () => buildStages(run, timeline, now, { providers, ...(defaultProviderId ? { defaultProviderId } : {}) }),
    [run, timeline, now, providers, defaultProviderId]
  )
  const lastSucceeded = run.status === 'succeeded' ? [...flat].reverse().find((s) => s.status === 'succeeded')?.path : undefined
  const awaiting = flat.filter((s) => s.status === 'awaiting-approval').length
  const usage = totalUsage(run)
  const models = modelLabelsUsed(run)
  const trigger = triggerBadge(run.trigger)
  const budget = budgetProgress(run.factory.budget, usage)
  const budgetFailed = isBudgetExceeded(run)
  const openAt = (runId: string): void => {
    if (origin === 'history') navigate({ page: 'history', runId })
    else openRun(run.factoryId, runId)
  }

  // Open a step in the timeline and bring it into view once (from a search hit or a stage card).
  const reveal = useCallback((path: string): (() => void) => {
    setToggled((t) => ({ ...t, [path]: true }))
    const id = window.requestAnimationFrame(() => {
      const el = [...document.querySelectorAll<HTMLElement>('[data-step-path]')].find((e) => e.dataset.stepPath === path)
      el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      el?.classList.add('is-flash')
      window.setTimeout(() => el?.classList.remove('is-flash'), 1800)
    })
    return () => window.cancelAnimationFrame(id)
  }, [])

  // Jump to a step from a search hit; `input` reveals the task instead.
  useEffect(() => {
    if (!focusPath) return
    if (focusPath === 'input') {
      setShowInput(true)
      return
    }
    return reveal(focusPath)
  }, [focusPath, reveal])

  const isOpen = (step: StepRun): boolean =>
    toggled[step.path] ??
    (step.status === 'running' || step.status === 'awaiting-approval' || step.status === 'failed' || step.path === lastSucceeded)

  const guard = async (kind: NonNullable<typeof busy>, task: () => Promise<void>, failure: string): Promise<void> => {
    setBusy(kind)
    try {
      await task()
    } catch (error) {
      toast.error(failure, errorMessage(error))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <PublishScopeProvider runId={run.id} origin={run.origin} ready={!active && run.stepRuns.some((s) => s.status === 'succeeded' && s.output.trim() !== '')}>
    <div className="run">
      <header className="run__header">
        <div className="run__title-row">
          <h2 className="run__title truncate">{run.factoryName}</h2>
          <StatusPill status={run.status} />
          {trigger ? <Badge icon={trigger.icon} tone="info" title={`Started by: ${trigger.label.toLowerCase()}`}>{trigger.label}</Badge> : null}
          {run.origin ? (
            <a className="run__origin" href={run.origin.url} target="_blank" rel="noreferrer noopener" title={`Started from ${run.origin.title}. Opens in your browser.`}>
              <Icon name={run.origin.ref.source === 'github' ? 'branch' : 'file'} size={12} />
              <span className="truncate">{workItemLabel(run.origin.ref)} · {run.origin.title}</span>
              <Icon name="external" size={11} />
            </a>
          ) : null}
          <span className="spacer" />
          {active ? (
            <Button
              variant="danger"
              icon="stop"
              loading={busy === 'cancel'}
              onClick={() => void guard('cancel', () => api.runs.cancel(run.id), 'Could not cancel')}
            >
              Cancel run
            </Button>
          ) : (
            <>
              {canResume(run) ? (
                <Button
                  variant="primary"
                  icon="skip"
                  loading={busy === 'resume'}
                  disabled={busy === 'rerun'}
                  onClick={() =>
                    void guard(
                      'resume',
                      async () => {
                        const { runId } = await api.runs.resume(run.id)
                        openAt(runId)
                      },
                      'Could not resume'
                    )
                  }
                >
                  Resume from failed step
                </Button>
              ) : null}
              <Button
                icon="refresh"
                loading={busy === 'rerun'}
                disabled={busy === 'resume'}
                onClick={() =>
                  void guard(
                    'rerun',
                    async () => {
                      const { runId } = await api.runs.rerun(run.id)
                      openAt(runId)
                    },
                    'Could not re-run'
                  )
                }
              >
                Re-run
              </Button>
              <SendToMenu variant="secondary" />
              <Button
                icon="download"
                loading={busy === 'export'}
                onClick={() =>
                  void guard(
                    'export',
                    async () => {
                      const path = await api.runs.exportToFile(run.id)
                      if (path) toast.success('Audit exported', path)
                    },
                    'Export failed'
                  )
                }
              >
                Export audit
              </Button>
            </>
          )}
        </div>
        {!active && canResume(run) ? (
          <p className="run__hint">
            <strong>Resume</strong> keeps the steps that already finished and continues from the first unfinished one. <strong>Re-run</strong> starts over from the first step with the same task.
          </p>
        ) : null}
        {run.resumedFrom ? (
          <p className="run__hint">
            <Icon name="skip" size={13} /> Resumed from{' '}
            <Link to={origin === 'history' ? { page: 'history', runId: run.resumedFrom } : { page: 'factory', id: run.factoryId, tab: 'run', runId: run.resumedFrom }}>the original run</Link>
            ; steps that had already finished were reused.
          </p>
        ) : null}
        <dl className="run__stats">
          <div><dt>Started</dt><dd>{formatDateTime(run.startedAt)}</dd></div>
          <div><dt>Duration</dt><dd className="mono">{formatDuration(runDurationMs(run, now))}</dd></div>
          <div><dt>Tokens</dt><dd className="mono">{formatUsage(usage)}</dd></div>
          <div><dt>Cost</dt><dd className="mono"><CostLabel usage={usage} fallback="—" /></dd></div>
          <div>
            <dt>Models</dt>
            <dd>{models.length > 0 ? models.map((m) => <Badge key={m} icon="sparkles">{m}</Badge>) : <span className="faint">–</span>}</dd>
          </div>
          {budget ? (
            <div className="run__budget">
              <dt>Budget</dt>
              <dd><BudgetMeter progress={budget} /></dd>
            </div>
          ) : null}
        </dl>
        <div>
          <button type="button" className="link-button" aria-expanded={showInput} onClick={() => setShowInput((s) => !s)}>
            {showInput ? 'Hide task' : 'Show task'}
          </button>
          {showInput ? <pre className="run__input">{run.input || '(empty task)'}</pre> : null}
        </div>
      </header>

      <StageStrip stages={stages} onSelect={(path) => void reveal(path)} />

      {run.error ? (
        <div className={`callout ${run.status === 'failed' ? 'callout--error' : 'callout--warning'}`} role="alert">
          <Icon name={run.status === 'failed' ? 'errorCircle' : 'ban'} size={16} />
          <div className="callout__body">
            <div className="callout__title">{budgetFailed ? 'Budget exceeded' : `Run ${run.status === 'cancelled' ? 'cancelled' : 'failed'}`}</div>
            {budgetFailed ? run.error.replace(/^budget exceeded:?\s*/i, '') : run.error}
            {budgetFailed ? <p className="faint">The run stopped to keep spending under the factory budget. Raise it on the Design tab, then resume.</p> : null}
          </div>
        </div>
      ) : null}
      {awaiting > 0 ? (
        <div className="callout callout--warning" role="status">
          <Icon name="pause" size={16} />
          <div className="callout__body">
            <div className="callout__title">Waiting for you</div>
            {awaiting === 1 ? 'One step is' : `${awaiting} steps are`} paused at an approval gate. The run continues once you decide.
          </div>
        </div>
      ) : null}

      <ol className="timeline timeline--root" aria-label="Steps">
        {timeline.map((node) => (
          <StepItem
            key={node.stepRun.path}
            runId={run.id}
            projectPath={run.factory.context.projectPath}
            node={node}
            gates={gates}
            now={now}
            isOpen={isOpen}
            onToggle={(step) => setToggled((t) => ({ ...t, [step.path]: !isOpen(step) }))}
            onSaveToMemory={setMemoryStep}
            defaultModel={models.length === 1 ? models[0] : undefined}
          />
        ))}
      </ol>

      <ArtifactsPanel run={run} />
      <PushFixPanel run={run} />
      <SaveMemoryDialog run={run} step={memoryStep} onClose={() => setMemoryStep(null)} />
    </div>
    </PublishScopeProvider>
  )
}

/** Live (or historical) view of one run, rebuilt from the event-driven store. */
export function RunConsole({ runId, origin, focusPath }: Props) {
  const { live, load, retry } = useLiveRun(runId)
  if (live) return <RunBody run={live.run} gates={live.gates} origin={origin} focusPath={focusPath} />
  if (load?.status === 'error') return <ErrorState title="Could not load this run" message={load.message} onRetry={retry} />
  if (load?.status === 'missing') {
    return <EmptyState icon="history" title="Run not found" description="It may have been deleted or pruned from history." />
  }
  return <SkeletonBlock rows={8} label="Loading run" />
}
