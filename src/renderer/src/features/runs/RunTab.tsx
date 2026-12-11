import { useEffect, useMemo, useRef, useState } from 'react'
import type { Factory } from '@shared/domain'
import { applySetupChange, describeBlocker, providerProblems, runBlockers } from '@/lib/factoryFlow'
import { modelLevels } from '@shared/domain-helpers'
import { ProposeSetupDialog, type SetupChange } from '@/features/factories/ProposeSetupDialog'
import type { FactoryDraft } from '@/features/factories/useFactoryDraft'
import type { SpendForecast } from '@shared/spend'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { Disclosure } from '@/components/Disclosure'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { MetaRow } from '@/components/MetaRow'
import { Toolbar } from '@/components/Toolbar'
import { SkeletonBlock } from '@/components/Skeleton'
import { Icon } from '@/components/Icon'
import { SpendMeters } from '@/components/SpendMeters'
import { describeEstimate, forecastNotice, limitMeterRows } from '@/lib/spend'
import { errorMessage } from '@/lib/errors'
import { useAsync } from '@/lib/hooks'
import { isActiveStatus } from '@/lib/runReducer'
import { navigate } from '@/lib/router'
import { needsSkillsChoice } from '@/lib/steps'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { confirm, confirmWithChoice } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { useUi } from '@/state/ui'
import { describeMissingFolder, folderBlocksRun, missingFolderUses } from '@/lib/projectFolder'
import { RunConsole } from './RunConsole'

/** The grey example text of the task box when the factory names none (also the placeholder of the field that edits it). */
const DEFAULT_TASK_PLACEHOLDER = 'Describe the task…'

/** The run shown when the URL names none: the newest active run, else the newest run. */
function useDefaultRunId(factoryId: string): { runId: string | undefined; loading: boolean; error: string | undefined; reload(): void } {
  const live = useLiveSummaries()
  const finished = useRuns((s) => s.finishedTick)
  const { data, loading, error, reload } = useAsync(() => api.runs.list({ factoryId, limit: 1 }), [factoryId, finished])
  const mine = Object.values(live)
    .filter((r) => r.factoryId === factoryId)
    .sort((a, b) => b.startedAt - a.startedAt)
  // Only the first answer counts as loading: a refresh after a run finishes keeps showing what is there.
  return { runId: mine.find((r) => isActiveStatus(r.status))?.id ?? mine[0]?.id ?? data?.[0]?.id, loading: loading && data === undefined, error, reload }
}

interface Props {
  factory: Factory
  runId: string | undefined
  /** The task and the rest of the factory are edited through the draft, so the box here is the factory's task. */
  draft: FactoryDraft
}

/** Shown above the Run button when steps read the project but the factory has no folder, so the run never starts blind. */
function MissingFolderNotice({ factory }: { factory: Factory }) {
  const uses = useMemo(() => missingFolderUses(factory), [factory])
  if (uses.length === 0) return null
  const blocks = folderBlocksRun(uses)
  const titles = uses.map((use) => use.title).join(', ')

  return (
    <div className={`callout ${blocks ? 'callout--warning' : 'callout--info'} run-form__folder`} role="status" data-missing-folder>
      <Icon name={blocks ? 'alert' : 'folder'} size={16} />
      <div className="callout__body">
        <p>
          <strong>No project folder.</strong> The project's folder is missing or the factory has no project. {describeMissingFolder(uses)}{' '}
          <span className="muted">({uses.length === 1 ? 'step' : 'steps'}: {titles})</span>
        </p>
        <div className="row">
          <Button size="sm" icon="folder" onClick={() => navigate({ page: 'projects', ...(factory.projectId ? { id: factory.projectId } : {}) })}>Open the project</Button>
        </div>
      </div>
    </div>
  )
}

/**
 * Daily limits before a run: today's use against the limits this run would draw on, and what a run of this factory
 * usually uses (from its recent runs). Says nothing when there is neither history nor a limit.
 */
function SpendForecastNotice({ forecast, error }: { forecast: SpendForecast | undefined; error?: string | undefined }) {
  // The forecast is a courtesy, never a gate: when it cannot be read the run still starts, but say why the numbers are missing.
  if (!forecast) return error ? <p className="run-form__estimate faint" role="status" data-spend-error>Today's usage and the daily limits could not be checked: {error}</p> : null
  const notice = forecastNotice(forecast)
  const estimate = describeEstimate(forecast.estimate)
  const limited = [forecast.report.all, ...forecast.report.providers.filter((p) => p.providerId && forecast.providerIds.includes(p.providerId))].filter((l) => limitMeterRows(l).length > 0)
  if (!notice && !estimate && limited.length === 0) return null
  if (!notice)
    return (
      <p className="run-form__estimate" data-spend-estimate>
        <MetaRow
          tone="faint"
          items={[estimate, limited.length > 0 ? `Today: ${limited.map((l) => `${l.name} ${limitMeterRows(l).map((r) => r.label).join(', ')}`).join('; ')}.` : undefined]}
        />
      </p>
    )
  const tone = notice.tone === 'blocked' ? 'callout--error' : notice.tone === 'warning' ? 'callout--warning' : 'callout--info'
  return (
    <div className={`callout ${tone} run-form__spend`} role="status" data-spend-notice={notice.tone}>
      <Icon name={notice.tone === 'caution' ? 'info' : 'alert'} size={16} />
      <div className="callout__body">
        <p><strong>{notice.title}</strong></p>
        <ul className="run-form__spend-list">
          {notice.lines.map((line) => <li key={line}>{line}</li>)}
        </ul>
        {estimate && notice.tone !== 'blocked' ? <p className="muted">{estimate}</p> : null}
        <div className="row">
          {limited.map((line) => <SpendMeters key={line.providerId ?? 'all'} line={{ ...line, name: line.name }} showUsage={false} />)}
        </div>
        <div>
          <Button variant="link" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Daily limits in Settings</Button>
        </div>
      </div>
    </div>
  )
}

export function RunTab({ factory, runId, draft: factoryDraft }: Props) {
  const onTaskChange = (task: string): void => factoryDraft.update((f) => ({ ...f, task }))
  const [proposing, setProposing] = useState(false)
  const hasTask = (factory.task ?? '').trim() !== ''
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const runRequest = useUi((s) => s.runRequest)
  const clearRunRequest = useUi((s) => s.clearRunRequest)
  const [starting, setStarting] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const defaultRun = useDefaultRunId(factory.id)
  const defaultRunId = defaultRun.runId
  const shownRunId = runId ?? defaultRunId

  const finished = useRuns((s) => s.finishedTick)
  const forecast = useAsync(
    () => api.spend.forecast({ factoryId: factory.id }),
    [factory, finished, settings, providers]
  )

  // The providers this run would really call (same resolver as the engine): a disabled app default is skipped for a ready one.
  const problems = useMemo(() => providerProblems(factory, providers, settings, isProviderUsable), [factory, providers, settings])
  // A provider the run would call that was deleted or switched off: the run waits until another one is chosen.
  const blockers = useMemo(() => runBlockers(factory, providers, settings), [factory, providers, settings])
  const levels = useMemo(() => modelLevels(settings?.modelLevels), [settings])
  const notReady = problems.notReady.filter((p) => !blockers.some((b) => b.providerId === p.id))

  // One start at a time: a second click or Ctrl+Enter while the folder question or the forecast is pending must not
  // start a second run. A ref, because both can arrive before React re-renders with `starting`.
  const startingRef = useRef(false)
  const start = async (): Promise<void> => {
    if (startingRef.current) return
    startingRef.current = true
    try {
      await startOnce()
    } finally {
      startingRef.current = false
      setStarting(false)
    }
  }
  const startOnce = async (): Promise<void> => {
    if ((factory.task ?? '').trim() === '') {
      inputRef.current?.focus()
      toast.info('Write a task first', 'Describe what this run should do.')
      return
    }
    if (blockers.length > 0) {
      toast.error('Choose another provider first', blockers.map((b) => describeBlocker(b, providers, levels)).join(' '))
      return
    }
    // Skills are easy to forget: ask once, and keep the answer (`skills: []` means "decided: none").
    if (needsSkillsChoice(factory)) {
      const answer = await confirmWithChoice({
        title: 'Use skills in this run?',
        message: 'This factory has no skills chosen. Skills teach the model a method, such as a security audit or a review style. Choose some now, or run without. You will not be asked again for this factory.',
        confirmLabel: 'Run without skills',
        alternateLabel: 'Choose skills'
      })
      if (answer.alternate) {
        navigate({ page: 'factory', id: factory.id, tab: 'skills' })
        return
      }
      if (!answer.ok) return
      factoryDraft.update((f) => ({ ...f, skills: [] }))
    }
    const uses = missingFolderUses(factory)
    if (folderBlocksRun(uses)) {
      const stop = uses.find((use) => use.needs.includes('files') || use.needs.includes('command') || use.needs.includes('device') || use.needs.includes('pull-request'))
      const ok = await confirm({
        title: 'Run without a project folder?',
        message: `This factory has no project folder, so the run will stop when it reaches “${stop?.title ?? 'a step that needs it'}”. Choose a folder first, or run anyway.`,
        confirmLabel: 'Run anyway'
      })
      if (!ok) return
    }
    // Fresh numbers: another factory may have run since the notice was drawn. A failure here never blocks the run;
    // the start guard in core still refuses a limit that is used up.
    setStarting(true)
    const latest = await api.spend.forecast({ factoryId: factory.id }).catch(() => undefined)
    const notice = latest ? forecastNotice(latest) : undefined
    if (latest) forecast.setData(latest)
    if (notice?.tone === 'warning') {
      const ok = await confirm({
        title: 'Run past a daily limit?',
        message: `${notice.lines.join('\n\n')}\n\nThe run is not stopped when it passes the limit, but the next one will be refused.`,
        confirmLabel: 'Run anyway'
      })
      if (!ok) return
    }
    try {
      const { runId: id } = await api.runs.start({
        factoryId: factory.id,
        input: factory.task ?? ''
      })
      navigate({ page: 'factory', id: factory.id, tab: 'task', runId: id })
    } catch (error) {
      toast.error('Could not start the run', errorMessage(error))
    }
  }

  // Ctrl/Cmd+Enter pressed outside the task box.
  useEffect(() => {
    // Read the store directly so a remounted effect (StrictMode) cannot start the run twice.
    if (useUi.getState().runRequest?.factoryId !== factory.id) return
    clearRunRequest()
    void start()
    // `start` reads the draft of this render, which is current whenever a request arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runRequest])

  useEffect(() => {
    if (!runId) inputRef.current?.focus()
  }, [runId])

  return (
    <>
      <div className="run-tab">
        <Card className="run-form" aria-label="New run">
          <MissingFolderNotice factory={factory} />
          <SpendForecastNotice forecast={forecast.data} error={forecast.error} />
          <label className="field__label" htmlFor="run-task">Task</label>
          <textarea
            id="run-task"
            ref={inputRef}
            data-run-input
            className="input run-form__input"
            rows={5}
            placeholder={factory.inputHint || DEFAULT_TASK_PLACEHOLDER}
            value={factory.task ?? ''}
            onChange={(e) => onTaskChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void start()
              }
            }}
          />
          <Disclosure label="Placeholder text for this box" className="run-form__options">
            <div className="run-form__options-body">
              <input
                className="input"
                aria-label="Task box placeholder"
                value={factory.inputHint}
                placeholder={DEFAULT_TASK_PLACEHOLDER}
                onChange={(e) => factoryDraft.update((f) => ({ ...f, inputHint: e.target.value }))}
              />
              <p className="field__hint">The grey example text in the task box. It does not reach the model.</p>
            </div>
          </Disclosure>
          <Toolbar
            className="run-form__footer"
            end={
              <Button variant="primary" icon="play" loading={starting} onClick={() => void start()} shortcut="mod+enter">
                Run
              </Button>
            }>
            <Button variant="secondary" icon="sparkles" disabled={!hasTask} onClick={() => setProposing(true)}>{factory.steps.length > 0 ? 'Add steps with AI' : 'Set up with AI'}</Button>
          </Toolbar>
          {blockers.map((b) => (
            <div key={`${b.where}:${b.providerId}:${b.tier ?? ''}`} className="callout callout--error" role="alert">
              <Icon name="alert" size={16} />
              <div className="callout__body">
                {describeBlocker(b, providers, levels)}{' '}
                {b.where === 'level' ? (
                  <Button variant="link" onClick={() => navigate({ page: 'settings', section: 'models' })}>Open Settings → Models</Button>
                ) : (
                  <Button variant="link" onClick={() => navigate({ page: 'factory', id: factory.id, tab: b.where === 'factory' ? 'model' : 'steps' })}>Choose another provider</Button>
                )}
              </div>
            </div>
          ))}
          {notReady.map((p) => (
            <div key={p.id} className="callout callout--warning" role="status">
              <Icon name="alert" size={16} />
              <div className="callout__body">
                {p.name} is not ready ({p.reason}).{' '}
                {p.factoryDefault ? 'This factory names it as its provider' : 'A step or a tier row of this factory names it'}, so the run will fail until it is set up or another provider is chosen.{' '}
                <MetaRow
                  tone="muted"
                  items={[
                    <Button key="settings" variant="link" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Open settings</Button>,
                    p.factoryDefault ? <Button key="model" variant="link" onClick={() => navigate({ page: 'factory', id: factory.id, tab: 'model' })}>Choose another provider</Button> : undefined
                  ]}
                />
              </div>
            </div>
          ))}
          {problems.noneReady ? (
            <div className="callout callout--warning" role="status">
              <Icon name="alert" size={16} />
              <div className="callout__body">
                No provider is ready, so the run will fail. Turn one on or add one.{' '}
                <Button variant="link" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Open settings</Button>
              </div>
            </div>
          ) : null}
        </Card>

        {shownRunId ? (
          <RunConsole key={shownRunId} runId={shownRunId} origin="factory" />
        ) : defaultRun.error ? (
          <ErrorState compact title="Could not load the latest run" message={defaultRun.error} onRetry={defaultRun.reload} />
        ) : defaultRun.loading ? (
          <SkeletonBlock rows={4} label="Loading the latest run" />
        ) : (
          <EmptyState icon="play" title="No runs yet" description="Write a task above and press Run. Output streams in here, step by step." />
        )}
      </div>
      <ProposeSetupDialog open={proposing} factory={factory} onClose={() => setProposing(false)} onApply={(change: SetupChange) => factoryDraft.update((f) => applySetupChange(f, change))} />
    </>
  )
}
