import { useMemo } from 'react'
import { CardFooter, CardHeader, CardStats } from '@nevespvasco/dark-ui-kit'
import type { Factory, ScheduleInfo } from '@shared/domain'
import { api } from '@/api'
import { StatusPill } from '@/components/Badge'
import { IconButton } from '@/components/Button'
import { Card } from '@/components/Card'
import { Icon, type IconName } from '@/components/Icon'
import { Link } from '@/components/Link'
import { Menu } from '@/components/Menu'
import { Spinner } from '@/components/Spinner'
import { type BoardRun, type BoardState } from '@/lib/factoryBoard'
import { formatRelative, pluralize } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { describeSchedule } from '@/lib/schedule'
import { navigate } from '@/lib/router'
import { countAllSteps } from '@/lib/steps'
import { providerLabel, useCatalog } from '@/state/catalog'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { useTree } from '@/state/tree'
import { useSaveAsTemplate } from '@/features/templates/useSaveAsTemplate'
import { archiveFactory, cleanUpRuns, deleteFactory, duplicateFactory, exportFactory, renameFactory, togglePin } from '../factoryActions'

export type LastRun = BoardRun

/** Undefined until run history has been read: a card must not say "Never run" about a factory whose runs could not be listed. */
export function useLastRuns(): Map<string, LastRun> | undefined {
  const finished = useRuns((s) => s.finishedTick)
  const started = useRuns((s) => s.startedTick)
  const live = useLiveSummaries()
  const { data } = useAsync(() => api.runs.list({ limit: 200 }), [finished, started])
  return useMemo(() => {
    if (data === undefined) return undefined
    const byFactory = new Map<string, LastRun>()
    const consider = (factoryId: string, run: LastRun): void => {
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

interface Props {
  factory: Factory
  /** Where the factory stands on the board (ADR-0082): shown on the card, and a factory that needs you is marked. */
  state: BoardState
  lastRun: LastRun | undefined
  /** False until run history has been read: a card must not say "Never run" about a factory whose runs could not be listed. */
  runsKnown: boolean
  schedule: ScheduleInfo | undefined
  /** Show which project the factory belongs to. Off when the card sits under its project's heading. */
  showProject?: boolean
}

/** A factory in the list: its name opens it; the state, the provider, the size and the last run are read off the card. */
export function FactoryCard({ factory, state, lastRun, runsKnown, schedule, showProject = true }: Props) {
  const providers = useCatalog((s) => s.providers.data)
  const projects = useCatalog((s) => s.projects.data)
  const project = showProject ? projects.find((p) => p.id === factory.projectId) : undefined
  const schedulerOn = useCatalog((s) => s.settings.data?.schedulerEnabled ?? true)
  const saveTemplate = useSaveAsTemplate()
  const scheduled = factory.schedule?.enabled ? factory.schedule : undefined
  return (
    <Card as="li" className={`factory-card${state === 'needs-you' ? ' is-waiting' : ''}`} data-state={state}>
      {saveTemplate.dialog}
      <CardHeader
        icon={<Icon name={factory.pinned ? 'pin' : 'layers'} size={18} />}
        title={
          <Link to={{ page: 'factory', id: factory.id, tab: 'task' }} className="factory-card__link" data-nav-item>
            {factory.name}
          </Link>
        }
        description={factory.description || <span className="faint">No description</span>}
        action={
          <span className="factory-card__actions">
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
          </span>
        }
      />
      <CardStats
        items={[
          { label: 'Steps', value: pluralize(countAllSteps(factory.steps), 'step') },
          {
            label: 'Last run',
            value: lastRun ? (
              <span className="factory-card__last">
                <StatusPill status={lastRun.status} />
                <time className="faint" dateTime={new Date(lastRun.startedAt).toISOString()}>{formatRelative(lastRun.startedAt)}</time>
              </span>
            ) : runsKnown ? (
              <span className="faint">Never run</span>
            ) : (
              '—'
            )
          }
        ]}
      />
      <CardFooter>
        <span className="factory-card__foot">
          <StateLabel state={state} />
          {project ? (
            <span className="factory-card__project">
              <Icon name="folder" size={12} />
              <span className="truncate">{project.name}</span>
            </span>
          ) : null}
          <span className="truncate">{providerLabel(providers, factory.providerId)}</span>
          {scheduled ? (
            <span
              className={`factory-card__schedule${schedulerOn ? '' : ' is-paused'}`}
              title={`${describeSchedule(scheduled)}${schedulerOn ? '' : ' (paused: scheduled runs are off in Settings)'}${schedule?.nextRunAt ? `. Next run ${new Date(schedule.nextRunAt).toLocaleString()}` : ''}`}
            >
              <Icon name="clock" size={12} />
              <span className="sr-only">Scheduled: </span>
              {describeSchedule(scheduled)}
            </span>
          ) : null}
        </span>
      </CardFooter>
    </Card>
  )
}
