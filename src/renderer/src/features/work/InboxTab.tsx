import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type { WorkItem, WorkItemRef, WorkSource } from '@shared/domain'
import { parseWorkItemUrl, workItemKey } from '@shared/work'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Segmented } from '@/components/Fields'
import { Icon, type IconName } from '@/components/Icon'
import { Kbd } from '@/components/Kbd'
import { SkeletonBlock } from '@/components/Skeleton'
import { formatRelative } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { filterWorkItems, groupWorkItems } from '@/lib/work'
import { INTEGRATION_LABEL, isIntegrationUsable, useIntegrations } from '@/state/integrations'
import { WorkDetail } from './WorkDetail'

type SourceFilter = 'all' | WorkSource

function itemIcon(ref: WorkItemRef): IconName {
  return ref.source === 'notion' ? 'file' : ref.kind === 'pr' ? 'branch' : 'circle'
}

function stateTone(item: WorkItem): 'success' | 'info' | 'neutral' | 'accent' {
  const state = item.state.toLowerCase()
  if (state === 'open' || state === 'in progress') return 'success'
  if (state === 'merged') return 'accent'
  if (state === 'closed' || state === 'done') return 'neutral'
  return 'info'
}

function ItemRow({ item, selected, onSelect }: { item: WorkItem; selected: boolean; onSelect(): void }) {
  return (
    <li>
      <button type="button" className={`work-item${selected ? ' is-selected' : ''}`} data-nav-item aria-current={selected ? 'true' : undefined} onClick={onSelect}>
        <span className="work-item__icon"><Icon name={itemIcon(item.ref)} size={16} /></span>
        <span className="work-item__main">
          <span className="work-item__title truncate">{item.title}</span>
          <span className="work-item__meta">
            <span className="work-item__where truncate">{item.container ? `${item.container} · ` : ''}{item.ref.source === 'github' ? `#${item.ref.number}` : 'Notion'}</span>
            <Badge tone={stateTone(item)}>{item.draft ? 'draft' : item.state}</Badge>
            {item.labels.slice(0, 2).map((label) => <Badge key={label}>{label}</Badge>)}
            <span className="faint work-item__when">{formatRelative(item.updatedAt)}</span>
          </span>
        </span>
      </button>
    </li>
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
  const [link, setLink] = useState('')
  const [linkError, setLinkError] = useState<string>()

  useEffect(() => {
    void loadStatuses()
  }, [loadStatuses])

  const usable = useMemo(() => statuses.filter(isIntegrationUsable).map((s) => s.kind), [statuses])
  const usableKey = usable.join(',')
  const listing = useAsync(
    () => (usable.length === 0 ? Promise.resolve(undefined) : api.integrations.listWork({ sources: usable })),
    [usableKey]
  )

  const items = listing.data?.items ?? []
  const visible = useMemo(() => filterWorkItems(items, { sources: source === 'all' ? undefined : new Set([source]), text }), [items, source, text])
  const groups = useMemo(() => groupWorkItems(visible), [visible])
  const filtered = text.trim() !== '' || source !== 'all'

  const openLink = (event: FormEvent): void => {
    event.preventDefault()
    const ref = parseWorkItemUrl(link)
    if (!ref) {
      setLinkError('That does not look like a GitHub issue, pull request or Notion page link.')
      return
    }
    setLinkError(undefined)
    setLink('')
    setSelected(ref)
  }

  if (statusState === 'error' && statuses.length === 0) {
    return <ErrorState title="Could not check your integrations" message={statusError ?? 'Unknown error'} onRetry={() => void loadStatuses()} />
  }
  if (statusState !== 'ready') return <div className="work__fill"><SkeletonBlock rows={8} label="Checking your integrations" /></div>

  if (usable.length === 0) {
    const anyEnabled = statuses.some((s) => s.enabled)
    return (
      <div className="work__fill">
        <EmptyState
          icon="inbox"
          title={anyEnabled ? 'Add a token to see your work' : 'Connect GitHub or Notion'}
          description={
            anyEnabled
              ? 'An integration is turned on but has no token yet. Add one and your assigned issues, review requests and pull requests show up here.'
              : 'Turn on GitHub or Notion in Settings and your assigned issues, review requests, pull requests and task board appear here. Nothing is sent anywhere until you do.'
          }
        >
          <Button variant="primary" icon="sliders" onClick={() => navigate({ page: 'settings', section: 'integrations' })}>Open integrations</Button>
        </EmptyState>
      </div>
    )
  }

  const selectedKey = selected ? workItemKey(selected) : undefined

  return (
    <div className={`work__layout${selected ? ' work__layout--detail' : ''}`}>
      <section className="work__list" aria-label="Work items" aria-busy={listing.loading}>
        <div className="toolbar">
          <div className="search">
            <Icon name="search" />
            <input
              className="input"
              type="search"
              data-search-input
              aria-label="Filter work items"
              placeholder="Filter by title, repository, label or author"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && text) {
                  e.stopPropagation()
                  setText('')
                }
              }}
            />
            {text ? null : <span className="search__hint"><Kbd shortcut="/" /></span>}
          </div>
          <div className="work__toolbar-row">
            {usable.length > 1 ? (
              <Segmented<SourceFilter>
                size="sm"
                label="Source"
                value={source}
                options={[{ value: 'all', label: 'All' }, ...usable.map((k) => ({ value: k, label: INTEGRATION_LABEL[k] }))]}
                onChange={setSource}
              />
            ) : null}
            <span className="spacer" />
            <Button size="sm" icon="refresh" loading={listing.loading && !!listing.data} onClick={listing.reload}>Refresh</Button>
          </div>
        </div>

        <form className="work__link" onSubmit={openLink}>
          <label className="sr-only" htmlFor="work-link">Open an issue, pull request or Notion page by link</label>
          <input
            id="work-link"
            className="input"
            placeholder="Paste a GitHub or Notion link to open it"
            value={link}
            aria-invalid={linkError ? true : undefined}
            aria-describedby={linkError ? 'work-link-error' : undefined}
            onChange={(e) => {
              setLink(e.target.value)
              setLinkError(undefined)
            }}
          />
          <Button type="submit" icon="arrowRightSmall" disabled={link.trim() === ''}>Open</Button>
        </form>
        {linkError ? <p id="work-link-error" className="field__error" role="alert">{linkError}</p> : null}

        {listing.data?.errors.map((e) => (
          <div key={e.source} className="callout callout--error" role="alert">
            <Icon name="errorCircle" size={16} />
            <div className="callout__body">
              <div className="callout__title">Could not load {INTEGRATION_LABEL[e.source]}</div>
              {e.message}
              <div className="work__callout-actions">
                <button type="button" className="link-button" onClick={listing.reload}>Try again</button>
                <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'integrations' })}>Open integrations</button>
              </div>
            </div>
          </div>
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
              description={filtered ? 'Try another word, or show every source.' : 'Issues assigned to you, review requests, your pull requests and your Notion board show up here. You can still paste a link above.'}
            >
              {filtered ? <Button onClick={() => { setText(''); setSource('all') }}>Clear filters</Button> : null}
            </EmptyState>
          ) : (
            groups.map((group) => (
              <section key={group.reason} className="work__group" aria-labelledby={`work-group-${group.reason}`}>
                <h2 id={`work-group-${group.reason}`} className="work__group-title">
                  {group.label} <span className="work__count">{group.items.length}</span>
                </h2>
                <ul className="work__items">
                  {group.items.map((item) => (
                    <ItemRow key={workItemKey(item.ref)} item={item} selected={workItemKey(item.ref) === selectedKey} onSelect={() => setSelected(item.ref)} />
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      </section>

      <section className="work__pane" aria-label="Item details">
        {selected ? (
          <WorkDetail key={workItemKey(selected)} itemRef={selected} onBack={() => setSelected(null)} />
        ) : (
          <EmptyState icon="inbox" title="Select an item" description="Pick an issue, pull request or Notion page to read it and start a factory on it. Use j and k to move, Enter to open." />
        )}
      </section>
    </div>
  )
}

