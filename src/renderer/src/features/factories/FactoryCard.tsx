import { useMemo } from 'react'
import type { Factory, ScheduleInfo } from '@shared/domain'
import { api } from '@/api'
import { IconButton } from '@/components/Button'
import { Icon, type IconName } from '@/components/Icon'
import { Link } from '@/components/Link'
import { Menu } from '@/components/Menu'
import { Spinner } from '@/components/Spinner'
import { formatRelative, pluralize } from '@/lib/format'
import { describeSchedule } from '@/lib/schedule'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { countAllSteps } from '@/lib/steps'
import { type BoardRun, type BoardState } from '@/lib/factoryBoard'
import { providerLabel, useCatalog } from '@/state/catalog'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { archiveFactory, cleanUpRuns, deleteFactory, duplicateFactory, exportFactory, renameFactory, togglePin } from './factoryActions'
import { useSaveAsTemplate } from '@/features/templates/useSaveAsTemplate'
import { useTree } from '@/state/tree'
import './factories.css'

/** Undefined until run history has been read: a card must not say "Never run" about a factory whose runs could not be listed. */
export function useLastRuns(): Map<string, BoardRun> | undefined {
  const finished = useRuns((s) => s.finishedTick)
  const started = useRuns((s) => s.startedTick)
  const live = useLiveSummaries()
  const { data } = useAsync(() => api.runs.list({ limit: 200 }), [finished, started])
  return useMemo(() => {
    if (data === undefined) return undefined
    const byFactory = new Map<string, BoardRun>()
    const consider = (factoryId: string, run: BoardRun): void => {
      const current = byFactory.get(factoryId)
      if (!current || run.startedAt > current.startedAt) byFactory.set(factoryId, run)
    }
    for (const summary of data ?? []) consider(summary.factoryId, { status: summary.status, startedAt: summary.startedAt })
    for (const run of Object.values(live)) consider(run.factoryId, { status: run.status, startedAt: run.startedAt })
    return byFactory
  }, [data, live])
}

export function useSchedules(): Map<string, ScheduleInfo> {
  const factories = useCatalog((s) => s.factories.data)
  const key = factories.map((f) => `${f.id}:${f.updatedAt}`).join('|')
  const { data } = useAsync(() => api.scheduler.list(), [key])
  return useMemo(() => new Map((data ?? []).map((info) => [info.factoryId, info])), [data])
}

const STATE_VIEW: Record<BoardState, { label: string; icon: IconName | 'spinner'; tone: 'accent' | 'info' | 'error' | 'muted' }> = {
  'needs-you': { label: 'Needs you', icon: 'pause', tone: 'accent' },
  running: { label: 'Running', icon: 'spinner', tone: 'info' },
  failed: { label: 'Last run failed', icon: 'errorCircle', tone: 'error' },
  draft: { label: 'Draft', icon: 'edit', tone: 'muted' },
  scheduled: { label: 'Scheduled', icon: 'clock', tone: 'info' },
  idle: { label: 'Ready', icon: 'checkCircle', tone: 'muted' }
}

/** Status in a list is an icon with coloured text, never a filled lozenge (ADR-0019). */
function StateLabel({ state }: { state: BoardState }) {
  const view = STATE_VIEW[state]
  return (
    <span className={`factory-card__state factory-card__state--${view.tone}`}>
      {view.icon === 'spinner' ? <Spinner size={12} /> : <Icon name={view.icon} size={12} />}
      {view.label}
    </span>
  )
}

interface FactoryCardProps {
  factory: Factory
  state: BoardState
  lastRun: BoardRun | undefined
  runsKnown: boolean
  schedule: ScheduleInfo | undefined
  /** Show which project the factory belongs to. Off when the card sits under its project's heading. */
  showProject?: boolean
}

export function FactoryCard({ factory, state, lastRun, runsKnown, schedule, showProject = true }: FactoryCardProps) {
  const providers = useCatalog((s) => s.providers.data)
  const projects = useCatalog((s) => s.projects.data)
  const schedulerOn = useCatalog((s) => s.settings.data?.schedulerEnabled ?? true)
  const stepCount = countAllSteps(factory.steps)
  const saveTemplate = useSaveAsTemplate()
  const project = projects.find((p) => p.id === factory.projectId)
  return (
    <li className={`card factory-card${state === 'needs-you' ? ' is-waiting' : ''}`} data-state={state}>
      {saveTemplate.dialog}
      <div className="factory-card__head">
        <h3 className="factory-card__title">
          <Link to={{ page: 'factory', id: factory.id, tab: 'task' }} className="factory-card__link" data-nav-item>
            {factory.pinned ? <Icon name="pin" size={13} aria-label="Pinned" /> : null}
            <span className="truncate">{factory.name}</span>
          </Link>
        </h3>
        <div className="factory-card__actions">
          <IconButton icon="pin" size="sm" label={factory.pinned ? 'Unpin' : 'Pin to top'} active={factory.pinned} onClick={() => void togglePin(factory)} />
          <Menu
            iconOnly
            size="sm"
            align="end"
            label={`Actions for ${factory.name}`}
            items={[
              { id: 'design', label: 'Edit steps', icon: 'edit', onSelect: () => navigate({ page: 'factory', id: factory.id, tab: 'steps' }) },
              { id: 'rename', label: 'Rename…', icon: 'edit', onSelect: () => void renameFactory(factory) },
              { id: 'duplicate', label: 'Duplicate', icon: 'copy', onSelect: () => void duplicateFactory(factory.id) },
              { id: 'copy', label: 'Copy to project…', icon: 'folder', onSelect: () => useTree.getState().setCopying(factory.id) },
              { id: 'template', label: 'Save as template…', icon: 'grid', onSelect: () => saveTemplate.start(factory) },
              { id: 'export', label: 'Export to file…', icon: 'download', onSelect: () => void exportFactory(factory.id) },
              { id: 'runs', label: 'Clean up runs…', icon: 'history', onSelect: () => cleanUpRuns({ factoryId: factory.id }) },
              { id: 'archive', label: 'Archive', icon: 'archive', separated: true, onSelect: () => void archiveFactory(factory, true) },
              { id: 'delete', label: 'Delete…', icon: 'trash', danger: true, separated: true, onSelect: () => void deleteFactory(factory) }
            ]}
          />
        </div>
      </div>
      {showProject && project ? (
        <p className="factory-card__project">
          <Icon name="folder" size={12} />
          <span className="truncate">{project.name}</span>
        </p>
      ) : null}
      <p className="factory-card__description">{factory.description || <span className="faint">No description</span>}</p>
      <div className="factory-card__meta">
        <StateLabel state={state} />
        <span className="factory-card__facts">
          <span className="truncate">{providerLabel(providers, factory.providerId)}</span>
          <span aria-hidden="true">·</span>
          <span>{pluralize(stepCount, 'step')}</span>
          {factory.schedule?.enabled ? (
            <>
              <span aria-hidden="true">·</span>
              <span
                className={`factory-card__schedule${schedulerOn ? '' : ' is-paused'}`}
                title={`${describeSchedule(factory.schedule)}${schedulerOn ? '' : ' (paused: scheduled runs are off in Settings)'}${schedule?.nextRunAt ? `. Next run ${new Date(schedule.nextRunAt).toLocaleString()}` : ''}`}
              >
                <Icon name="clock" size={12} />
                <span className="sr-only">Scheduled: </span>
                {describeSchedule(factory.schedule)}
              </span>
            </>
          ) : null}
        </span>
        {lastRun ? (
          <time className="factory-card__last faint" dateTime={new Date(lastRun.startedAt).toISOString()}>{formatRelative(lastRun.startedAt)}</time>
        ) : runsKnown ? (
          <span className="factory-card__last faint">Never run</span>
        ) : null}
      </div>
    </li>
  )
}
