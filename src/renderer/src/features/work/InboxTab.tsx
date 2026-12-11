import { useEffect, useMemo, useState } from 'react'
import { DataTable, type DataTableColumn, SearchField, Callout } from '@nevespvasco/dark-ui-kit'
import type { WorkItem, WorkItemRef, WorkSource } from '@shared/domain'
import { parseWorkItemUrl, workItemKey } from '@shared/work'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button, IconButton } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Segmented } from '@/components/Fields'
import { Icon, type IconName } from '@/components/Icon'
import { Kbd } from '@/components/Kbd'
import { SkeletonBlock } from '@/components/Skeleton'
import { listWidth, useSplitter } from '@/components/Splitter'
import { formatRelative } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { filterWorkItems, groupWorkItems } from '@/lib/work'
import { INTEGRATION_LABEL, isIntegrationUsable, useIntegrations } from '@/state/integrations'
import { WorkDetail } from './WorkDetail'

type SourceFilter = 'all' | WorkSource

function itemIcon(ref: WorkItemRef): IconName {
  return ref.source === 'notion' ? 'file' : ref.source === 'github' && ref.kind === 'pr' ? 'branch' : 'circle'
}

function stateTone(item: WorkItem): 'success' | 'info' | 'neutral' | 'accent' {
  const state = item.state.toLowerCase()
  if (state === 'open' || state === 'in progress') return 'success'
  if (state === 'merged') return 'accent'
  if (state === 'closed' || state === 'done') return 'neutral'
  return 'info'
}

/** One reason's items as the kit's table: the title opens the item (the selected one is marked), the rest is read off the row. */
function ItemTable({ items, selectedKey, onSelect }: { items: readonly WorkItem[]; selectedKey: string | undefined; onSelect(ref: WorkItemRef): void }) {
  // One line per item: the title leads and shrinks, the state, labels, where it is from and when sit on its right.
  const columns: DataTableColumn<WorkItem>[] = [
    {
      id: 'title',
      header: 'Item',
      cell: (item) => {
        const selected = workItemKey(item.ref) === selectedKey
        return (
          <button type="button" className={`work-item${selected ? ' is-selected' : ''}`} data-nav-item aria-current={selected ? 'true' : undefined} onClick={() => onSelect(item.ref)}>
            <Icon name={itemIcon(item.ref)} size={16} />
            <span className="work-item__main">
              <span className="work-item__title truncate" title={item.title}>{item.title}</span>
              <span className="work-item__meta">
                <Badge tone={stateTone(item)}>{item.draft ? 'draft' : item.state}</Badge>
                {item.labels.map((label) => <Badge key={label}>{label}</Badge>)}
              </span>
              <span className="faint work-item__where truncate">{item.container ? `${item.container} · ` : ''}{item.ref.source === 'github' ? `#${item.ref.number}` : item.ref.source === 'linear' ? item.ref.id : 'Notion'} · {formatRelative(item.updatedAt)}</span>
            </span>
          </button>
        )
      }
    }
  ]
  return <DataTable<WorkItem> className="work__table" columns={columns} rows={[...items]} getRowId={(item) => workItemKey(item.ref)} />
}

/** Everything you could start a factory from: assigned issues, review requests, your pull requests, the Notion board. */
export function InboxTab() {
  const split = useSplitter('inbox', { initial: listWidth(440), min: 352, max: 900 })
  const statuses = useIntegrations((s) => s.statuses)
  const statusState = useIntegrations((s) => s.state)
  const statusError = useIntegrations((s) => s.error)
  const loadStatuses = useIntegrations((s) => s.load)
  const [selected, setSelected] = useState<WorkItemRef | null>(null)
  const [source, setSource] = useState<SourceFilter>('all')
  const [text, setText] = useState('')

  useEffect(() => {
    void loadStatuses()
  }, [loadStatuses])

  const usable = useMemo(() => statuses.filter(isIntegrationUsable).map((s) => s.kind).filter((k): k is WorkSource => k !== 'typesafe' && k !== 'slack'), [statuses])
  const usableKey = usable.join(',')
  const listing = useAsync(
    () => (usable.length === 0 ? Promise.resolve(undefined) : api.integrations.listWork({ sources: usable })),
    [usableKey]
  )

  // One field does both jobs: words filter the list, a pasted link opens that item.
  const linkRef = useMemo(() => parseWorkItemUrl(text.trim()), [text])
  const looksLikeLink = /^https?:\/\//i.test(text.trim())
  const filterText = looksLikeLink ? '' : text
  const items = listing.data?.items ?? []
  const visible = useMemo(
    () => filterWorkItems(items, { sources: source === 'all' ? undefined : new Set([source]), text: filterText }),
    [items, source, filterText]
  )
  const groups = useMemo(() => groupWorkItems(visible), [visible])
  const filtered = filterText.trim() !== '' || source !== 'all'

  const openLink = (): void => {
    if (!linkRef) return
    setText('')
    setSelected(linkRef)
  }

  if (statusState === 'error' && statuses.length === 0) {
    return <ErrorState title="Could not check your integrations" message={statusError ?? 'Unknown error'} onRetry={() => void loadStatuses()} />
  }
  if (statusState !== 'ready' && statusState !== 'error') return <div className="work__fill"><SkeletonBlock rows={8} label="Checking your integrations" /></div>

  if (usable.length === 0) {
    const anyEnabled = statuses.some((s) => s.enabled)
    return (
      <div className="work__fill">
        <EmptyState
          icon="inbox"
          title={anyEnabled ? 'Add a token to see your work' : 'Connect GitHub, Notion or Linear'}
          description={
            anyEnabled
              ? 'An integration is turned on but has no token yet. Add one and your assigned issues, review requests and pull requests show up here.'
              : 'Turn on GitHub, Notion or Linear in Settings and your assigned issues, review requests, pull requests and task board appear here. Nothing is sent anywhere until you do.'
          }
        >
          <Button variant="primary" icon="sliders" onClick={() => navigate({ page: 'settings', section: 'integrations' })}>Open integrations</Button>
        </EmptyState>
      </div>
    )
  }

  const selectedKey = selected ? workItemKey(selected) : undefined

  return (
    <div className={`work__layout${selected ? ' work__layout--detail' : ''}`} style={split.style}>
      <section className="work__list" aria-label="Work items" aria-busy={listing.loading}>
        {statusState === 'error' ? (
          <ErrorState compact title="Could not refresh your integrations" message={statusError ?? 'Unknown error'} onRetry={() => void loadStatuses()} />
        ) : null}
        <div className="toolbar">
          <SearchField
            aria-label="Filter work items, or paste a GitHub, Linear or Notion link to open it"
            aria-invalid={looksLikeLink && !linkRef ? true : undefined}
            aria-describedby={looksLikeLink ? 'work-link-hint' : undefined}
            placeholder="Filter, or paste a link"
            value={text}
            onValueChange={setText}
            hint={<Kbd shortcut="/" />}
            data-search-input
            onKeyDown={(e) => {
              if (e.key === 'Enter' && linkRef) {
                e.preventDefault()
                openLink()
              }
            }}
          />
          {usable.length > 1 ? (
            <Segmented<SourceFilter>
              size="sm"
              label="Source"
              value={source}
              options={[{ value: 'all', label: 'All' }, ...usable.map((k) => ({ value: k, label: INTEGRATION_LABEL[k] }))]}
              onChange={setSource}
            />
          ) : null}
          <IconButton size="sm" icon="refresh" label="Refresh" disabled={listing.loading} onClick={listing.reload} />
        </div>

        {looksLikeLink ? (
          linkRef ? (
            <button type="button" id="work-link-hint" className="work__link-hint" onClick={openLink}>
              <Icon name="arrowRightSmall" size={14} />
              <span className="truncate">Open {linkRef.source === 'notion' ? 'Notion page' : linkRef.source === 'linear' ? `Linear issue ${linkRef.id}` : linkRef.kind === 'pr' ? `pull request #${linkRef.number}` : `issue #${linkRef.number}`}</span>
              <Kbd shortcut="enter" />
            </button>
          ) : (
            <p id="work-link-hint" className="field__error" role="alert">That is not a GitHub issue, pull request, Linear issue or Notion page link.</p>
          )
        ) : null}

        {listing.data?.errors.map((e) => (
          <Callout tone="danger" key={e.source} role="alert" className="work__callout" icon={<Icon name="errorCircle" size={16} />} title={<>Could not load {INTEGRATION_LABEL[e.source]}</>}>
{e.message}
              <div className="work__callout-actions">
                <button type="button" className="link-button" onClick={listing.reload}>Try again</button>
                <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'integrations' })}>Open integrations</button>
              </div>
            
</Callout>
        ))}

        <div className={`work__scroll${listing.loading && listing.data ? ' is-refreshing' : ''}`}>
          {listing.error ? (
            <ErrorState title="Could not load your work" message={listing.error} onRetry={listing.reload} compact />
          ) : listing.loading && !listing.data ? (
            <SkeletonBlock rows={8} label="Loading your work" />
          ) : groups.length === 0 ? (
            <EmptyState
              compact
              icon="inbox"
              title={filtered ? 'Nothing matches' : 'Nothing assigned to you'}
              description={filtered ? 'Try another word, or show every source.' : 'Issues assigned to you, review requests, your pull requests and your Notion board show up here. You can still paste a link in the filter.'}
            >
              {filtered ? <Button onClick={() => { setText(''); setSource('all') }}>Clear filters</Button> : null}
            </EmptyState>
          ) : (
            groups.map((group) => (
              <section key={group.reason} className="work__group" aria-labelledby={`work-group-${group.reason}`}>
                <h2 id={`work-group-${group.reason}`} className="work__group-title">
                  {group.label} <span className="work__count">{group.items.length}</span>
                </h2>
                <ItemTable items={group.items} selectedKey={selectedKey} onSelect={setSelected} />
              </section>
            ))
          )}
        </div>
      </section>

      {split.handle}
      <section className="work__pane" aria-label="Item details">
        {selected ? (
          <WorkDetail key={workItemKey(selected)} itemRef={selected} onBack={() => setSelected(null)} />
        ) : (
          <EmptyState icon="inbox" title="Select an item" description="Pick an issue, pull request or page to read it and start a factory on it. Use j and k to move, Enter to open." />
        )}
      </section>
    </div>
  )
}

