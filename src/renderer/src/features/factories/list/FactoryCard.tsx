import './list.css'
import { useMemo } from 'react'
import type { Factory, ScheduleInfo } from '@shared/domain'
import { api } from '@/api'
import { IconButton } from '@/components/Button'
import { Checkbox } from '@/components/Checkbox'
import { Icon, type IconName } from '@/components/Icon'
import { Menu } from '@/components/Menu'
import { Spinner } from '@/components/Spinner'
import { type BoardRun, type BoardState } from '@/lib/factoryBoard'
import { formatDateTime, formatRelative, pluralize } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { navigate, routeHref, type Route } from '@/lib/router'
import { RUN_STATUS_LABEL } from '@/lib/runs'
import { describeSchedule } from '@/lib/schedule'
import { countAllSteps } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { useUi } from '@/state/ui'
import { useFactoryMenu } from '../useFactoryMenu'

export type LastRun = BoardRun

/** Undefined until run history has been read: a row must not say "Never run" about a factory whose runs could not be listed. */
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

interface StateView {
  label: string
  /** Only what asks for attention has an icon and a colour; the rest is plain text. */
  icon?: IconName | 'spinner'
  tone: 'accent' | 'info' | 'error' | 'muted'
}

/** How the factory stands: what waits, what runs, or how the last run ended. */
function stateView(state: BoardState, lastRun: LastRun | undefined, runsKnown: boolean): StateView {
  switch (state) {
    case 'needs-you':
      return { label: 'Needs you', icon: 'pause', tone: 'accent' }
    case 'running':
      return { label: 'Running', icon: 'spinner', tone: 'info' }
    case 'failed':
      return { label: 'Last run failed', icon: 'errorCircle', tone: 'error' }
    case 'draft':
      return { label: 'No steps yet', tone: 'muted' }
    default:
      return { label: lastRun ? `Last run ${RUN_STATUS_LABEL[lastRun.status].toLowerCase()}` : runsKnown ? 'Never run' : '—', tone: 'muted' }
  }
}

/** While factories are being picked, a row is a box to tick instead of a link. */
export interface CardSelection {
  /** The Select mode is on: every row shows its box. */
  active: boolean
  selected: boolean
  toggle(shift: boolean): void
}

interface Props {
  factory: Factory
  /** Where the factory stands on the board (ADR-0082). */
  state: BoardState
  lastRun: LastRun | undefined
  /** False until run history has been read: a row must not say "Never run" about a factory whose runs could not be listed. */
  runsKnown: boolean
  schedule: ScheduleInfo | undefined
  /** Show which project the factory belongs to. Off when the row sits under its project's heading. */
  showProject?: boolean
  selection?: CardSelection
}

/**
 * A factory in a list (put it in `Rows`): one line that opens it, with how it stands at the right, then Run and its menu. It is not the
 * shared `Row`, because a click with Shift, Ctrl or Cmd picks it instead of opening it.
 */
export function FactoryCard({ factory, state, lastRun, runsKnown, schedule, showProject = true, selection }: Props) {
  const project = useCatalog((s) => (showProject ? s.projects.data.find((p) => p.id === factory.projectId) : undefined))
  const schedulerOn = useCatalog((s) => s.settings.data?.schedulerEnabled ?? true)
  const menu = useFactoryMenu(factory)
  const picking = selection?.active === true
  const scheduled = factory.schedule?.enabled ? factory.schedule : undefined
  const task: Route = { page: 'factory', id: factory.id, tab: 'task' }
  // Run uses the saved task, so a factory without one has to be opened first, and so does one that is busy or has nothing to run.
  const canRun = (state === 'idle' || state === 'scheduled' || state === 'failed') && !!factory.task?.trim() && factory.steps.some((s) => !s.disabled)
  const run = (): void => {
    useUi.getState().requestRun(factory.id)
    navigate(task)
  }
  const view = stateView(state, lastRun, runsKnown)

  return (
    <li className={`row factory-row${selection?.selected ? ' is-selected' : ''}`} data-state={state}>
      {picking ? <span className="factory-row__pick"><Checkbox checked={selection.selected} onChange={() => selection.toggle(false)} aria-label={`Select ${factory.name}`} /></span> : null}
      <a
        className="row__main"
        href={routeHref(task)}
        aria-label={factory.name}
        aria-describedby={`factory-row-${factory.id}`}
        data-nav-item
        onClick={(event) => {
          if (!selection || !(picking || event.metaKey || event.ctrlKey || event.shiftKey)) return
          event.preventDefault()
          selection.toggle(event.shiftKey)
        }}
      >
        <span className="row__text">
          <span className="row__title">
            {factory.name}
            {factory.pinned ? <span className="factory-row__pin" role="img" aria-label="Pinned"><Icon name="pin" size={12} /></span> : null}
          </span>
          {factory.description ? <span className="row__sub">{factory.description}</span> : null}
        </span>
        <span className="row__end factory-row__end" id={`factory-row-${factory.id}`}>
          {scheduled ? (
            <span className="factory-row__schedule">
              <Icon name="clock" size={12} />
              {describeSchedule(scheduled)}
              {!schedulerOn ? ' · paused in Settings' : schedule?.nextRunAt ? ` · next ${formatDateTime(schedule.nextRunAt)}` : ''}
            </span>
          ) : null}
          {showProject ? <span className="factory-row__project truncate">{project?.name}</span> : null}
          <span className="factory-row__steps">{pluralize(countAllSteps(factory.steps), 'step')}</span>
          <span className={`factory-row__state factory-row__state--${view.tone}`}>
            {view.icon === 'spinner' ? <Spinner size={12} /> : view.icon ? <Icon name={view.icon} size={12} /> : null}
            {view.label}
            {lastRun && state !== 'draft' ? <time className="faint" dateTime={new Date(lastRun.startedAt).toISOString()}>{formatRelative(lastRun.startedAt)}</time> : null}
          </span>
        </span>
      </a>
      {picking ? null : (
        <span className="row__actions factory-row__actions">
          {canRun ? <IconButton size="sm" icon="play" label={`Run ${factory.name}`} onClick={run} /> : null}
          <Menu iconOnly size="sm" align="end" label={`Actions for ${factory.name}`} items={menu.items} />
        </span>
      )}
      {menu.dialog}
    </li>
  )
}
