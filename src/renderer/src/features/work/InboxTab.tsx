import { useEffect, useMemo, useState } from 'react'
import { SearchInput } from '@/components/SearchInput'
import type { WorkItem, WorkItemRef, WorkSource } from '@shared/domain'
import { parseWorkItemUrl, workItemKey } from '@shared/work'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button, IconButton } from '@/components/Button'
import { ListRow } from '@/components/ListRow'
import { MetaRow } from '@/components/MetaRow'
import { RelativeTime } from '@/components/RelativeTime'
import { SectionHeading } from '@/components/SectionHeading'
import { ResultCount, Toolbar } from '@/components/Toolbar'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Segmented } from '@/components/Fields'
import { Icon, type IconName } from '@/components/Icon'
import { Kbd } from '@/components/Kbd'
import { SkeletonBlock } from '@/components/Skeleton'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { filterWorkItems, groupWorkItems, workStateTone } from '@/lib/work'
import { INTEGRATION_LABEL, isIntegrationUsable, useIntegrations } from '@/state/integrations'
import { MasterDetail } from './MasterDetail'
import { WorkDetail } from './WorkDetail'
import { WorkLabels } from './WorkLabels'

type SourceFilter = 'all' | WorkSource

function itemIcon(ref: WorkItemRef): IconName {
  return ref.source === 'notion' ? 'file' : ref.source === 'github' && ref.kind === 'pr' ? 'branch' : 'circle'
}

function ItemRow({ item, selected, onSelect }: { item: WorkItem; selected: boolean; onSelect(): void }) {
  const where = item.ref.source === 'github' ? `#${item.ref.number}` : item.ref.source === 'linear' ? item.ref.id : 'Notion'
  return (
    <ListRow
      leading={itemIcon(item.ref)}
      title={item.title}
      selected={selected}
      onSelect={onSelect}
      meta={
        <MetaRow
          items={[
            item.container ? <span key="container" className="truncate">{item.container}</span> : null,
            <span key="where">{where}</span>,
            <Badge key="state" tone={workStateTone(item)}>{item.draft ? 'draft' : item.state}</Badge>,
            item.labels.length > 0 ? <WorkLabels key="labels" labels={item.labels} max={2} /> : null,
            <RelativeTime key="when" at={item.updatedAt} />
          ]}
        />
      }
    />
  )
}

/** Everything you could start a factory from: assigned issues, review requests, your pull requests, the Notion board. */
export function InboxTab() {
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
  const settled = !listing.loading || listing.data !== undefined

  const list = (
    <>
      {statusState === 'error' ? (
        <ErrorState compact title="Could not refresh your integrations" message={statusError ?? 'Unknown error'} onRetry={() => void loadStatuses()} />
      ) : null}
      <Toolbar className="work__toolbar">
        <SearchInput
          aria-label="Filter work items, or paste a GitHub, Linear or Notion link to open it"
          aria-invalid={looksLikeLink && !linkRef ? true : undefined}
          aria-describedby={looksLikeLink ? 'work-link-hint' : undefined}
          placeholder="Filter, or paste a link"
          value={text}
          onChange={setText}
          hotkey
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
      </Toolbar>
      {settled && items.length > 0 ? (
        <div className="work__summary"><ResultCount count={visible.length} total={items.length} noun="item" /></div>
      ) : null}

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
        <div key={e.source} className="callout callout--error" role="alert">
          <Icon name="errorCircle" size={16} />
          <div className="callout__body">
            <div className="callout__title">Could not load {INTEGRATION_LABEL[e.source]}</div>
            {e.message}
            <div className="work__callout-actions">
              <Button variant="link" onClick={listing.reload}>Try again</Button>
              <Button variant="link" onClick={() => navigate({ page: 'settings', section: 'integrations' })}>Open integrations</Button>
            </div>
          </div>
        </div>
      ))}

      {listing.error && listing.data ? (
        <div className="callout callout--warning" role="status">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            Could not refresh your work: {listing.error}. This is the list from before.
            <div className="work__callout-actions">
              <Button variant="link" onClick={listing.reload}>Try again</Button>
            </div>
          </div>
        </div>
      ) : null}

      <div className={`work__scroll${listing.loading && listing.data ? ' is-refreshing' : ''}`}>
        {listing.error && !listing.data ? (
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
              <SectionHeading as="h2" id={`work-group-${group.reason}`} size="overline" count={group.items.length}>{group.label}</SectionHeading>
              <ul className="work__items">
                {group.items.map((item) => (
                  <ItemRow key={workItemKey(item.ref)} item={item} selected={workItemKey(item.ref) === selectedKey} onSelect={() => setSelected(item.ref)} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </>
  )

  return (
    <MasterDetail
      name="inbox"
      hasDetail={selected !== null}
      busy={listing.loading}
      listLabel="Work items"
      detailLabel="Item details"
      listClassName="work__list"
      paneClassName="work__pane"
      list={list}
      detail={
        selected ? (
          <WorkDetail key={workItemKey(selected)} itemRef={selected} onBack={() => setSelected(null)} />
        ) : (
          <EmptyState icon="inbox" title="Select an item" description="Pick an issue, pull request or page to read it and start a factory on it. Use j and k to move, Enter to open." />
        )
      }
    />
  )
}
