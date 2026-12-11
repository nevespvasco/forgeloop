import { useEffect, useMemo, useRef, useState } from 'react'
import { CardFooter, CardHeader } from '@nevespvasco/dark-ui-kit'
import type { Factory } from '@shared/domain'
import { modelLevels } from '@shared/domain-helpers'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { Collapse } from '@/components/Collapse'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { TextArea, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { ProposeSetupDialog, type SetupChange } from '@/features/factories/ProposeSetupDialog'
import type { FactoryDraft } from '@/features/factories/useFactoryDraft'
import { RunConsole } from '@/features/runs/RunConsole'
import { errorMessage } from '@/lib/errors'
import { applySetupChange, describeBlocker, providerProblems, runBlockers } from '@/lib/factoryFlow'
import { folderBlocksRun, missingFolderUses } from '@/lib/projectFolder'
import { navigate } from '@/lib/router'
import { forecastNotice } from '@/lib/spend'
import { needsSkillsChoice } from '@/lib/steps'
import { useAsync } from '@/lib/hooks'
import { isProviderUsable, useCatalog } from '@/state/catalog'
import { confirm, confirmWithChoice } from '@/state/confirm'
import { useRuns } from '@/state/runs'
import { toast } from '@/state/toasts'
import { useUi } from '@/state/ui'
import { MissingFolderNotice } from './MissingFolderNotice'
import { RunBlockers } from './RunBlockers'
import { SpendForecastNotice } from './SpendForecastNotice'
import { useDefaultRunId } from './useDefaultRun'
import './task.css'

interface Props {
  factory: Factory
  runId: string | undefined
  /** The task and the rest of the factory are edited through the draft, so the box here is the factory's task. */
  draft: FactoryDraft
}

/**
 * The Task tab: where a run is written and started (the factory's task), and below it the run being shown: the newest
 * active run, else the newest one, else what the URL names.
 */
export function TaskTab({ factory, runId, draft: factoryDraft }: Props) {
  const onTaskChange = (task: string): void => factoryDraft.update((f) => ({ ...f, task }))
  const [proposing, setProposing] = useState(false)
  const hasTask = (factory.task ?? '').trim() !== ''
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const runRequest = useUi((s) => s.runRequest)
  const clearRunRequest = useUi((s) => s.clearRunRequest)
  const [starting, setStarting] = useState(false)
  const [hintOpen, setHintOpen] = useState(false)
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
        <Card as="section" className="run-form" aria-label="New run">
          <CardHeader
            icon={<Icon name="play" size={18} />}
            title="New run"
            description="Describe what this run should do. The same box is the factory's task."
          />
          <MissingFolderNotice factory={factory} />
          <SpendForecastNotice forecast={forecast.data} />
          <label className="field__label" htmlFor="run-task">Task</label>
          <TextArea
            id="run-task"
            ref={inputRef}
            data-run-input
            className="run-form__input"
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
          <div className="run-form__options">
            <button type="button" className="run-form__options-toggle" aria-expanded={hintOpen} aria-controls="run-hint-panel" onClick={() => setHintOpen((v) => !v)}>
              <Icon name="chevronRight" size={14} className="chevron-turn" />
              Placeholder text for this box
            </button>
            <Collapse open={hintOpen} id="run-hint-panel">
              <div className="run-form__options-body">
                <TextInput
                  aria-label="Task box placeholder"
                  value={factory.inputHint}
                  placeholder="Describe the task…"
                  onChange={(e) => factoryDraft.update((f) => ({ ...f, inputHint: e.target.value }))}
                />
                <p className="field__hint">The grey example text in the task box. It does not reach the model.</p>
              </div>
            </Collapse>
          </div>
          <RunBlockers factory={factory} blockers={blockers} notReady={notReady} problems={problems} providers={providers} levels={levels} />
          <CardFooter
            className="run-form__footer"
            action={
              <span className="run-form__actions">
                <Button variant="secondary" icon="sparkles" disabled={!hasTask} onClick={() => setProposing(true)}>{factory.steps.length > 0 ? 'Add steps with AI' : 'Set up with AI'}</Button>
                <Button variant="primary" icon="play" loading={starting} onClick={() => void start()} shortcut="mod+enter">
                  Run
                </Button>
              </span>
            }
          >
            Everything is saved as you type.
          </CardFooter>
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
