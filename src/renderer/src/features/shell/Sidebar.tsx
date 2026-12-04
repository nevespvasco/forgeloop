import { Icon } from '@/components/Icon'
import { LogoMark } from '@/components/LogoMark'
import { IconButton } from '@/components/Button'
import { Kbd } from '@/components/Kbd'
import { Link } from '@/components/Link'
import { Tooltip } from '@/components/Tooltip'
import { PAGE_SHORTCUTS } from '@/features/palette/commands'
import { useRoute, type Route } from '@/lib/router'
import { readyVersion } from '@/lib/updates'
import { useCatalog } from '@/state/catalog'
import { useAwaitingCount, useLiveSummaries } from '@/state/runs'
import { useUi } from '@/state/ui'
import { installUpdate, useUpdates } from '@/state/updates'

const RECENT_LIMIT = 5

type NavPage = (typeof PAGE_SHORTCUTS)[number]['route']['page']

/** Daily work first, reference material second, configuration last (pinned to the bottom). */
const NAV_GROUPS: readonly (readonly NavPage[])[] = [['factories', 'work', 'history'], ['templates', 'memory']]
const FOOTER_PAGE: NavPage = 'settings'

export function Sidebar() {
  const route = useRoute()
  const collapsed = useUi((s) => s.sidebarCollapsed)
  const toggleSidebar = useUi((s) => s.toggleSidebar)
  const openPalette = useUi((s) => s.openPalette)
  const setNewFactoryOpen = useUi((s) => s.setNewFactoryOpen)
  const factories = useCatalog((s) => s.factories.data)
  const awaiting = useAwaitingCount()
  const live = useLiveSummaries()
  const updateVersion = useUpdates((s) => readyVersion(s.status))

  const pinned = factories.filter((f) => f.pinned)
  const recent = factories.filter((f) => !f.pinned).slice(0, RECENT_LIMIT)
  const shortcuts = [...pinned, ...recent]
  const activeFactoryId = route.page === 'factory' ? route.id : undefined
  const runningFactoryIds = new Set(
    Object.values(live)
      .filter((l) => l.status === 'running' || l.status === 'awaiting-approval')
      .map((l) => l.factoryId)
  )

  const navItem = (page: NavPage) => {
    const entry = PAGE_SHORTCUTS.find((p) => p.route.page === page)
    if (!entry) return null
    const current = route.page === page || (page === 'factories' && route.page === 'factory')
    // Something is waiting for you: the Work link opens straight onto the board where it is.
    const badge = page === 'work' ? awaiting : 0
    const to: Route = badge > 0 ? { page: 'work', tab: 'board' } : entry.route
    return (
      <li key={page}>
        <Tooltip label={badge > 0 ? `${entry.label} · ${badge} waiting for you` : entry.label} shortcut={entry.key} side="right">
          <Link
            to={to}
            className={`sidebar__link sidebar__link--nav${current ? ' is-active' : ''}`}
            aria-current={route.page === page ? 'page' : undefined}
            aria-label={collapsed ? entry.label : undefined}
          >
            <Icon name={entry.icon} size={16} />
            <span className="sidebar__link-label">{entry.label}</span>
            {badge > 0 ? (
              <span className="sidebar__badge" aria-label={`${badge} awaiting approval`}>{badge}</span>
            ) : null}
          </Link>
        </Tooltip>
      </li>
    )
  }

  return (
    <aside className={`sidebar${collapsed ? ' sidebar--collapsed' : ''}`} aria-label="Sidebar">
      <div className="sidebar__top">
        <div className="sidebar__brand" aria-hidden={collapsed || undefined}>
          <LogoMark className="sidebar__logo" size={18} />
          <span className="sidebar__name">Forgeloop</span>
        </div>
        <IconButton
          icon="sidebar"
          label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          shortcut="mod+b"
          size="sm"
          onClick={toggleSidebar}
          tooltipSide={collapsed ? 'right' : 'bottom'}
        />
      </div>

      <Tooltip label="Search or run…" shortcut="mod+k" side="right">
        <button type="button" className="sidebar__search" onClick={() => openPalette()} aria-label="Open command palette">
          <Icon name="search" size={14} />
          <span className="sidebar__search-label">Search or run…</span>
          <Kbd shortcut="mod+k" />
        </button>
      </Tooltip>

      <nav className="sidebar__nav" aria-label="Main">
        {NAV_GROUPS.map((group, index) => (
          <ul key={index} className="sidebar__group">{group.map(navItem)}</ul>
        ))}
      </nav>

      {!collapsed ? (
        <section className="sidebar__lists" aria-labelledby="sb-factories">
          <div className="sidebar__heading-row">
            <h2 id="sb-factories" className="sidebar__heading">Factories</h2>
            <IconButton icon="plus" size="sm" label="New factory" shortcut="mod+n" onClick={() => setNewFactoryOpen(true)} />
          </div>
          {shortcuts.length > 0 ? (
            <ul>
              {shortcuts.map((f) => (
                <li key={f.id}>
                  <Link
                    to={{ page: 'factory', id: f.id, tab: 'run' }}
                    className={`sidebar__link sidebar__link--factory${activeFactoryId === f.id ? ' is-active' : ''}`}
                    aria-current={activeFactoryId === f.id ? 'page' : undefined}
                    title={f.name}
                  >
                    <span className="sidebar__link-label truncate">{f.name}</span>
                    {runningFactoryIds.has(f.id) ? (
                      <span className="sidebar__live" role="img" aria-label="Running" />
                    ) : f.pinned ? (
                      <Icon name="pin" size={12} className="sidebar__pin" aria-label="Pinned" />
                    ) : null}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="sidebar__hint">Your factories appear here.</p>
          )}
        </section>
      ) : null}

      <nav className="sidebar__footer" aria-label="App">
        {updateVersion ? (
          <Tooltip label={`Restart to install Forgeloop ${updateVersion}`} side="right">
            <button
              type="button"
              className="sidebar__update"
              onClick={() => void installUpdate()}
              aria-label={`Restart to install Forgeloop ${updateVersion}`}
            >
              <Icon name="download" size={14} />
              <span className="sidebar__link-label">Restart to update</span>
            </button>
          </Tooltip>
        ) : null}
        <ul className="sidebar__group">{navItem(FOOTER_PAGE)}</ul>
      </nav>
    </aside>
  )
}
