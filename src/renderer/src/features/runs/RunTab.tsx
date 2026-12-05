import { useEffect, useMemo, useRef, useState } from 'react'
import type { Factory } from '@shared/domain'
import { applySetupChange } from '@/lib/factoryFlow'
import { ProposeSetupDialog, type SetupChange } from '@/features/factories/ProposeSetupDialog'
import type { FactoryDraft } from '@/features/factories/useFactoryDraft'
import type { SpendForecast } from '@shared/spend'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { SpendMeters } from '@/components/SpendMeters'
import { describeEstimate, forecastNotice, limitMeterRows } from '@/lib/spend'
import { errorMessage } from '@/lib/errors'
import { useAsync } from '@/lib/hooks'
import { isActiveStatus } from '@/lib/runReducer'
import { navigate } from '@/lib/router'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { useUi } from '@/state/ui'
import { describeMissingFolder, folderBlocksRun, missingFolderUses } from '@/lib/projectFolder'
import { RunConsole } from './RunConsole'
import { useRunDraft, useRunDrafts } from './runDraft'

/** The run shown when the URL names none: the newest active run, else the newest run. */
function useDefaultRunId(factoryId: string): string | undefined {
  const live = useLiveSummaries()
  const finished = useRuns((s) => s.finishedTick)
  const { data } = useAsync(() => api.runs.list({ factoryId, limit: 1 }), [factoryId, finished])
  const mine = Object.values(live)
    .filter((r) => r.factoryId === factoryId)
    .sort((a, b) => b.startedAt - a.startedAt)
  return mine.find((r) => isActiveStatus(r.status))?.id ?? mine[0]?.id ?? data?.[0]?.id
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
function SpendForecastNotice({ forecast }: { forecast: SpendForecast | undefined }) {
  if (!forecast) return null
  const notice = forecastNotice(forecast)
  const estimate = describeEstimate(forecast.estimate)
  const limited = [forecast.report.all, ...forecast.report.providers.filter((p) => p.providerId && forecast.providerIds.includes(p.providerId))].filter((l) => limitMeterRows(l).length > 0)
  if (!notice && !estimate && limited.length === 0) return null
  if (!notice)
    return (
      <p className="run-form__estimate faint" data-spend-estimate>
        {estimate}
        {limited.length > 0 ? ` Today: ${limited.map((l) => `${l.name} ${limitMeterRows(l).map((r) => r.label).join(', ')}`).join('; ')}.` : ''}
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
        <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'general' })}>Daily limits in Settings</button>
      </div>
    </div>
  )
}

export function RunTab({ factory, runId, draft: factoryDraft }: Props) {
  const onTaskChange = (task: string): void => factoryDraft.update((f) => ({ ...f, task }))
  const [proposing, setProposing] = useState(false)
  const hasTask = (factory.task ?? '').trim() !== ''
  const draft = useRunDraft(factory.id)
  const patch = useRunDrafts((s) => s.patch)
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const runRequest = useUi((s) => s.runRequest)
  const clearRunRequest = useUi((s) => s.clearRunRequest)
  const [starting, setStarting] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const defaultRunId = useDefaultRunId(factory.id)
  const shownRunId = runId ?? defaultRunId

  const finished = useRuns((s) => s.finishedTick)
  const forecast = useAsync(
    () => api.spend.forecast({ factoryId: factory.id, providerId: draft.choice.providerId, model: draft.choice.model }),
    [factory, draft.choice.providerId, draft.choice.model, finished, settings, providers]
  )

  const effective = providers.find((p) => p.id === (draft.choice.providerId ?? factory.providerId ?? settings?.defaultProviderId))
  const unusable = effective !== undefined && !isProviderUsable(effective)

  const start = async (): Promise<void> => {
    if ((factory.task ?? '').trim() === '') {
      inputRef.current?.focus()
      toast.info('Write a task first', 'Describe what this run should do.')
      return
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
    const latest = await api.spend.forecast({ factoryId: factory.id, providerId: draft.choice.providerId, model: draft.choice.model }).catch(() => undefined)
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
    setStarting(true)
    try {
      const { runId: id } = await api.runs.start({
        factoryId: factory.id,
        input: factory.task ?? '',
        providerId: draft.choice.providerId,
        model: draft.choice.model
      })
      navigate({ page: 'factory', id: factory.id, tab: 'task', runId: id })
    } catch (error) {
      toast.error('Could not start the run', errorMessage(error))
    } finally {
      setStarting(false)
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
        <section className="card run-form" aria-label="New run">
          <MissingFolderNotice factory={factory} />
          <SpendForecastNotice forecast={forecast.data} />
          <label className="field__label" htmlFor="run-task">Task</label>
          <textarea
            id="run-task"
            ref={inputRef}
            data-run-input
            className="input run-form__input"
            rows={5}
            placeholder={factory.inputHint || 'Describe the task…'}
            value={factory.task ?? ''}
            onChange={(e) => onTaskChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void start()
              }
            }}
          />
          <details className="run-form__options">
            <summary>Placeholder text for this box</summary>
            <input
              className="input"
              aria-label="Task box placeholder"
              value={factory.inputHint}
              placeholder="Describe the task…"
              onChange={(e) => factoryDraft.update((f) => ({ ...f, inputHint: e.target.value }))}
            />
            <p className="field__hint">The grey example text in the task box. It does not reach the model.</p>
          </details>
          <div className="run-form__footer">
            <details className="run-form__options">
              <summary>Provider for this run</summary>
              <ProviderModelPicker
                compact
                inheritLabel={`Factory default${factory.providerId ? '' : ' / app default'}`}
                fallbackProviderId={factory.providerId}
                value={draft.choice}
                onChange={(choice) => patch(factory.id, { choice })}
              />
            </details>
            <Button variant="secondary" icon="sparkles" disabled={!hasTask} onClick={() => setProposing(true)}>Propose setup from task</Button>
            <Button variant="primary" icon="play" loading={starting} onClick={() => void start()} shortcut="mod+enter">
              Run
            </Button>
          </div>
          {unusable ? (
            <div className="callout callout--warning" role="status">
              <Icon name="alert" size={16} />
              <div className="callout__body">
                {effective?.name} is not ready (
                {!effective?.enabled ? 'disabled' : effective.kind === 'cli' ? 'no command set' : 'no API key stored'}). The run will fail until it is configured.{' '}
                <button type="button" className="link-button" onClick={() => navigate({ page: 'settings' })}>Open settings</button>
              </div>
            </div>
          ) : null}
        </section>

        {shownRunId ? (
          <RunConsole key={shownRunId} runId={shownRunId} origin="factory" />
        ) : (
          <EmptyState icon="play" title="No runs yet" description="Write a task above and press Run. Output streams in here, step by step." />
        )}
      </div>
      <ProposeSetupDialog open={proposing} factory={factory} onClose={() => setProposing(false)} onApply={(change: SetupChange) => factoryDraft.update((f) => applySetupChange(f, change))} />
    </>
  )
}
