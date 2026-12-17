import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRunDrafts } from './runDraft'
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
import { effectiveRunBudget } from '@shared/spend'
import { errorMessage } from '@/lib/errors'
import { formatDateTime, formatDuration, formatUsage } from '@/lib/format'
import { useNow } from '@/lib/hooks'
import { isActiveStatus, totalUsage, type ApprovalGate } from '@/lib/runReducer'
import { describeResumePoint, resumePoint } from '@shared/resume-helpers'
import { canResume, isBudgetExceeded, modelLabelsUsed, runDurationMs, triggerBadge } from '@/lib/runs'
import { buildStages } from '@/lib/stages'
import { buildTimeline, flattenTimeline } from '@/lib/timeline'
import { useCatalog } from '@/state/catalog'
import { openRun, useLiveRun } from '@/state/runs'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { navigate } from '@/lib/router'
import { BudgetMeter } from './BudgetMeter'
import { ArtifactsPanel, type ArtifactsSummary } from './ArtifactsPanel'
import { PushFixPanel } from './PushFixPanel'
import { SaveMemoryDialog } from './SaveMemoryDialog'
import { PublishScopeProvider, SendToMenu } from './publish'
import { StageStrip } from './StageStrip'
import { WaterfallPanel } from './WaterfallPanel'
import { FailuresPanel } from './FailuresPanel'
import { FollowUpsPanel } from './FollowUpsPanel'
import { ScoresPanel } from './ScoresPanel'
import { CompareDialog } from './CompareDialog'
import { ComparePanel } from './ComparePanel'
import { RunSteps } from './RunSteps'
import './runs.css'
import { Collapse, Disclosure } from 'aifactory-ui'
import { Callout } from '@/components/Callout'

interface Props {
  runId: string
  /** Where a re-run should open: the factory's Task tab or History. */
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
  const [comparing, setComparing] = useState(false)
  const [showInput, setShowInput] = useState(false)
  const [proposed, setProposed] = useState<ArtifactsSummary>({ files: 0, pending: 0 })
  const currentFactory = useCatalog((s) => s.factories.data.find((f) => f.id === run.factoryId))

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
  // The factory budget, lowered by the daily limit for all providers the run froze at start (ADR-0058).
  const budget = budgetProgress(effectiveRunBudget(run.factory.budget, run.dailyLimits), usage)
  const budgetFailed = isBudgetExceeded(run)
  // Re-run and Resume replay the factory as it was when this run started. Say so when it has been edited since.
  const designChanged = !!currentFactory && JSON.stringify([currentFactory.steps, currentFactory.budget]) !== JSON.stringify([run.factory.steps, run.factory.budget])
  const firstWaiting = flat.find((s) => s.status === 'awaiting-approval')?.path
  const openAt = (runId: string): void => {
    if (origin === 'history') navigate({ page: 'history', runId })
    else openRun(run.factoryId, runId)
  }

  // Open a step in the timeline and bring it into view once (from a search hit or a stage card).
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
    <div className="run" data-run-busy={active ? 'true' : undefined}>
      <header className="run__header">
        <div className="run__title-row">
          <h2 className="run__title truncate">{run.factoryName}</h2>
          <StatusPill status={run.status} />
          {trigger ? <Badge icon={trigger.icon} tone="info" title={`Started by: ${trigger.label.toLowerCase()}`}>{trigger.label}</Badge> : null}
          {run.origin && !run.origin.url ? (
            <span className="run__origin" title={`Started from ${run.origin.title}`}>
              <Icon name="file" size={12} />
              <span className="truncate">{workItemLabel(run.origin.ref)} · {run.origin.title}</span>
            </span>
          ) : null}
          {run.origin?.url ? (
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
              onClick={async () => {
                // Stopping a run that has already cost money loses the step in flight, so ask first.
                if ((usage.costUsd ?? 0) > 0 || runDurationMs(run, now) > 60_000) {
                  const ok = await confirm({
                    title: 'Cancel this run?',
                    message: 'The step that is running now is stopped and its work is lost. Steps that already finished are kept, and you can resume the run later.',
                    confirmLabel: 'Cancel run',
                    danger: true
                  })
                  if (!ok) return
                }
                void guard('cancel', () => api.runs.cancel(run.id), 'Could not cancel')
              }}
            >
              Cancel run
            </Button>
          ) : (
            <>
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
              <SendToMenu variant="secondary" />
              {run.baseCommit ? (
                <Button icon="layers" onClick={() => setComparing(true)} title="Run the same task with another model preset, at the same commit">
                  Compare…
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
                {designChanged ? 'Re-run this version' : 'Re-run'}
              </Button>
              {designChanged ? (
                <Button
                  variant={canResume(run) ? 'secondary' : 'primary'}
                  icon="play"
                  onClick={() => {
                    // Not a run yet: the task goes back into the Task tab so the edited design can be checked before it is paid for.
                    useRunDrafts.getState().patch(run.factoryId, { input: run.input })
                    navigate({ page: 'factory', id: run.factoryId, tab: 'task' })
                  }}
                >
                  Run with current design
                </Button>
              ) : null}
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
                  {describeResumePoint(resumePoint(run.factory.steps, run.stepRuns))}{designChanged ? ' (this version)' : ''}
                </Button>
              ) : null}
            </>
          )}
        </div>
        {!active && canResume(run) ? (
          <p className="run__hint">
            <strong>Resume</strong> keeps the steps that already finished and continues from the first unfinished one. A loop that ran out of rounds goes on at the next round and gets its full number of rounds again, and you can resume as often as you like. <strong>Re-run</strong> starts over from the first step with the same task.
          </p>
        ) : null}
        {!active && designChanged ? (
          <Callout tone="warning" role="status" icon={<Icon name="alert" size={16} />} title="This factory was edited after this run started">
Resume and Re-run use the version this run had; <strong>Run with current design</strong> puts the task back in the Task tab for the edited one.
            
</Callout>
        ) : null}
        {run.resumedFrom ? (
          <Callout tone="info" role="status" icon={<Icon name="skip" size={16} />} title="Resumed run">
Continues{' '}
              <Link to={origin === 'history' ? { page: 'history', runId: run.resumedFrom } : { page: 'factory', id: run.factoryId, tab: 'task', runId: run.resumedFrom }}>the original run</Link>
              ; steps that had already finished were reused.
            
</Callout>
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
        <Disclosure open={showInput} onOpenChange={setShowInput} summary={showInput ? 'Hide task' : 'Show task'}>
          <pre className="run__input">{run.input || '(empty task)'}</pre>
        </Disclosure>
      </header>

      <StageStrip stages={stages} onSelect={(path) => void reveal(path)} />
      <WaterfallPanel run={run} active={active} onSelect={(path) => void reveal(path)} />

      {run.error ? (
        <Callout
          tone={run.status === 'failed' ? 'danger' : 'warning'}
          role="alert"
          icon={<Icon name={run.status === 'failed' ? 'errorCircle' : 'ban'} size={16} />}
          title={budgetFailed ? 'Budget exceeded' : `Run ${run.status === 'cancelled' ? 'cancelled' : 'failed'}`}
        >
          {budgetFailed ? run.error.replace(/^budget exceeded:?\s*/i, '') : run.error}
          {budgetFailed ? <p className="faint">The run stopped to keep spending under the factory budget, or under a daily limit, which no run budget can go above. Resume keeps this run's factory budget, so raising it on the Safety and budget tab only helps a new run: use Run with current design.</p> : null}
        </Callout>
      ) : null}
      {awaiting > 0 ? (
        <Callout tone="warning" role="status" icon={<Icon name="pause" size={16} />} title="Waiting for you" action={<>{firstWaiting ? <Button size="sm" onClick={() => void reveal(firstWaiting)}>Go to it</Button> : null}</>}>
{awaiting === 1 ? 'One step is' : `${awaiting} steps are`} paused at an approval gate. The run continues once you decide.
          
</Callout>
      ) : null}

      {!active && run.status === 'succeeded' && proposed.pending > 0 ? (
        <Callout tone="info" role="status" icon={<Icon name="file" size={16} />} title="Nothing has been changed in your project yet" action={<Button size="sm" onClick={() => document.getElementById('proposed-files')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Review proposed files</Button>}>
{proposed.pending === 1 ? 'One file was proposed' : `${proposed.pending} files were proposed`} and not applied. Review them, then apply what you want.
          
</Callout>
      ) : null}

      <RunSteps
        timeline={timeline}
        runId={run.id}
        projectPath={run.factory.context.projectPath}
        gates={gates}
        now={now}
        isOpen={isOpen}
        onToggle={(step, open) => setToggled((t) => ({ ...t, [step.path]: open }))}
        onSaveToMemory={setMemoryStep}
        defaultModel={models.length === 1 ? models[0] : undefined}
      />

      <FailuresPanel run={run} onOpenRun={openAt} />
      <FollowUpsPanel run={run} />
      <ScoresPanel run={run} />
      <ComparePanel run={run} onOpenRun={openAt} />
      {run.baseCommit && !active ? (
        <CompareDialog
          run={run}
          open={comparing}
          onClose={() => setComparing(false)}
          onStarted={(runId) => {
            setComparing(false)
            openAt(runId)
          }}
        />
      ) : null}
      <ArtifactsPanel run={run} onSummary={setProposed} />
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
