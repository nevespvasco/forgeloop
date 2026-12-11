import { useMemo } from 'react'
import type { Factory, ScheduleInfo } from '@shared/domain'
import { api } from '@/api'
import { IconButton } from '@/components/Button'
import { Card } from '@/components/Card'
import { Icon, type IconName } from '@/components/Icon'
import { Link } from '@/components/Link'
import { MetaRow } from '@/components/MetaRow'
import { Menu } from '@/components/Menu'
import { RelativeTime } from '@/components/RelativeTime'
import { Spinner } from '@/components/Spinner'
import { StatusLabel } from '@/components/StatusLabel'
import { formatDateTime, pluralize } from '@/lib/format'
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

/** The last run of each factory and, when the history could not be read, why. `runs` is undefined until it has been read once. */
export function useLastRunsResult(): { runs: Map<string, BoardRun> | undefined; error: string | undefined; reload(): void } {
  const finished = useRuns((s) => s.finishedTick)
  const started = useRuns((s) => s.startedTick)
  const live = useLiveSummaries()
  const { data, error, reload } = useAsync(() => api.runs.list({ limit: 200 }), [finished, started])
  const runs = useMemo(() => {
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
  return { runs, error, reload }
}

/** Undefined until run history has been read: a card must not say "Never run" about a factory whose runs could not be listed. */
export function useLastRuns(): Map<string, BoardRun> | undefined {
  return useLastRunsResult().runs
}

export function useSchedulesResult(): { schedules: Map<string, ScheduleInfo>; error: string | undefined } {
  const factories = useCatalog((s) => s.factories.data)
  const key = factories.map((f) => `${f.id}:${f.updatedAt}`).join('|')
  const { data, error } = useAsync(() => api.scheduler.list(), [key])
  const schedules = useMemo(() => new Map((data ?? []).map((info) => [info.factoryId, info])), [data])
  return { schedules, error }
}

export function useSchedules(): Map<string, ScheduleInfo> {
  return useSchedulesResult().schedules
}

const STATE_VIEW: Record<BoardState, { label: string; icon: IconName | 'spinner'; tone: 'accent' | 'info' | 'error' | 'neutral' }> = {
  'needs-you': { label: 'Needs you', icon: 'pause', tone: 'accent' },
  running: { label: 'Running', icon: 'spinner', tone: 'info' },
  failed: { label: 'Last run failed', icon: 'errorCircle', tone: 'error' },
  draft: { label: 'Draft', icon: 'edit', tone: 'neutral' },
  scheduled: { label: 'Scheduled', icon: 'clock', tone: 'info' },
  idle: { label: 'Ready', icon: 'checkCircle', tone: 'neutral' }
}

/** Status in a list is an icon with coloured text, never a filled lozenge (ADR-0019). */
function StateLabel({ state }: { state: BoardState }) {
  const view = STATE_VIEW[state]
  return view.icon === 'spinner' ? (
    <StatusLabel tone={view.tone} className="factory-card__state"><Spinner size={12} />{view.label}</StatusLabel>
  ) : (
    <StatusLabel tone={view.tone} icon={view.icon} className="factory-card__state">{view.label}</StatusLabel>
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
  const scheduleTitle = factory.schedule?.enabled
    ? `${describeSchedule(factory.schedule)}${schedulerOn ? '' : ' (paused: scheduled runs are off in Settings)'}${schedule?.nextRunAt ? `. Next run ${formatDateTime(schedule.nextRunAt)}` : ''}`
    : undefined
  return (
    <Card as="li" interactive className={`factory-card${state === 'needs-you' ? ' is-waiting' : ''}`} data-state={state}>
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
        <MetaRow className="factory-card__project" items={[<span key="project" className="factory-card__project-name"><Icon name="folder" size={12} /><span className="truncate">{project.name}</span></span>]} />
      ) : null}
      <p className="factory-card__description">{factory.description || <span className="faint">No description</span>}</p>
      <div className="factory-card__meta">
        <StateLabel state={state} />
        <MetaRow
          className="factory-card__facts"
          items={[
            <span key="provider" className="truncate">{providerLabel(providers, factory.providerId)}</span>,
            pluralize(stepCount, 'step'),
            factory.schedule?.enabled ? (
              <span key="schedule" className={`factory-card__schedule${schedulerOn ? '' : ' is-paused'}`} title={scheduleTitle}>
                <Icon name="clock" size={12} />
                <span className="sr-only">Scheduled: </span>
                {describeSchedule(factory.schedule)}
              </span>
            ) : null
          ]}
        />
        {lastRun ? (
          <span className="factory-card__last faint"><RelativeTime at={lastRun.startedAt} /></span>
        ) : runsKnown ? (
          <span className="factory-card__last faint">Never run</span>
        ) : null}
      </div>
    </Card>
  )
}
