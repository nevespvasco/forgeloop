import { useEffect, useMemo, useRef, useState } from 'react'
import type { Factory } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, TextArea } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { SkeletonBlock } from '@/components/Skeleton'
import { ProposeSetupDialog, type SetupChange } from '@/features/factories/ProposeSetupDialog'
import type { FactoryDraft } from '@/features/factories/useFactoryDraft'
import { RunConsole } from '@/features/runs/RunConsole'
import { errorMessage } from '@/lib/errors'
import { applySetupChange } from '@/lib/factoryFlow'
import { folderBlocksRun, missingFolderUses } from '@/lib/projectFolder'
import { navigate } from '@/lib/router'
import { forecastNotice } from '@/lib/spend'
import { needsSkillsChoice } from '@/lib/steps'
import { useAsync } from '@/lib/hooks'
import { useCatalog } from '@/state/catalog'
import { confirm, confirmWithChoice } from '@/state/confirm'
import { useRuns } from '@/state/runs'
import { toast } from '@/state/toasts'
import { useTree } from '@/state/tree'
import { useUi } from '@/state/ui'
import { RunNeeds, type RunNeed } from '../workspace/RunNeeds'
import { MissingFolderNotice } from './MissingFolderNotice'
import { SpendForecastNotice } from './SpendForecastNotice'
import { useDefaultRunId } from './useDefaultRun'
import './task.css'

interface Props {
  factory: Factory
  runId: string | undefined
  /** The task and the rest of the factory are edited through the draft, so the box here is the factory's task. */
  draft: FactoryDraft
  /** What a run still needs; the task itself is said at the box, not in the list. */
  needs: readonly RunNeed[]
}

/** What the model may read, which the project decides: said here because it shapes the answer, changed there. */
function filesLabel(factory: Factory): string {
  const chosen = factory.context.include.length
  return chosen === 0 ? 'No project files chosen' : `Files the model can read: ${chosen} chosen`
}

/**
 * The Task tab: where a run is written and started (the factory's task), and below it the run being shown: the newest
 * active run, else the newest one, else what the URL names.
 */
export function TaskTab({ factory, runId, draft: factoryDraft, needs }: Props) {
  const onTaskChange = (task: string): void => {
    setTaskMissing(false)
    factoryDraft.update((f) => ({ ...f, task }))
  }
  const [proposing, setProposing] = useState(false)
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const runRequest = useUi((s) => s.runRequest)
  const clearRunRequest = useUi((s) => s.clearRunRequest)
  const [starting, setStarting] = useState(false)
  const [taskMissing, setTaskMissing] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const defaultRun = useDefaultRunId(factory.id)
  const defaultRunId = defaultRun.runId
  const shownRunId = runId ?? defaultRunId

  const finished = useRuns((s) => s.finishedTick)
  const forecast = useAsync(
    () => api.spend.forecast({ factoryId: factory.id }),
    [factory, finished, settings, providers]
  )

  const listed = needs.filter((n) => n.id !== 'task')
  const blocked = listed.some((n) => n.blocks)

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
      setTaskMissing(true)
      inputRef.current?.focus()
      return
    }
    // The list above the button says what is missing.
    if (blocked) return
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

  const showAllRuns = (): void => {
    useTree.getState().setHistoryScope({ factoryId: factory.id })
    navigate({ page: 'history' })
  }

  return (
    <>
      <div className="run-tab">
        <Card as="section" className="run-form" aria-label="New run">
          <Field label="What should this run do?" error={taskMissing ? 'Write the task first.' : undefined}>
            {(id) => (
              <TextArea
                id={id}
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
            )}
          </Field>
          <p className="run-form__links">
            <Link to={{ page: 'work' }}><Icon name="inbox" size={14} /> Start from an issue, pull request or note</Link>
            {factory.projectId ? <Link to={{ page: 'projects', id: factory.projectId, tab: 'files' }}><Icon name="folder" size={14} /> {filesLabel(factory)}</Link> : null}
          </p>
          <MissingFolderNotice factory={factory} />
          <RunNeeds needs={listed} tab="task" />
          <SpendForecastNotice forecast={forecast.data} />
          <div className="run-form__footer">
            <Button icon="sparkles" onClick={() => setProposing(true)}>{factory.steps.length > 0 ? 'Add steps with AI' : 'Set up with AI'}</Button>
            <span className="spacer" />
            <Button variant="primary" icon="play" loading={starting} disabled={blocked} onClick={() => void start()} shortcut="mod+enter">Run</Button>
          </div>
        </Card>

        {shownRunId ? (
          <div className="run-tab__head">
            <h2 className="run-tab__heading">{shownRunId === defaultRunId ? 'Latest run' : 'Earlier run'}</h2>
            <span className="spacer" />
            {shownRunId === defaultRunId || !defaultRunId ? null : <Button size="sm" variant="ghost" onClick={() => navigate({ page: 'factory', id: factory.id, tab: 'task' })}>Show the latest run</Button>}
            <Button size="sm" variant="ghost" icon="history" onClick={showAllRuns}>All runs of this factory</Button>
          </div>
        ) : null}
        {shownRunId ? (
          <RunConsole key={shownRunId} runId={shownRunId} origin="factory" />
        ) : defaultRun.error ? (
          <ErrorState compact title="Could not load the latest run" message={defaultRun.error} onRetry={defaultRun.reload} />
        ) : defaultRun.loading ? (
          <SkeletonBlock rows={4} label="Loading the latest run" />
        ) : (
          <EmptyState icon="play" title="No runs yet" description="Write the task above and press Run. What each step answers appears here." />
        )}
      </div>
      <ProposeSetupDialog open={proposing} factory={factory} onClose={() => setProposing(false)} onApply={(change: SetupChange) => factoryDraft.update((f) => applySetupChange(f, change))} />
    </>
  )
}
