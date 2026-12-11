import { CardFooter, CardHeader, CardStats } from '@nevespvasco/dark-ui-kit'
import type { Factory, RunStatus, ScheduleInfo } from '@shared/domain'
import { StatusPill } from '@/components/Badge'
import { IconButton } from '@/components/Button'
import { Card } from '@/components/Card'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { Menu } from '@/components/Menu'
import { formatRelative, pluralize } from '@/lib/format'
import { describeSchedule } from '@/lib/schedule'
import { navigate } from '@/lib/router'
import { countAllSteps } from '@/lib/steps'
import { providerLabel, useCatalog } from '@/state/catalog'
import { useTree } from '@/state/tree'
import { useSaveAsTemplate } from '@/features/templates/useSaveAsTemplate'
import { archiveFactory, cleanUpRuns, deleteFactory, duplicateFactory, exportFactory, renameFactory, togglePin } from '../factoryActions'

export interface LastRun {
  status: RunStatus
  startedAt: number
}

interface Props {
  factory: Factory
  lastRun: LastRun | undefined
  /** False until run history has been read: a card must not say "Never run" about a factory whose runs could not be listed. */
  runsKnown: boolean
  schedule: ScheduleInfo | undefined
}

/** A factory in the list: its name opens it; the provider, the size and the last run are read off the card. */
export function FactoryCard({ factory, lastRun, runsKnown, schedule }: Props) {
  const providers = useCatalog((s) => s.providers.data)
  const schedulerOn = useCatalog((s) => s.settings.data?.schedulerEnabled ?? true)
  const saveTemplate = useSaveAsTemplate()
  const scheduled = factory.schedule?.enabled ? factory.schedule : undefined
  return (
    <Card as="li" className="factory-card">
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
