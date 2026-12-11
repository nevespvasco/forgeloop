import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRunDrafts } from './runDraft'
import type { Run, StepRun } from '@shared/domain'
import { api } from '@/api'
import { Badge, StatusPill } from '@/components/Badge'
import { EmptyValue, ExternalLink } from '@/components/Bits'
import { Button } from '@/components/Button'
import { CodeBlock } from '@/components/CodeBlock'
import { CostLabel } from '@/components/CostLabel'
import { Disclosure } from '@/components/Disclosure'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { KeyValue } from '@/components/KeyValue'
import { Link } from '@/components/Link'
import { Duration, RelativeTime } from '@/components/RelativeTime'
import { Toolbar } from '@/components/Toolbar'
import { workItemLabel } from '@shared/work'
import { SkeletonBlock } from '@/components/Skeleton'
import { budgetProgress } from '@/lib/budget'
import { effectiveRunBudget } from '@shared/spend'
import { errorMessage } from '@/lib/errors'
import { formatCost, formatUsage } from '@/lib/format'
import { useNow } from '@/lib/hooks'
import { isActiveStatus, totalUsage, type ApprovalGate } from '@/lib/runReducer'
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
import { StepItem } from './StepItem'
import './runs.css'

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
    <div className="run" data-run-busy={active ? 'true' : undefined}>
      <header className="run__header">
        <Toolbar
          className="run__title-row"
          end={
            <>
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
                      {run.status === 'cancelled' ? 'Resume' : 'Resume from failed step'}{designChanged ? ' (this version)' : ''}
                    </Button>
                  ) : null}
                </>
              )}
            </>
          }>
          <h2 className="run__title truncate">{run.factoryName}</h2>
          <StatusPill status={run.status} />
          {trigger ? <Badge icon={trigger.icon} tone="info" title={`Started by: ${trigger.label.toLowerCase()}`}>{trigger.label}</Badge> : null}
          {run.origin ? (
            <span className="run__origin">
              <ExternalLink href={run.origin.url} title={`Started from ${run.origin.title}. Opens in your browser.`}>
                <Icon name={run.origin.ref.source === 'github' ? 'branch' : 'file'} size={12} />
                <span className="truncate">{workItemLabel(run.origin.ref)} · {run.origin.title}</span>
              </ExternalLink>
            </span>
          ) : null}
        </Toolbar>
        {!active && canResume(run) ? (
          <p className="run__hint muted">
            <strong>Resume</strong> keeps the steps that already finished and continues from the first unfinished one (a loop that did not finish starts again from its first pass). <strong>Re-run</strong> starts over from the first step with the same task.
          </p>
        ) : null}
        {!active && designChanged ? (
          <div className="callout callout--warning" role="status">
            <Icon name="alert" size={16} />
            <div className="callout__body">
              <div className="callout__title">This factory was edited after this run started</div>
              Resume and Re-run use the version this run had; <strong>Run with current design</strong> puts the task back in the Task tab for the edited one.
            </div>
          </div>
        ) : null}
        {run.resumedFrom ? (
          <div className="callout callout--info" role="status">
            <Icon name="skip" size={16} />
            <div className="callout__body">
              <div className="callout__title">Resumed run</div>
              Continues{' '}
              <Link to={origin === 'history' ? { page: 'history', runId: run.resumedFrom } : { page: 'factory', id: run.factoryId, tab: 'task', runId: run.resumedFrom }}>the original run</Link>
              ; steps that had already finished were reused.
            </div>
          </div>
        ) : null}
        <KeyValue
          layout="inline"
          className="run__stats"
          aria-label="Run facts"
          items={[
            { label: 'Started', value: <RelativeTime at={run.startedAt} live={active} /> },
            { label: 'Duration', value: <Duration ms={runDurationMs(run, now)} /> },
            { label: 'Tokens', value: formatUsage(usage), mono: true },
            { label: 'Cost', value: formatCost(usage) === undefined ? <EmptyValue label="no cost known" /> : <CostLabel usage={usage} />, mono: true },
            { label: 'Models', value: models.length > 0 ? <span className="run__models">{models.map((m) => <Badge key={m} icon="sparkles">{m}</Badge>)}</span> : <EmptyValue /> },
            { label: 'Budget', value: budget ? <div className="run__budget"><BudgetMeter progress={budget} /></div> : undefined }
          ]}
        />
        <Disclosure label="Task" open={showInput} onToggle={setShowInput}>
          <CodeBlock maxHeight="md" empty="(empty task)">{run.input}</CodeBlock>
        </Disclosure>
      </header>

      <StageStrip stages={stages} onSelect={(path) => void reveal(path)} />
      <WaterfallPanel run={run} active={active} onSelect={(path) => void reveal(path)} />

      {run.error ? (
        <div className={`callout ${run.status === 'failed' ? 'callout--error' : 'callout--warning'}`} role="alert">
          <Icon name={run.status === 'failed' ? 'errorCircle' : 'ban'} size={16} />
          <div className="callout__body">
            <div className="callout__title">{budgetFailed ? 'Budget exceeded' : `Run ${run.status === 'cancelled' ? 'cancelled' : 'failed'}`}</div>
            {budgetFailed ? run.error.replace(/^budget exceeded:?\s*/i, '') : run.error}
            {budgetFailed ? <p className="faint">The run stopped to keep spending under the factory budget, or under a daily limit, which no run budget can go above. Resume keeps this run's factory budget, so raising it on the Safety and budget tab only helps a new run: use Run with current design.</p> : null}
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
          {firstWaiting ? <Button size="sm" onClick={() => void reveal(firstWaiting)}>Go to it</Button> : null}
        </div>
      ) : null}

      {!active && run.status === 'succeeded' && proposed.pending > 0 ? (
        <div className="callout callout--info" role="status">
          <Icon name="file" size={16} />
          <div className="callout__body">
            <div className="callout__title">Nothing has been changed in your project yet</div>
            {proposed.pending === 1 ? 'One file was proposed' : `${proposed.pending} files were proposed`} and not applied. Review them, then apply what you want.
          </div>
          <Button size="sm" onClick={() => document.getElementById('proposed-files')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Review proposed files</Button>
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
