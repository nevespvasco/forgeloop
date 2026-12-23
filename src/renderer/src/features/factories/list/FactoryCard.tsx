import { useMemo } from 'react'
import type { Factory, ScheduleInfo } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { Checkbox } from '@/components/Checkbox'
import { Icon, type IconName } from '@/components/Icon'
import { Link } from '@/components/Link'
import { Menu } from '@/components/Menu'
import { Spinner } from '@/components/Spinner'
import { type BoardRun, type BoardState } from '@/lib/factoryBoard'
import { formatDateTime, formatRelative, pluralize } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { RUN_STATUS_LABEL } from '@/lib/runs'
import { describeSchedule } from '@/lib/schedule'
import { countAllSteps } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { useLiveSummaries, useRuns } from '@/state/runs'
import { useUi } from '@/state/ui'
import { useFactoryMenu } from '../useFactoryMenu'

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

interface StateView {
  label: string
  icon: IconName | 'spinner'
  tone: 'accent' | 'info' | 'error' | 'success' | 'muted'
}

/** One line that says how the factory stands: what waits, what runs, or how the last run ended. */
function stateView(state: BoardState, lastRun: LastRun | undefined, runsKnown: boolean): StateView {
  switch (state) {
    case 'needs-you':
      return { label: 'Needs you', icon: 'pause', tone: 'accent' }
    case 'running':
      return { label: 'Running', icon: 'spinner', tone: 'info' }
    case 'failed':
      return { label: 'Last run failed', icon: 'errorCircle', tone: 'error' }
    case 'draft':
      return { label: 'No steps yet', icon: 'edit', tone: 'muted' }
    default:
      if (!lastRun) return { label: runsKnown ? 'Never run' : '—', icon: 'history', tone: 'muted' }
      return lastRun.status === 'succeeded'
        ? { label: 'Last run succeeded', icon: 'checkCircle', tone: 'success' }
        : { label: `Last run: ${RUN_STATUS_LABEL[lastRun.status].toLowerCase()}`, icon: 'history', tone: 'muted' }
  }
}

/** Status in a list is an icon with coloured text, never a filled lozenge (ADR-0019). */
function StateLabel({ state, lastRun, runsKnown }: { state: BoardState; lastRun: LastRun | undefined; runsKnown: boolean }) {
  const view = stateView(state, lastRun, runsKnown)
  return (
    <span className="factory-card__line">
      <span className={`factory-card__state factory-card__state--${view.tone}`}>
        {view.icon === 'spinner' ? <Spinner size={12} /> : <Icon name={view.icon} size={12} />}
        {view.label}
      </span>
      {lastRun && state !== 'draft' ? <time className="faint" dateTime={new Date(lastRun.startedAt).toISOString()}>{formatRelative(lastRun.startedAt)}</time> : null}
    </span>
  )
}

/** While factories are being picked, a card is a box to tick instead of a link. */
export interface CardSelection {
  /** The Select mode is on: every card shows its box. */
  active: boolean
  selected: boolean
  toggle(shift: boolean): void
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
  selection?: CardSelection
}

/** A factory in the list: its name opens it, one line says how it stands, one button runs or opens it. */
export function FactoryCard({ factory, state, lastRun, runsKnown, schedule, showProject = true, selection }: Props) {
  const project = useCatalog((s) => (showProject ? s.projects.data.find((p) => p.id === factory.projectId) : undefined))
  const schedulerOn = useCatalog((s) => s.settings.data?.schedulerEnabled ?? true)
  const menu = useFactoryMenu(factory)
  const picking = selection?.active === true
  const scheduled = factory.schedule?.enabled ? factory.schedule : undefined
  const open = (): void => navigate({ page: 'factory', id: factory.id, tab: 'task' })
  // Run uses the saved task, so a factory without one opens instead, and so does one that is busy or has nothing to run.
  const canRun = (state === 'idle' || state === 'scheduled' || state === 'failed') && !!factory.task?.trim() && factory.steps.some((s) => !s.disabled)
  const run = (): void => {
    useUi.getState().requestRun(factory.id)
    open()
  }

  return (
    <Card as="li" className={`factory-card${state === 'needs-you' ? ' is-waiting' : ''}${selection?.selected ? ' is-selected' : ''}`} data-state={state}>
      {menu.dialog}
      <div className="factory-card__head">
        {picking ? (
          <span className="factory-card__actions">
            <Checkbox checked={selection.selected} onChange={() => selection.toggle(false)} aria-label={`Select ${factory.name}`} />
          </span>
        ) : null}
        <h3 className="factory-card__title">
          <Link
            to={{ page: 'factory', id: factory.id, tab: 'task' }}
            className="factory-card__link truncate"
            data-nav-item
            onClick={(event) => {
              if (!selection || !(picking || event.metaKey || event.ctrlKey || event.shiftKey)) return
              event.preventDefault()
              selection.toggle(event.shiftKey)
            }}
          >
            {factory.name}
          </Link>
          {factory.pinned ? (
            <span className="factory-card__pin" role="img" aria-label="Pinned"><Icon name="pin" size={12} /></span>
          ) : null}
        </h3>
        {picking ? null : (
          <span className="factory-card__actions">
            <Menu iconOnly size="sm" align="end" label={`Actions for ${factory.name}`} items={menu.items} />
          </span>
        )}
      </div>
      {factory.description ? <p className="factory-card__description">{factory.description}</p> : null}
      <div className="factory-card__facts">
        <StateLabel state={state} lastRun={lastRun} runsKnown={runsKnown} />
        {scheduled ? (
          <span className="factory-card__line faint">
            <Icon name="clock" size={12} />
            <span>
              {describeSchedule(scheduled)}
              {!schedulerOn ? ' · paused in Settings' : schedule?.nextRunAt ? ` · next ${formatDateTime(schedule.nextRunAt)}` : ''}
            </span>
          </span>
        ) : null}
      </div>
      <div className="factory-card__foot">
        {project ? (
          <span className="factory-card__project">
            <Icon name="folder" size={12} />
            <span className="truncate">{project.name}</span>
          </span>
        ) : null}
        <span className="factory-card__project">{pluralize(countAllSteps(factory.steps), 'step')}</span>
        <span className="spacer" />
        {picking ? null : (
          <span className="factory-card__actions">
            {canRun ? (
              <Button size="sm" icon="play" aria-label={`Run ${factory.name}`} onClick={run}>Run</Button>
            ) : (
              <Button size="sm" aria-label={`Open ${factory.name}`} onClick={open}>Open</Button>
            )}
          </span>
        )}
      </div>
    </Card>
  )
}
