import { useState } from 'react'
import type { Run } from '@shared/domain'
import { workItemLabel } from '@shared/work'
import { api } from '@/api'
import { StatusPill } from '@/components/Badge'
import { CostLabel } from '@/components/CostLabel'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { Menu, type MenuItem } from '@/components/Menu'
import { errorMessage } from '@/lib/errors'
import { formatDuration, formatRelative } from '@/lib/format'
import { navigate } from '@/lib/router'
import { runDurationMs, triggerBadge } from '@/lib/runs'
import { totalUsage } from '@/lib/runReducer'
import { assertProvidersAvailable } from '@/lib/runGuard'
import { useBusy } from '@/lib/useBusy'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { CompareDialog } from './CompareDialog'
import { SendToDialog, useCanSend } from './publish'
import { archiveRun, deleteRun } from './runActions'
import { taskTitle } from './runView'
import { StopRunButton } from './StopRunButton'

interface Props {
  run: Run
  origin: 'factory' | 'history'
  active: boolean
  now: number
  /** The factory was edited after this run started. */
  designChanged: boolean
  /** Hide *Stop run* here when the panel the run waits on already has one. */
  canStop: boolean
  showTask: boolean
  onShowTask(open: boolean): void
  onOpenRun(runId: string): void
}

/** The run's name (its task), its state and facts on one line, and the menu with everything that is not needed now. */
export function RunHeader({ run, origin, active, now, designChanged, canStop, showTask, onShowTask, onOpenRun }: Props) {
  const factory = useCatalog((s) => s.factories.data.find((f) => f.id === run.factoryId))
  const work = useBusy<'stop' | 'start'>()
  const [comparing, setComparing] = useState(false)
  const [sending, setSending] = useState(false)
  const canSend = useCanSend()
  const { title, more } = taskTitle(run.input)
  const trigger = triggerBadge(run.trigger)
  const Heading = origin === 'history' ? 'h1' : 'h2'

  const stop = (): Promise<void> =>
    work.run('stop', async () => {
      try {
        await api.runs.cancel(run.id)
      } catch (error) {
        toast.error('Could not stop the run', errorMessage(error))
      }
    })
  const again = (): Promise<void> =>
    work.run('start', async () => {
      try {
        const { runId } = await api.runs.rerun(run.id)
        onOpenRun(runId)
      } catch (error) {
        toast.error('Could not run it again', errorMessage(error))
      }
    })
  const againWithCurrent = async (): Promise<void> => {
    if (!factory) return
    const ok = await confirm({
      title: 'Run this task with the current steps?',
      message: `“${factory.name}” was edited after this run. This starts a new run of the same task, from the first step, with the factory as it is now.`,
      confirmLabel: 'Run'
    })
    if (!ok) return
    await work.run('start', async () => {
      try {
        assertProvidersAvailable(factory)
        const { runId } = await api.runs.start({ factoryId: factory.id, input: run.input, ...(run.origin ? { origin: run.origin.ref } : {}) })
        onOpenRun(runId)
      } catch (error) {
        toast.error('Could not start the run', errorMessage(error))
      }
    })
  }
  const exportRecord = async (): Promise<void> => {
    try {
      const path = await api.runs.exportToFile(run.id)
      if (path) toast.success('Run record saved', path)
    } catch (error) {
      toast.error('Could not save the run record', errorMessage(error))
    }
  }

  const stopFirst = 'Stop the run first'
  const items: MenuItem[] = [
    ...(active
      ? []
      : ([
          { id: 'again', label: designChanged ? 'Run again with the steps it had' : 'Run again', icon: 'refresh', description: 'The same task, from the first step', disabled: work.busy !== undefined, onSelect: () => void again() },
          ...(designChanged && factory ? [{ id: 'again-current', label: 'Run again with the current steps…', icon: 'play', description: 'The factory was edited after this run', disabled: work.busy !== undefined, onSelect: () => void againWithCurrent() }] : []),
          ...(run.baseCommit ? [{ id: 'compare', label: 'Try another model preset…', icon: 'layers', description: 'The same task at the same commit, then compare', onSelect: () => setComparing(true) }] : []),
          ...(canSend ? [{ id: 'send', label: 'Send the answer to…', icon: 'send', onSelect: () => setSending(true) }] : []),
          { id: 'export', label: 'Save the run record to a file…', icon: 'download', onSelect: () => void exportRecord() }
        ] as MenuItem[])),
    { id: 'archive', label: run.archivedAt !== undefined ? 'Restore' : 'Archive', icon: run.archivedAt !== undefined ? 'refresh' : 'archive', separated: !active, disabled: active, ...(active ? { description: stopFirst } : {}), onSelect: () => void archiveRun(run) },
    {
      id: 'delete',
      label: 'Delete…',
      icon: 'trash',
      danger: true,
      disabled: active,
      ...(active ? { description: stopFirst } : {}),
      onSelect: () => void deleteRun(run, () => navigate(origin === 'history' ? { page: 'history' } : { page: 'factory', id: run.factoryId, tab: 'task' }))
    }
  ]

  return (
    <header className="run__header">
      <div className="run__title-row">
        <Heading className="run__title">{title}</Heading>
        <div className="run__actions">
          {active && canStop ? <StopRunButton loading={work.busy === 'stop'} onStop={() => void stop()} /> : null}
          <Menu iconOnly label="More actions for this run" align="end" items={items} />
        </div>
      </div>
      <p className="run__facts">
        <StatusPill status={run.status} />
        {run.archivedAt !== undefined ? <span>Archived</span> : null}
        <span className="mono">{formatDuration(runDurationMs(run, now))}</span>
        <CostLabel usage={totalUsage(run)} />
        {origin === 'history' && factory ? <Link to={{ page: 'factory', id: run.factoryId, tab: 'task', runId: run.id }}>{run.factoryName}</Link> : <span>{run.factoryName}</span>}
        <span title={new Date(run.startedAt).toLocaleString()}>{formatRelative(run.startedAt)}</span>
        {trigger ? <span>{trigger.label}</span> : null}
        {run.resumedFrom ? <Link to={origin === 'history' ? { page: 'history', runId: run.resumedFrom } : { page: 'factory', id: run.factoryId, tab: 'task', runId: run.resumedFrom }}>Continues an earlier run</Link> : null}
        {run.origin ? (
          run.origin.url ? (
            <a className="run__origin" href={run.origin.url} target="_blank" rel="noreferrer noopener" title={`${run.origin.title}. Opens in your browser.`}>
              {workItemLabel(run.origin.ref)} <Icon name="external" size={11} />
            </a>
          ) : (
            <span title={run.origin.title}>{workItemLabel(run.origin.ref)}</span>
          )
        ) : null}
        {more ? (
          <button type="button" className="link-button" aria-expanded={showTask} onClick={() => onShowTask(!showTask)}>
            {showTask ? 'Hide the task' : 'Show the whole task'}
          </button>
        ) : null}
      </p>
      {more && showTask ? <pre className="run__input" role="region" tabIndex={0} aria-label="Task">{run.input}</pre> : null}
      {run.baseCommit && !active ? (
        <CompareDialog
          run={run}
          open={comparing}
          onClose={() => setComparing(false)}
          onStarted={(runId) => {
            setComparing(false)
            onOpenRun(runId)
          }}
        />
      ) : null}
      <SendToDialog open={sending} onClose={() => setSending(false)} />
    </header>
  )
}
