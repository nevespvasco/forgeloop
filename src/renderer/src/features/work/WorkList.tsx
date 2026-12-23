import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { SearchField } from 'aifactory-ui'
import type { WorkItem, WorkItemRef, WorkSource } from '@shared/domain'
import { parseWorkItemUrl, workItemKey } from '@shared/work'
import { api } from '@/api'
import { Button, IconButton } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon, type IconName } from '@/components/Icon'
import { Kbd } from '@/components/Kbd'
import { PageHeader } from '@/components/PageHeader'
import { Row, Rows, RowsHeading } from '@/components/Rows'
import { SkeletonBlock } from '@/components/Skeleton'
import { SplitView } from '@/components/SplitView'
import { Tabs, tabPanelProps } from '@/components/Tabs'
import { formatRelative } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { filterWorkItems, groupWorkItems } from '@/lib/work'
import { INTEGRATION_LABEL, isIntegrationUsable, useIntegrations } from '@/state/integrations'
import { WorkDetail, type RunDraft } from './WorkDetail'

type SourceFilter = 'all' | WorkSource

function itemIcon(ref: WorkItemRef): IconName {
  return ref.source === 'notion' || ref.source === 'obsidian' ? 'file' : ref.source === 'github' && ref.kind === 'pr' ? 'branch' : 'circle'
}

function itemWhere(item: WorkItem): string {
  const { ref } = item
  const id = ref.source === 'github' ? `#${ref.number}` : ref.source === 'linear' ? ref.id : INTEGRATION_LABEL[ref.source]
  return [item.container, id].filter(Boolean).join(' · ')
}

function linkLabel(ref: WorkItemRef): string {
  if (ref.source === 'notion') return 'Notion page'
  if (ref.source === 'obsidian') return 'Obsidian note'
  if (ref.source === 'linear') return `Linear issue ${ref.id}`
  return ref.kind === 'pr' ? `pull request #${ref.number}` : `issue #${ref.number}`
}

/** Everything you could start a factory from: assigned issues, review requests, your pull requests, your notes. */
export function WorkList() {
  const statuses = useIntegrations((s) => s.statuses)
  const statusState = useIntegrations((s) => s.state)
  const statusError = useIntegrations((s) => s.error)
  const loadStatuses = useIntegrations((s) => s.load)
  const [selected, setSelected] = useState<WorkItemRef | null>(null)
  const [source, setSource] = useState<SourceFilter>('all')
  const [text, setText] = useState('')
  const [drafts, setDrafts] = useState<Readonly<Record<string, RunDraft>>>({})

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

  const plain = (body: ReactNode): ReactNode => <><PageHeader title="Work" />{body}</>

  if (statusState === 'error' && statuses.length === 0) {
    return plain(<ErrorState title="Could not check your integrations" message={statusError ?? 'Unknown error'} onRetry={() => void loadStatuses()} />)
  }
  if (statusState !== 'ready' && statusState !== 'error') return plain(<div className="page__body"><SkeletonBlock rows={8} label="Checking your integrations" /></div>)

  if (usable.length === 0) {
    const anyEnabled = statuses.some((s) => s.enabled)
    return plain(
      <EmptyState
        icon="inbox"
        title={anyEnabled ? 'Finish connecting' : 'Connect a tool to see your work'}
        description={
          anyEnabled
            ? 'An integration is on but still needs its token or folder.'
            : 'Issues, review requests, pull requests and notes assigned to you show up here from GitHub, Linear, Notion or Obsidian.'
        }
      >
        <Button variant="primary" icon="sliders" onClick={() => navigate({ page: 'settings', section: 'integrations' })}>Open integrations</Button>
      </EmptyState>
    )
  }

  const selectedKey = selected ? workItemKey(selected) : undefined

  return (
    <>
      <PageHeader
        title="Work"
        {...(listing.data ? { count: visible.length } : {})}
        actions={
          <>
            <SearchField
              wrapperClassName="work__search"
              aria-label="Filter work items, or paste a GitHub, Linear or Notion link to open it"
              aria-invalid={looksLikeLink && !linkRef ? true : undefined}
              aria-describedby={looksLikeLink ? 'work-link-hint' : undefined}
              placeholder="Search, or paste a link"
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
            <IconButton icon="refresh" label="Refresh" disabled={listing.loading} onClick={listing.reload} />
          </>
        }
      >
        {usable.length > 1 ? (
          <Tabs<SourceFilter> label="Source" idPrefix="work" value={source} onChange={setSource} tabs={[{ id: 'all', label: 'All' }, ...usable.map((k) => ({ id: k, label: INTEGRATION_LABEL[k] }))]} />
        ) : null}
      </PageHeader>

      {looksLikeLink ? (
        <div className="page__bar">
          {linkRef ? (
            <Button id="work-link-hint" size="sm" icon="arrowRightSmall" shortcut="enter" onClick={openLink}>Open {linkLabel(linkRef)}</Button>
          ) : (
            <p id="work-link-hint" className="field__error" role="alert">That is not a GitHub issue, pull request, Linear issue or Notion page link.</p>
          )}
        </div>
      ) : null}

      <SplitView
        name="work"
        detailLabel="Item details"
        initial={56}
        onBack={() => setSelected(null)}
        detail={
          selected && selectedKey ? (
            <WorkDetail key={selectedKey} itemRef={selected} draft={drafts[selectedKey] ?? {}} onDraft={(patch) => setDrafts((all) => ({ ...all, [selectedKey]: { ...all[selectedKey], ...patch } }))} />
          ) : null
        }
      >
        <div className={`pane__scroll${listing.loading && listing.data ? ' work__list--refreshing' : ''}`} aria-busy={listing.loading} {...(usable.length > 1 ? tabPanelProps('work', source) : {})}>
          {statusState === 'error' ? (
            <ErrorState compact title="Could not refresh your integrations" message={statusError ?? 'Unknown error'} onRetry={() => void loadStatuses()} />
          ) : null}
          {listing.data?.errors.map((e) => (
            <div key={e.source} className="work__callout">
              <Callout tone="danger" role="alert" icon={<Icon name="errorCircle" size={16} />} title={<>Could not load {INTEGRATION_LABEL[e.source]}</>}>
                <p>{e.message}</p>
                <button type="button" className="link-button" onClick={listing.reload}>Try again</button>{' · '}
                <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'integrations' })}>Open integrations</button>
              </Callout>
            </div>
          ))}
          {listing.error ? (
            <ErrorState title="Could not load your work" message={listing.error} onRetry={listing.reload} compact />
          ) : listing.loading && !listing.data ? (
            <div className="page__body"><SkeletonBlock rows={8} label="Loading your work" /></div>
          ) : groups.length === 0 ? (
            <EmptyState
              compact
              icon="inbox"
              title={filtered ? 'Nothing matches' : 'Nothing is assigned to you'}
              description={filtered ? 'Try another word or source.' : 'You can still paste a link in the search field to open an item.'}
            >
              {filtered ? <Button onClick={() => { setText(''); setSource('all') }}>Clear filters</Button> : null}
            </EmptyState>
          ) : (
            groups.map((group) => (
              <section key={group.reason} aria-labelledby={`work-group-${group.reason}`}>
                <RowsHeading id={`work-group-${group.reason}`} count={group.items.length}>{group.label}</RowsHeading>
                <Rows label={group.label}>
                  {group.items.map((item) => (
                    <Row
                      key={workItemKey(item.ref)}
                      selected={workItemKey(item.ref) === selectedKey}
                      onSelect={() => setSelected(item.ref)}
                      icon={<Icon name={itemIcon(item.ref)} size={16} />}
                      title={item.title}
                      sub={itemWhere(item)}
                      end={<><span>{item.draft ? 'draft' : item.state}</span><time className="work__when" dateTime={new Date(item.updatedAt).toISOString()}>{formatRelative(item.updatedAt)}</time></>}
                    />
                  ))}
                </Rows>
              </section>
            ))
          )}
        </div>
      </SplitView>
    </>
  )
}
